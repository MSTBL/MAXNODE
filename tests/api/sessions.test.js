import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { buildApp } from "../../src/app.js";
import { pool } from "../../src/db.js";
import { ensureSchema, resetNodes } from "../helpers/db.js";
import { registerAndLogin, loginAs } from "../helpers/auth.js";

const hasDatabase = Boolean(process.env.DATABASE_URL);

describe("auth sessions", () => {
	if (!hasDatabase) {
		test.skip("DATABASE_URL is not set", () => { });
		return;
	}

	let app;

	beforeAll(async () => {
		process.env.NODE_ENV = "test";
		await ensureSchema();
		app = buildApp();
		await app.ready();
	});

	beforeEach(async () => {
		await resetNodes();
	});

	afterAll(async () => {
		if (app) await app.close();
		await pool.end();
	});

	test("listing returns own sessions with is_current flag", async () => {
		const { user, password, cookieHeader } = await registerAndLogin(app);
		// Log in again to create a 2nd session for the same user.
		await loginAs(app, { username: user.username, password });

		const res = await app.inject({
			method: "GET",
			url: "/auth/sessions",
			headers: { cookie: cookieHeader }
		});
		expect(res.statusCode).toBe(200);
		const body = res.json();
		expect(body.sessions.length).toBe(2);
		const currents = body.sessions.filter((s) => s.is_current);
		expect(currents.length).toBe(1);
	});

	test("listing requires auth", async () => {
		const res = await app.inject({ method: "GET", url: "/auth/sessions" });
		expect(res.statusCode).toBe(401);
	});

	test("can revoke another of one's own sessions", async () => {
		const { user, password, cookieHeader } = await registerAndLogin(app);
		const second = await loginAs(app, { username: user.username, password });

		const list = await app.inject({
			method: "GET",
			url: "/auth/sessions",
			headers: { cookie: cookieHeader }
		});
		const otherId = list
			.json()
			.sessions.find((s) => !s.is_current).id;

		const del = await app.inject({
			method: "DELETE",
			url: `/auth/sessions/${otherId}`,
			headers: { cookie: cookieHeader }
		});
		expect(del.statusCode).toBe(204);

		const after = await app.inject({
			method: "GET",
			url: "/auth/sessions",
			headers: { cookie: cookieHeader }
		});
		expect(after.json().sessions.length).toBe(1);

		// The revoked cookie should now be invalid.
		const meRes = await app.inject({
			method: "GET",
			url: "/auth/me",
			headers: { cookie: second.cookieHeader }
		});
		expect(meRes.json().user).toBeNull();
	});

	test("revoking another user's session returns 404 (no leak)", async () => {
		const a = await registerAndLogin(app, { prefix: "alice" });
		const b = await registerAndLogin(app, { prefix: "bob" });

		// b tries to delete a's session id
		const aSessions = await app.inject({
			method: "GET",
			url: "/auth/sessions",
			headers: { cookie: a.cookieHeader }
		});
		const aSessionId = aSessions.json().sessions[0].id;

		const del = await app.inject({
			method: "DELETE",
			url: `/auth/sessions/${aSessionId}`,
			headers: { cookie: b.cookieHeader }
		});
		expect(del.statusCode).toBe(404);
		expect(del.json().error).toBe("session_not_found");
	});

	test("revoke-all-others preserves the current session", async () => {
		const { user, password, cookieHeader } = await registerAndLogin(app);
		await loginAs(app, { username: user.username, password });
		await loginAs(app, { username: user.username, password });

		const res = await app.inject({
			method: "DELETE",
			url: "/auth/sessions",
			headers: { cookie: cookieHeader }
		});
		expect(res.statusCode).toBe(200);
		expect(res.json().removed).toBe(2);

		const after = await app.inject({
			method: "GET",
			url: "/auth/sessions",
			headers: { cookie: cookieHeader }
		});
		expect(after.json().sessions.length).toBe(1);
		expect(after.json().sessions[0].is_current).toBe(true);
	});

	test("logout deletes the current session row", async () => {
		const { cookieHeader } = await registerAndLogin(app);
		const out = await app.inject({
			method: "POST",
			url: "/auth/logout",
			headers: { cookie: cookieHeader }
		});
		expect(out.statusCode).toBe(204);
		const me = await app.inject({
			method: "GET",
			url: "/auth/me",
			headers: { cookie: cookieHeader }
		});
		expect(me.json().user).toBeNull();
	});

	test("expired session is treated as anonymous; row not auto-deleted by request", async () => {
		const { cookieHeader } = await registerAndLogin(app);
		await pool.query("UPDATE sessions SET expires_at = now() - interval '1 hour'");

		const me = await app.inject({
			method: "GET",
			url: "/auth/me",
			headers: { cookie: cookieHeader }
		});
		expect(me.json().user).toBeNull();

		const { rows } = await pool.query("SELECT COUNT(*)::int AS c FROM sessions");
		expect(rows[0].c).toBe(1);
	});

	test("startup cleanupExpiredSessions deletes expired rows", async () => {
		await registerAndLogin(app);
		await registerAndLogin(app, { prefix: "another" });
		await pool.query("UPDATE sessions SET expires_at = now() - interval '1 day'");

		const { cleanupExpiredSessions } = await import("../../src/auth/sessions.js");
		const removed = await cleanupExpiredSessions();
		expect(removed).toBeGreaterThanOrEqual(2);

		const { rows } = await pool.query("SELECT COUNT(*)::int AS c FROM sessions");
		expect(rows[0].c).toBe(0);
	});
});
