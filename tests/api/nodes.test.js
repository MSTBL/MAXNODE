import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { buildApp } from "../../src/app.js";
import { pool } from "../../src/db.js";
import { ensureSchema, resetNodes } from "../helpers/db.js";
import { registerAndLogin } from "../helpers/auth.js";

const hasDatabase = Boolean(process.env.DATABASE_URL);

describe("nodes api", () => {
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

	afterAll(async () => {
		if (app) {
			await app.close();
		}
		await pool.end();
	});

	function authHeaders() {
		return { "content-type": "application/json", cookie };
	}

	test("creates root and child nodes", async () => {
		const rootRes = await app.inject({
			method: "POST",
			url: "/nodes",
			headers: authHeaders(),
			payload: JSON.stringify({
				author_name: "root-user",
				title: "root title",
				content: "root content"
			})
		});

		expect(rootRes.statusCode).toBe(201);
		const rootPayload = rootRes.json();
		expect(rootPayload.node.id).toBe(1);
		// API must NOT leak the underlying account user id.
		expect(rootPayload.node).not.toHaveProperty("author_user_id");
		expect(rootPayload.node.author_name).toBe("root-user");

		const childRes = await app.inject({
			method: "POST",
			url: "/nodes",
			headers: authHeaders(),
			payload: JSON.stringify({
				parent_id: 1,
				author_name: "child-user",
				title: "child title",
				content: "child content"
			})
		});

		expect(childRes.statusCode).toBe(201);
		const childPayload = childRes.json();
		expect(childPayload.node.parent_id).toBe(1);
		expect(childPayload.node.depth).toBe(1);
	});

	test("anonymous POST is rejected with 401", async () => {
		const res = await app.inject({
			method: "POST",
			url: "/nodes",
			headers: { "content-type": "application/json" },
			payload: JSON.stringify({
				author_name: "ghost",
				title: "should fail",
				content: "no cookie"
			})
		});
		expect(res.statusCode).toBe(401);
		expect(res.json().error).toBe("unauthorized");
	});

	test("paginates children", async () => {
		await app.inject({
			method: "POST",
			url: "/nodes",
			headers: authHeaders(),
			payload: JSON.stringify({
				author_name: "root-user",
				title: "root title",
				content: "root content"
			})
		});

		await app.inject({
			method: "POST",
			url: "/nodes",
			headers: authHeaders(),
			payload: JSON.stringify({
				parent_id: 1,
				author_name: "child-1",
				title: "child 1",
				content: "child content 1"
			})
		});

		await app.inject({
			method: "POST",
			url: "/nodes",
			headers: authHeaders(),
			payload: JSON.stringify({
				parent_id: 1,
				author_name: "child-2",
				title: "child 2",
				content: "child content 2"
			})
		});

		const viewRes = await app.inject({
			method: "GET",
			url: "/nodes/1/view?limit=1"
		});

		expect(viewRes.statusCode).toBe(200);
		const viewPayload = viewRes.json();
		expect(viewPayload.children.length).toBe(1);
		expect(viewPayload.page.has_more).toBe(true);
		expect(viewPayload.page.next_cursor).toBeTruthy();
	});

	test("rejects unknown parent with 404", async () => {
		const res = await app.inject({
			method: "POST",
			url: "/nodes",
			headers: authHeaders(),
			payload: JSON.stringify({
				parent_id: 999999,
				author_name: "ghost",
				title: "ghost",
				content: "no parent"
			})
		});
		expect(res.statusCode).toBe(404);
		expect(res.json()).toEqual({ error: "parent_not_found" });
	});

	test("rejects view query with cursor_id but no cursor_created_at", async () => {
		const rootRes = await app.inject({
			method: "POST",
			url: "/nodes",
			headers: authHeaders(),
			payload: JSON.stringify({ author_name: "u", title: "t", content: "root" })
		});
		expect(rootRes.statusCode).toBe(201);

		const viewRes = await app.inject({
			method: "GET",
			url: "/nodes/1/view?cursor_id=5"
		});
		expect(viewRes.statusCode).toBe(400);
		expect(viewRes.json().error).toBe("invalid_query");
	});

	test("concurrent root creators: exactly one wins", async () => {
		const reqs = Array.from({ length: 5 }, () =>
			app.inject({
				method: "POST",
				url: "/nodes",
				headers: authHeaders(),
				payload: JSON.stringify({ author_name: "u", title: "t", content: "root attempt" })
			})
		);
		const results = await Promise.all(reqs);
		const ok = results.filter((r) => r.statusCode === 201);
		const conflict = results.filter(
			(r) => r.statusCode === 409 || r.statusCode === 400
		);
		expect(ok).toHaveLength(1);
		expect(conflict.length + ok.length).toBe(results.length);

		const counted = await pool.query("SELECT COUNT(*)::int AS c FROM nodes");
		expect(counted.rows[0].c).toBe(1);
	});

	test("concurrent siblings: child_count stays consistent", async () => {
		const rootRes = await app.inject({
			method: "POST",
			url: "/nodes",
			headers: authHeaders(),
			payload: JSON.stringify({ author_name: "u", title: "t", content: "root" })
		});
		expect(rootRes.statusCode).toBe(201);

		const N = 10;
		const reqs = Array.from({ length: N }, (_, i) =>
			app.inject({
				method: "POST",
				url: "/nodes",
				headers: authHeaders(),
				payload: JSON.stringify({
					parent_id: 1,
					author_name: `child-${i}`,
					title: `child ${i}`,
					content: `child ${i}`
				})
			})
		);
		const results = await Promise.all(reqs);
		expect(results.every((r) => r.statusCode === 201)).toBe(true);

		const cc = await pool.query(
			"SELECT child_count FROM nodes WHERE id = 1"
		);
		const real = await pool.query(
			"SELECT COUNT(*)::int AS c FROM nodes WHERE parent_id = 1"
		);
		expect(Number(cc.rows[0].child_count)).toBe(N);
		expect(real.rows[0].c).toBe(N);
	});

	test("emoji content excerpt is grapheme-safe", async () => {
		const root = await app.inject({
			method: "POST",
			url: "/nodes",
			headers: authHeaders(),
			payload: JSON.stringify({
				author_name: "u",
				title: "emoji root",
				content: "😀".repeat(250)
			})
		});
		expect(root.statusCode).toBe(201);

		const view = await app.inject({ method: "GET", url: "/nodes/1/view" });
		expect(view.statusCode).toBe(200);
		const body = view.json();
		const segmenter = new Intl.Segmenter("und", { granularity: "grapheme" });
		const count = [...segmenter.segment(body.self.content)].length;
		expect(count).toBe(250);
		const child = await app.inject({
			method: "POST",
			url: "/nodes",
			headers: authHeaders(),
			payload: JSON.stringify({
				parent_id: 1,
				author_name: "c",
				title: "child",
				content: "child"
			})
		});
		expect(child.statusCode).toBe(201);
		const childId = child.json().node.id;
		const childView = await app.inject({
			method: "GET",
			url: `/nodes/${childId}/view`
		});
		const parentExcerpt = childView.json().parent.content_excerpt;
		const excerptCount = [...segmenter.segment(parentExcerpt)].length;
		expect(excerptCount).toBe(200);
		expect(parentExcerpt.endsWith("😀")).toBe(true);
	});
});
