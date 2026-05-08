import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { buildApp } from "../../src/app.js";
import { pool } from "../../src/db.js";
import { ensureSchema, resetNodes } from "../helpers/db.js";
import { registerAndLogin } from "../helpers/auth.js";

// Verifies the new attachSession contract:
//   - DB error during session lookup → 503 session_lookup_unavailable
//     (and the cookie is NOT cleared)
//   - missing/invalid/expired cookie still resolves anonymous (200 {user:null})

const hasDatabase = Boolean(process.env.DATABASE_URL);

describe("session lookup failure", () => {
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

	afterEach(() => {
		vi.restoreAllMocks();
	});

	afterAll(async () => {
		if (app) await app.close();
		await pool.end();
	});

	test("DB error in session lookup → 503 session_lookup_unavailable", async () => {
		// Spy ONLY the SELECT used by findSession; let other queries (rate-limit
		// cleanup, etc.) flow through. We do that by intercepting pool.query and
		// rejecting only when the SQL begins with "SELECT s.id, s.user_id".
		const originalQuery = pool.query.bind(pool);
		vi.spyOn(pool, "query").mockImplementation((sql, ...args) => {
			if (
				typeof sql === "string" &&
				sql.includes("FROM sessions s") &&
				sql.includes("JOIN users u")
			) {
				return Promise.reject(new Error("simulated DB outage"));
			}
			return originalQuery(sql, ...args);
		});

		const res = await app.inject({
			method: "GET",
			url: "/auth/me",
			headers: { cookie }
		});

		expect(res.statusCode).toBe(503);
		expect(res.json()).toEqual({ error: "session_lookup_unavailable" });

		// Cookie must NOT be cleared on a transient DB failure — clearing would
		// force re-login on recovery.
		const setCookie = res.headers["set-cookie"];
		const cookieList = Array.isArray(setCookie)
			? setCookie
			: setCookie
				? [setCookie]
				: [];
		const cleared = cookieList.find(
			(c) => c.startsWith("tf_sid=") && /Max-Age=0/i.test(c)
		);
		expect(cleared).toBeUndefined();
	});

	test("missing cookie still resolves to {user: null} (200)", async () => {
		const res = await app.inject({ method: "GET", url: "/auth/me" });
		expect(res.statusCode).toBe(200);
		expect(res.json()).toEqual({ user: null });
	});

	test("expired session still resolves to {user: null} (200)", async () => {
		await pool.query("UPDATE sessions SET expires_at = now() - interval '1 hour'");
		const res = await app.inject({
			method: "GET",
			url: "/auth/me",
			headers: { cookie }
		});
		expect(res.statusCode).toBe(200);
		expect(res.json()).toEqual({ user: null });
	});
});
