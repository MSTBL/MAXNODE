import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { buildApp } from "../../src/app.js";
import { pool } from "../../src/db.js";
import { ensureSchema, resetNodes } from "../helpers/db.js";

const hasDatabase = Boolean(process.env.DATABASE_URL);

describe("auth register", () => {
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

	function post(payload) {
		return app.inject({
			method: "POST",
			url: "/auth/register",
			headers: { "content-type": "application/json" },
			payload: JSON.stringify(payload)
		});
	}

	test("creates a user and sets a session cookie", async () => {
		const res = await post({ username: "alice123", password: "supersecret-pw" });
		expect(res.statusCode).toBe(201);
		expect(res.json().user.username).toBe("alice123");
		const sc = res.headers["set-cookie"];
		const arr = Array.isArray(sc) ? sc : [sc];
		expect(arr.some((s) => s.startsWith("tf_sid="))).toBe(true);
	});

	test("rejects duplicate username (case-insensitive)", async () => {
		await post({ username: "Alice", password: "supersecret-pw" });
		const dup = await post({ username: "alice", password: "another-pw-1234" });
		expect(dup.statusCode).toBe(409);
		expect(dup.json().error).toBe("username_taken");
	});

	test("rejects reserved username", async () => {
		const res = await post({ username: "admin", password: "supersecret-pw" });
		expect(res.statusCode).toBe(400);
		expect(res.json().error).toBe("username_reserved");
	});

	test("rejects too-short username", async () => {
		const res = await post({ username: "ab", password: "supersecret-pw" });
		expect(res.statusCode).toBe(400);
		expect(["username_too_short", "invalid_body"]).toContain(res.json().error);
	});

	test("rejects too-short password", async () => {
		const res = await post({ username: "validname", password: "short" });
		expect(res.statusCode).toBe(400);
		expect(res.json().error).toBe("password_too_short");
	});

	test("rejects bad chars in username", async () => {
		const res = await post({ username: "bad name!", password: "supersecret-pw" });
		expect(res.statusCode).toBe(400);
		expect(res.json().error).toBe("username_invalid_chars");
	});
});
