import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { buildApp } from "../../src/app.js";
import { pool } from "../../src/db.js";
import { ensureSchema, resetNodes } from "../helpers/db.js";
import { registerAndLogin } from "../helpers/auth.js";

// Locks down the CSRF guard's two layers (Content-Type + Sec-Fetch-Site/Origin)
// against the real Fastify app. The pure helper logic for Origin matching is
// covered separately in csrf-origin-helper.test.js.

const hasDatabase = Boolean(process.env.DATABASE_URL);

const ROOT_BODY = JSON.stringify({
	author_name: "csrf-root",
	title: "csrf root",
	content: "csrf root content"
});

const CHILD_BODY = JSON.stringify({
	parent_id: 1,
	author_name: "csrf-child",
	title: "csrf child",
	content: "csrf child content"
});

describe("csrf guard", () => {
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
		// Seed the root node so child POSTs have a parent.
		const rootRes = await app.inject({
			method: "POST",
			url: "/nodes",
			headers: { "content-type": "application/json", cookie },
			payload: ROOT_BODY
		});
		if (rootRes.statusCode !== 201) {
			throw new Error(`seed root failed: ${rootRes.statusCode} ${rootRes.payload}`);
		}
	});

	afterAll(async () => {
		if (app) await app.close();
		await pool.end();
	});

	// -------------------------------------------------------------------
	// Content-Type layer
	// -------------------------------------------------------------------

	test("form-encoded POST /nodes returns 415", async () => {
		const res = await app.inject({
			method: "POST",
			url: "/nodes",
			headers: {
				cookie,
				"content-type": "application/x-www-form-urlencoded"
			},
			payload: "author_name=x&title=x&content=x"
		});
		expect(res.statusCode).toBe(415);
		expect(res.json()).toEqual({ error: "unsupported_media_type" });
	});

	test("text/plain POST /auth/login returns 415 (no auth attempt)", async () => {
		const res = await app.inject({
			method: "POST",
			url: "/auth/login",
			headers: { "content-type": "text/plain" },
			payload: "username=x&password=x"
		});
		expect(res.statusCode).toBe(415);
	});

	test("multipart POST to JSON-only route returns 415", async () => {
		const res = await app.inject({
			method: "POST",
			url: "/nodes",
			headers: {
				cookie,
				"content-type": "multipart/form-data; boundary=abc"
			},
			payload: "--abc\r\n--abc--\r\n"
		});
		expect(res.statusCode).toBe(415);
	});

	test("JSON POST is allowed", async () => {
		const res = await app.inject({
			method: "POST",
			url: "/nodes",
			headers: { cookie, "content-type": "application/json" },
			payload: CHILD_BODY
		});
		expect(res.statusCode).toBe(201);
	});

	test("bodyless DELETE /auth/sessions is allowed without Content-Type", async () => {
		// Listing first so we have something to delete-others against; revoke-all-others
		// returns 200 even when there are zero "other" sessions.
		const res = await app.inject({
			method: "DELETE",
			url: "/auth/sessions",
			headers: { cookie }
		});
		expect(res.statusCode).toBe(200);
		expect(typeof res.json().removed).toBe("number");
	});

	test("POST /auth/logout with no body is allowed (csrfContentType: any)", async () => {
		const res = await app.inject({
			method: "POST",
			url: "/auth/logout",
			headers: { cookie }
		});
		expect(res.statusCode).toBe(204);
	});

	// -------------------------------------------------------------------
	// Cross-site layer
	// -------------------------------------------------------------------

	test("Sec-Fetch-Site: cross-site is rejected with 403", async () => {
		const res = await app.inject({
			method: "POST",
			url: "/nodes",
			headers: {
				cookie,
				"content-type": "application/json",
				"sec-fetch-site": "cross-site",
				origin: "https://evil.example"
			},
			payload: CHILD_BODY
		});
		expect(res.statusCode).toBe(403);
		expect(res.json()).toEqual({ error: "cross_site_blocked" });
	});

	test("Sec-Fetch-Site: same-origin beats a mismatched Origin", async () => {
		// Sec-Fetch-Site is consulted first and unforgeable by browser JS,
		// so even a hostile-looking Origin is fine when SFS says same-origin.
		const res = await app.inject({
			method: "POST",
			url: "/nodes",
			headers: {
				cookie,
				"content-type": "application/json",
				"sec-fetch-site": "same-origin",
				origin: "https://evil.example"
			},
			payload: CHILD_BODY
		});
		expect(res.statusCode).toBe(201);
	});

	test("missing Sec-Fetch-Site + mismatched Origin is rejected with 403", async () => {
		const res = await app.inject({
			method: "POST",
			url: "/nodes",
			headers: {
				cookie,
				"content-type": "application/json",
				host: "127.0.0.1:3000",
				origin: "https://evil.example"
			},
			payload: CHILD_BODY
		});
		expect(res.statusCode).toBe(403);
	});

	test("missing Sec-Fetch-Site + missing Origin is allowed (server-to-server)", async () => {
		// supertest/curl/CI clients send neither header — they must keep working.
		const res = await app.inject({
			method: "POST",
			url: "/nodes",
			headers: { cookie, "content-type": "application/json" },
			payload: CHILD_BODY
		});
		expect(res.statusCode).toBe(201);
	});

	test("Content-Type check runs before cross-site check (415 wins)", async () => {
		const res = await app.inject({
			method: "POST",
			url: "/nodes",
			headers: {
				cookie,
				"content-type": "application/x-www-form-urlencoded",
				"sec-fetch-site": "cross-site"
			},
			payload: "anything=x"
		});
		expect(res.statusCode).toBe(415);
	});
});
