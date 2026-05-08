import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { buildApp } from "../../src/app.js";
import { pool } from "../../src/db.js";
import { ensureSchema, resetNodes } from "../helpers/db.js";
import { registerAndLogin } from "../helpers/auth.js";

const hasDatabase = Boolean(process.env.DATABASE_URL);

describe("guard_nodes_update column allowlist", () => {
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
		const session = await registerAndLogin(app);
		await app.inject({
			method: "POST",
			url: "/nodes",
			headers: {
				"content-type": "application/json",
				cookie: session.cookieHeader
			},
			payload: JSON.stringify({
				author_name: "trigger-test",
				title: "root",
				content: "root content"
			})
		});
	});

	afterAll(async () => {
		if (app) await app.close();
		await pool.end();
	});

	test("direct UPDATE of parent_id is rejected by trigger", async () => {
		await expect(
			pool.query("UPDATE nodes SET parent_id = 99 WHERE id = 1")
		).rejects.toThrow(/nodes update violates allowlist/);
	});

	test("direct UPDATE of author_user_id is rejected by trigger", async () => {
		await expect(
			pool.query("UPDATE nodes SET author_user_id = 1 WHERE id = 1")
		).rejects.toThrow(/nodes update violates allowlist/);
	});

	test("direct UPDATE of title alone is permitted (allowed column)", async () => {
		await expect(
			pool.query(
				"UPDATE nodes SET title = 'new title via SQL', edited_at = now() WHERE id = 1"
			)
		).resolves.toBeTruthy();
		const r = await pool.query("SELECT title FROM nodes WHERE id = 1");
		expect(r.rows[0].title).toBe("new title via SQL");
	});

	test("DELETE is rejected by trigger", async () => {
		await expect(
			pool.query("DELETE FROM nodes WHERE id = 1")
		).rejects.toThrow(/delete is forbidden/);
	});
});
