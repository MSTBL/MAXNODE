import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { buildApp } from "../../src/app.js";
import { pool } from "../../src/db.js";
import { ensureSchema, resetNodes } from "../helpers/db.js";
import { registerAndLogin } from "../helpers/auth.js";

const hasDatabase = Boolean(process.env.DATABASE_URL);

describe("auth /me", () => {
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

	test("no cookie returns {user: null}", async () => {
		const res = await app.inject({ method: "GET", url: "/auth/me" });
		expect(res.statusCode).toBe(200);
		expect(res.json()).toEqual({ user: null });
	});

	test("valid cookie returns the logged-in user", async () => {
		const { user, cookieHeader } = await registerAndLogin(app);
		const res = await app.inject({
			method: "GET",
			url: "/auth/me",
			headers: { cookie: cookieHeader }
		});
		expect(res.statusCode).toBe(200);
		expect(res.json().user.id).toBe(user.id);
		expect(res.json().user.username).toBe(user.username);
	});

	test("expired session returns {user: null}", async () => {
		const { cookieHeader } = await registerAndLogin(app);
		// Force-expire all sessions in the DB.
		await pool.query("UPDATE sessions SET expires_at = now() - interval '1 hour'");
		const res = await app.inject({
			method: "GET",
			url: "/auth/me",
			headers: { cookie: cookieHeader }
		});
		expect(res.statusCode).toBe(200);
		expect(res.json()).toEqual({ user: null });
	});
});
