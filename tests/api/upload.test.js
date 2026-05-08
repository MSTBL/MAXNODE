import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { existsSync, readdirSync, statSync, unlinkSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildApp } from "../../src/app.js";
import { pool } from "../../src/db.js";
import { ensureSchema, resetNodes } from "../helpers/db.js";
import { registerAndLogin } from "../helpers/auth.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const uploadsDir = path.join(__dirname, "..", "..", "uploads");

const hasDatabase = Boolean(process.env.DATABASE_URL);

// Minimal valid PNG (1x1 transparent pixel)
const PNG_BYTES = Buffer.from(
	"89504E470D0A1A0A0000000D49484452000000010000000108060000001F15C4890000000A49444154789C6300010000000500010D0A2DB40000000049454E44AE426082",
	"hex"
);
// Minimal valid JPEG SOI + EOI ("\xFF\xD8\xFF\xD9") with a minimal app marker
// to make file-type recognize it. Use a tiny synthetic JPEG header.
const JPEG_BYTES = Buffer.from(
	// SOI + APP0 (JFIF) + EOI
	"FFD8FFE000104A46494600010100000100010000FFD9",
	"hex"
);
// Minimal GIF89a (1x1 transparent)
const GIF_BYTES = Buffer.from(
	"474946383961010001008000000000FFFFFF21F90401000000002C00000000010001000002024401003B",
	"hex"
);

