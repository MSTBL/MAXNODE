import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { buildApp } from "../../src/app.js";
import { pool } from "../../src/db.js";
import { ensureSchema, resetNodes } from "../helpers/db.js";

const hasDatabase = Boolean(process.env.DATABASE_URL);

describe("auth login", () => {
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
		await app.inject({
			method: "POST",
			url: "/auth/register",
			headers: { "content-type": "application/json" },
			payload: JSON.stringify({ username: "logintester", password: "supersecret-pw" })
		});
	});

	afterAll(async () => {
		if (app) await app.close();
		await pool.end();
	});

	function login(payload) {
		return app.inject({
			method: "POST",
			url: "/auth/login",
			headers: { "content-type": "application/json" },
			payload: JSON.stringify(payload)
		});
	}

	test("correct credentials return 200 + cookie", async () => {
		const res = await login({ username: "logintester", password: "supersecret-pw" });
		expect(res.statusCode).toBe(200);
		const sc = res.headers["set-cookie"];
		const arr = Array.isArray(sc) ? sc : [sc];
		expect(arr.some((s) => s.startsWith("tf_sid="))).toBe(true);
	});

	test("wrong password returns invalid_credentials", async () => {
		const res = await login({ username: "logintester", password: "WRONGwrongwrong" });
		expect(res.statusCode).toBe(401);
		expect(res.json().error).toBe("invalid_credentials");
	});

	test("unknown username returns identical invalid_credentials", async () => {
		const res = await login({ username: "ghostuser", password: "anypassword" });
		expect(res.statusCode).toBe(401);
		expect(res.json().error).toBe("invalid_credentials");
	});
});
