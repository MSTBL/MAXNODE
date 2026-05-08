import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { buildApp } from "../../src/app.js";
import { pool } from "../../src/db.js";
import { ensureSchema, resetNodes } from "../helpers/db.js";
import { registerAndLogin } from "../helpers/auth.js";

const hasDatabase = Boolean(process.env.DATABASE_URL);

describe("nodes edit (PATCH)", () => {
	if (!hasDatabase) {
		test.skip("DATABASE_URL is not set", () => { });
		return;
	}

	let app;
	let owner;
	let stranger;

	beforeAll(async () => {
		process.env.NODE_ENV = "test";
		await ensureSchema();
		app = buildApp();
		await app.ready();
	});

	beforeEach(async () => {
		await resetNodes();
		owner = await registerAndLogin(app, { prefix: "owner" });
		stranger = await registerAndLogin(app, { prefix: "stranger" });
		await app.inject({
			method: "POST",
			url: "/nodes",
			headers: { "content-type": "application/json", cookie: owner.cookieHeader },
			payload: JSON.stringify({
				author_name: "owner-display",
				title: "original title",
				content: "original content"
			})
		});
	});

	afterAll(async () => {
		if (app) await app.close();
		await pool.end();
	});

	function patchAs(cookie, body) {
		return app.inject({
			method: "PATCH",
			url: "/nodes/1",
			headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
			payload: JSON.stringify(body)
		});
	}

	test("owner can patch title", async () => {
		const res = await patchAs(owner.cookieHeader, { title: "renamed" });
		expect(res.statusCode).toBe(200);
		expect(res.json().node.title).toBe("renamed");
		expect(res.json().node.content).toBe("original content");
		expect(res.json().node.edited_at).toBeTruthy();
	});

	test("owner can patch content; revision row is created", async () => {
		const res = await patchAs(owner.cookieHeader, { content: "rewritten" });
		expect(res.statusCode).toBe(200);
		expect(res.json().node.content).toBe("rewritten");
		const rev = await pool.query(
			"SELECT COUNT(*)::int AS c FROM node_revisions WHERE node_id = 1"
		);
		expect(rev.rows[0].c).toBe(1);
	});

	test("non-owner gets 403", async () => {
		const res = await patchAs(stranger.cookieHeader, { title: "hijack" });
		expect(res.statusCode).toBe(403);
		expect(res.json().error).toBe("forbidden");
	});

	test("anonymous gets 401", async () => {
		const res = await patchAs(null, { title: "hijack" });
		expect(res.statusCode).toBe(401);
	});

	test("PATCH with empty body returns 400", async () => {
		const res = await patchAs(owner.cookieHeader, {});
		expect(res.statusCode).toBe(400);
		expect(res.json().error).toBe("invalid_body");
	});

	test("disallowed fields are silently dropped", async () => {
		// author_name must NOT be modifiable. zod strips unknowns by default,
		// so the request still 400s (no allowed field provided).
		const res = await patchAs(owner.cookieHeader, { author_name: "evil" });
		expect(res.statusCode).toBe(400);
		const after = await pool.query("SELECT author_name FROM nodes WHERE id = 1");
		expect(after.rows[0].author_name).toBe("owner-display");
	});

	test("each save adds one revision row", async () => {
		await patchAs(owner.cookieHeader, { title: "v2" });
		await patchAs(owner.cookieHeader, { title: "v3" });
		await patchAs(owner.cookieHeader, { title: "v4" });
		const r = await pool.query(
			"SELECT COUNT(*)::int AS c FROM node_revisions WHERE node_id = 1"
		);
		expect(r.rows[0].c).toBe(3);
	});

	test("no-op patch does NOT create a revision row", async () => {
		const res = await patchAs(owner.cookieHeader, { title: "original title" });
		expect(res.statusCode).toBe(200);
		expect(res.json().changed).toBe(false);
		const r = await pool.query(
			"SELECT COUNT(*)::int AS c FROM node_revisions WHERE node_id = 1"
		);
		expect(r.rows[0].c).toBe(0);
	});

	test("view exposes can_edit truthfully and includes revisions", async () => {
		await patchAs(owner.cookieHeader, { title: "after-edit" });

		const ownerView = await app.inject({
			method: "GET",
			url: "/nodes/1/view",
			headers: { cookie: owner.cookieHeader }
		});
		expect(ownerView.json().self.can_edit).toBe(true);
		expect(ownerView.json().self.edited_at).toBeTruthy();
		expect(Array.isArray(ownerView.json().revisions)).toBe(true);
		expect(ownerView.json().revisions.length).toBe(1);

		const otherView = await app.inject({
			method: "GET",
			url: "/nodes/1/view",
			headers: { cookie: stranger.cookieHeader }
		});
		expect(otherView.json().self.can_edit).toBe(false);

		const anonView = await app.inject({
			method: "GET",
			url: "/nodes/1/view"
		});
		expect(anonView.json().self.can_edit).toBe(false);
	});
});