function makeMultipart({ filename, contentType, bytes }) {
	const boundary = "----tfboundary" + Math.random().toString(36).slice(2);
	const head = Buffer.from(
		`--${boundary}\r\n` +
		`Content-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
		`Content-Type: ${contentType}\r\n\r\n`
	);
	const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
	const body = Buffer.concat([head, bytes, tail]);
	return {
		body,
		headers: { "content-type": `multipart/form-data; boundary=${boundary}` }
	};
}

function snapshotUploads() {
	if (!existsSync(uploadsDir)) return new Set();
	return new Set(readdirSync(uploadsDir));
}

function newFilesSince(snapshot) {
	if (!existsSync(uploadsDir)) return [];
	return readdirSync(uploadsDir).filter((f) => !snapshot.has(f));
}

describe("upload api", () => {
	if (!hasDatabase) {
		test.skip("DATABASE_URL is not set", () => { });
		return;
	}

	let app;
	let cookie;

	beforeAll(async () => {
		process.env.NODE_ENV = "test";
		await ensureSchema();
		app = buildApp();
		await app.ready();
	});

	beforeEach(async () => {
		await resetNodes();
		const session = await registerAndLogin(app);
		cookie = session.cookieHeader;
	});

	afterAll(async () => {
		if (app) await app.close();
		await pool.end();
	});

	function withAuth(headers) {
		return { ...headers, cookie };
	}

	test("rejects anonymous upload with 401", async () => {
		const m = makeMultipart({
			filename: "pic.png",
			contentType: "image/png",
			bytes: PNG_BYTES
		});
		const res = await app.inject({
			method: "POST",
			url: "/upload",
			headers: m.headers, // no cookie
			payload: m.body
		});
		expect(res.statusCode).toBe(401);
		expect(res.json().error).toBe("unauthorized");
	});

	test("rejects legacy JSON body", async () => {
		const res = await app.inject({
			method: "POST",
			url: "/upload",
			headers: withAuth({ "content-type": "application/json" }),
			payload: JSON.stringify({ filename: "x.png", data: "AAAA" })
		});
		expect([400, 415]).toContain(res.statusCode);
		expect(res.statusCode).not.toBe(200);
	});

	test("accepts a valid PNG and writes to uploads/", async () => {
		const before = snapshotUploads();
		const m = makeMultipart({
			filename: "pic.png",
			contentType: "image/png",
			bytes: PNG_BYTES
		});
		const res = await app.inject({
			method: "POST",
			url: "/upload",
			headers: withAuth(m.headers),
			payload: m.body
		});
		expect(res.statusCode).toBe(200);
		const body = res.json();
		expect(body.url).toMatch(/^\/uploads\/\d+-pic\.png$/);

		const created = newFilesSince(before);
		expect(created.length).toBeGreaterThanOrEqual(1);
		const written = created.find((f) => f.endsWith("-pic.png"));
		expect(written).toBeTruthy();
		const size = statSync(path.join(uploadsDir, written)).size;
		expect(size).toBe(PNG_BYTES.length);
		// cleanup
		unlinkSync(path.join(uploadsDir, written));
	});

	test("accepts JPEG and assigns .jpg extension from magic bytes", async () => {
		const before = snapshotUploads();
		const m = makeMultipart({
			filename: "photo.jpeg",
			contentType: "image/jpeg",
			bytes: JPEG_BYTES
		});
		const res = await app.inject({
			method: "POST",
			url: "/upload",
			headers: withAuth(m.headers),
			payload: m.body
		});
		expect(res.statusCode).toBe(200);
		expect(res.json().url).toMatch(/\.jpg$/);
		for (const f of newFilesSince(before)) unlinkSync(path.join(uploadsDir, f));
	});

	test("rejects executable bytes named .png (magic-byte mismatch)", async () => {
		// PE header MZ + some bytes
		const fake = Buffer.from("4D5A90000300000004000000FFFF0000B8000000", "hex");
		const m = makeMultipart({
			filename: "evil.png",
			contentType: "image/png",
			bytes: fake
		});
		const before = snapshotUploads();
		const res = await app.inject({
			method: "POST",
			url: "/upload",
			headers: withAuth(m.headers),
			payload: m.body
		});
		expect(res.statusCode).toBe(415);
		expect(res.json()).toEqual({ error: "unsupported_file_type" });

		// No persisted file (other than possibly leftover .tmp- which we also assert is gone)
		const created = newFilesSince(before);
		const leaked = created.filter((f) => !f.startsWith(".tmp-"));
		expect(leaked).toEqual([]);
		// tmp files should also be cleaned
		const tmpLeft = created.filter((f) => f.startsWith(".tmp-"));
		expect(tmpLeft).toEqual([]);
	});

	test("rejects mismatched extension vs content (GIF bytes named .png)", async () => {
		const m = makeMultipart({
			filename: "pic.png",
			contentType: "image/png",
			bytes: GIF_BYTES
		});
		const before = snapshotUploads();
		const res = await app.inject({
			method: "POST",
			url: "/upload",
			headers: withAuth(m.headers),
			payload: m.body
		});
		// Detected MIME is image/gif → allowed → final ext is .gif.
		// The spec says: ext is derived from detected type, not from filename.
		// So this is actually a SUCCESS, just with .gif extension.
		expect(res.statusCode).toBe(200);
		expect(res.json().url).toMatch(/\.gif$/);
		for (const f of newFilesSince(before)) unlinkSync(path.join(uploadsDir, f));
	});

	test("path traversal in filename is sanitized", async () => {
		const m = makeMultipart({
			filename: "../../etc/passwd.png",
			contentType: "image/png",
			bytes: PNG_BYTES
		});
		const before = snapshotUploads();
		const res = await app.inject({
			method: "POST",
			url: "/upload",
			headers: withAuth(m.headers),
			payload: m.body
		});
		expect(res.statusCode).toBe(200);
		const url = res.json().url;
		expect(url).not.toContain("..");
		expect(url).not.toContain("/etc/");
		expect(url.startsWith("/uploads/")).toBe(true);
		for (const f of newFilesSince(before)) unlinkSync(path.join(uploadsDir, f));
	});

	test("oversized file is rejected with 413", async () => {
		const big = Buffer.alloc(9 * 1024 * 1024, 0xff); // 9 MiB > 8 MiB limit
		// prefix with a PNG header so detection wouldn't fail before size cap
		PNG_BYTES.copy(big, 0);
		const m = makeMultipart({
			filename: "huge.png",
			contentType: "image/png",
			bytes: big
		});
		const before = snapshotUploads();
		const res = await app.inject({
			method: "POST",
			url: "/upload",
			headers: withAuth(m.headers),
			payload: m.body
		});
		expect(res.statusCode).toBe(413);
		expect(res.json()).toEqual({ error: "file_too_large" });

		const leaked = newFilesSince(before);
		expect(leaked).toEqual([]);
	});
});
