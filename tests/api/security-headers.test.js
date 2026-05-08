import { afterAll, beforeAll, describe, expect, test } from "vitest";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync, mkdirSync, writeFileSync, unlinkSync } from "node:fs";
import { buildApp } from "../../src/app.js";
import { pool } from "../../src/db.js";

// Asserts the helmet baseline + CORS posture, and locks the constraint that
// the upload-specific CSP is NOT clobbered by helmet's global CSP.

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const uploadsDir = path.join(__dirname, "..", "..", "uploads");
const fixtureName = `headers-baseline-${Date.now()}.txt`;
const fixturePath = path.join(uploadsDir, fixtureName);

const hasDatabase = Boolean(process.env.DATABASE_URL);

describe("security headers (helmet/cors baseline)", () => {
	if (!hasDatabase) {
		test.skip("DATABASE_URL is not set", () => { });
		return;
	}

	let app;

	beforeAll(async () => {
		process.env.NODE_ENV = "test";
		if (!existsSync(uploadsDir)) mkdirSync(uploadsDir, { recursive: true });
		writeFileSync(fixturePath, "hello");
		app = buildApp();
		await app.ready();
	});

	afterAll(async () => {
		if (existsSync(fixturePath)) unlinkSync(fixturePath);
		if (app) await app.close();
		await pool.end();
	});

	test("baseline headers present on /health", async () => {
		const res = await app.inject({ method: "GET", url: "/health" });
		expect(res.statusCode).toBe(200);
		expect(res.headers["x-content-type-options"]).toBe("nosniff");
		// helmet sets either x-frame-options: DENY or csp frame-ancestors 'none'.
		// Accept either since helmet defaults can shift between minor versions.
		const xfo = res.headers["x-frame-options"];
		const csp = res.headers["content-security-policy"] ?? "";
		expect(xfo === "DENY" || /frame-ancestors\s+'none'/.test(csp)).toBe(true);
		expect(res.headers["referrer-policy"]).toBe("no-referrer");
		expect(res.headers["cross-origin-resource-policy"]).toBe("same-origin");
		expect(res.headers["cross-origin-opener-policy"]).toBe("same-origin");
	});

	test("HSTS header absent in non-production", async () => {
		// NODE_ENV=test (set by globalSetup) → no HSTS so local http://127.0.0.1
		// dev keeps working.
		const res = await app.inject({ method: "GET", url: "/health" });
		expect(res.headers["strict-transport-security"]).toBeUndefined();
	});

	test("/uploads/<file> CSP is the strict image-only policy, NOT helmet's default", async () => {
		const res = await app.inject({
			method: "GET",
			url: `/uploads/${fixtureName}`
		});
		expect(res.statusCode).toBe(200);
		expect(res.headers["content-security-policy"]).toBe(
			"default-src 'none'; img-src 'self'; style-src 'unsafe-inline'"
		);
		expect(res.headers["x-content-type-options"]).toBe("nosniff");
		expect(res.headers["content-disposition"]).toBe("inline");
	});

	test("cross-origin GET preflight does not get an allow-origin echo", async () => {
		// origin: false in @fastify/cors means we never emit Access-Control-Allow-Origin
		// matching an arbitrary cross-origin caller.
		const res = await app.inject({
			method: "OPTIONS",
			url: "/health",
			headers: {
				origin: "https://evil.example",
				"access-control-request-method": "GET"
			}
		});
		const aco = res.headers["access-control-allow-origin"];
		// Either no header at all, or a non-echo value. Must NOT echo evil.example.
		expect(aco === undefined || aco !== "https://evil.example").toBe(true);
	});
});
