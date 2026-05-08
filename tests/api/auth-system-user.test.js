import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { buildApp } from "../../src/app.js";
import { pool } from "../../src/db.js";
import { ensureSchema, resetNodes } from "../helpers/db.js";

const hasDatabase = Boolean(process.env.DATABASE_URL);

describe("system user cannot log in", () => {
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

	test("login as 'system' is rejected even though the row exists", async () => {
		// The schema bootstrap inserts (1, 'system', '!!disabled'); resetNodes
		// re-seeds the same sentinel. argon2.verify() on '!!disabled' must
		// always fail, so login should never succeed.
		const res = await app.inject({
			method: "POST",
			url: "/auth/login",
			headers: { "content-type": "application/json" },
			payload: JSON.stringify({ username: "system", password: "anything" })
		});
		expect(res.statusCode).toBe(401);
		expect(res.json().error).toBe("invalid_credentials");
	});

	test("registering 'system' is rejected by reserved-name guard", async () => {
		const res = await app.inject({
			method: "POST",
			url: "/auth/register",
			headers: { "content-type": "application/json" },
			payload: JSON.stringify({ username: "system", password: "supersecret-pw" })
		});
		expect(res.statusCode).toBe(400);
		expect(res.json().error).toBe("username_reserved");
	});
});
