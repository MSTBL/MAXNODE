import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { buildApp } from "../../src/app.js";
import { pool } from "../../src/db.js";
import { ensureSchema, resetNodes } from "../helpers/db.js";
import { registerAndLogin } from "../helpers/auth.js";

const hasDatabase = Boolean(process.env.DATABASE_URL);

describe("nodes search api", () => {
	if (!hasDatabase) {
		test.skip("DATABASE_URL is not set", () => { });
		return;
	}

	let app;
	let cookie;

	async function createNode(payload) {
		const res = await app.inject({
			method: "POST",
			url: "/nodes",
			headers: { "content-type": "application/json", cookie },
			payload: JSON.stringify(payload)
		});
		if (res.statusCode !== 201) {
			throw new Error(`createNode failed (${res.statusCode}): ${res.body}`);
		}
		return res.json().node;
	}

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
		if (app) await app.close();
		await pool.end();
	});

	test("rejects empty q", async () => {
		const res = await app.inject({ method: "GET", url: "/nodes/search?q=" });
		expect(res.statusCode).toBe(400);
		expect(res.json().error).toBe("invalid_query");
	});

	test("rejects invalid field", async () => {
		const res = await app.inject({
			method: "GET",
			url: "/nodes/search?q=hello&field=banana"
		});
		expect(res.statusCode).toBe(400);
	});

	test("matches title across fields by default", async () => {
		await createNode({ author_name: "alice", title: "排序算法导论", content: "root" });
		await createNode({
			parent_id: 1,
			author_name: "bob",
			title: "今天天气不错",
			content: "我去公园玩"
		});
		await createNode({
			parent_id: 1,
			author_name: "carol",
			title: "随便聊聊",
			content: "提到了排序算法的复杂度"
		});

		const res = await app.inject({ method: "GET", url: "/nodes/search?q=排序" });
		expect(res.statusCode).toBe(200);
		const body = res.json();
		const ids = body.results.map((r) => r.id).sort();
		// both #1 (title hit) and #3 (content hit) should match
		expect(ids).toContain(1);
		expect(ids).toContain(3);
		expect(body.results.find((r) => r.id === 2)).toBeUndefined();
	});

	test("field=title only matches title column", async () => {
		await createNode({ author_name: "alice", title: "root", content: "root" });
		await createNode({
			parent_id: 1,
			author_name: "needle-author",
			title: "topic about cats",
			content: "needle in content"
		});

		const titleOnly = await app.inject({
			method: "GET",
			url: "/nodes/search?q=needle&field=title"
		});
		expect(titleOnly.statusCode).toBe(200);
		expect(titleOnly.json().results).toHaveLength(0);

		const contentOnly = await app.inject({
			method: "GET",
			url: "/nodes/search?q=needle&field=content"
		});
		expect(contentOnly.statusCode).toBe(200);
		expect(contentOnly.json().results).toHaveLength(1);

		const authorOnly = await app.inject({
			method: "GET",
			url: "/nodes/search?q=needle&field=author"
		});
		expect(authorOnly.statusCode).toBe(200);
		expect(authorOnly.json().results).toHaveLength(1);
		expect(authorOnly.json().results[0].author_name).toBe("needle-author");
	});

	test("title hits are ranked higher than content hits", async () => {
		await createNode({ author_name: "u", title: "root", content: "root" });
		// content-hit only
		await createNode({
			parent_id: 1,
			author_name: "u",
			title: "boring title",
			content: "this paragraph mentions zebra in passing"
		});
		// title-hit
		await createNode({
			parent_id: 1,
			author_name: "u",
			title: "all about zebra",
			content: "boring content"
		});

		const res = await app.inject({ method: "GET", url: "/nodes/search?q=zebra" });
		expect(res.statusCode).toBe(200);
		const results = res.json().results;
		expect(results.length).toBe(2);
		// title hit should be first because of the *2 weight
		expect(results[0].title).toBe("all about zebra");
	});

	test("ILIKE is case-insensitive", async () => {
		await createNode({ author_name: "u", title: "Root", content: "ZEBRA stripes" });

		const res = await app.inject({ method: "GET", url: "/nodes/search?q=zebra" });
		expect(res.statusCode).toBe(200);
		expect(res.json().results.length).toBe(1);
	});

	test("escapes LIKE wildcards in user input", async () => {
		// "100%" must NOT match a row containing only "100" — the % should be
		// treated as a literal character.
		await createNode({ author_name: "u", title: "score is 100", content: "x" });

		const res = await app.inject({
			method: "GET",
			url: `/nodes/search?q=${encodeURIComponent("100%")}`
		});
		expect(res.statusCode).toBe(200);
		// No literal "100%" anywhere — should be empty.
		expect(res.json().results).toHaveLength(0);
	});

	test("supports offset paging with has_more flag", async () => {
		await createNode({ author_name: "u", title: "root keyword", content: "x" });
		for (let i = 0; i < 4; i++) {
			await createNode({
				parent_id: 1,
				author_name: "u",
				title: `child ${i} keyword`,
				content: "x"
			});
		}

		const page1 = await app.inject({
			method: "GET",
			url: "/nodes/search?q=keyword&limit=2&offset=0"
		});
		expect(page1.statusCode).toBe(200);
		const body1 = page1.json();
		expect(body1.results).toHaveLength(2);
		expect(body1.page.has_more).toBe(true);
		expect(body1.page.next_offset).toBe(2);

		const page3 = await app.inject({
			method: "GET",
			url: "/nodes/search?q=keyword&limit=2&offset=4"
		});
		expect(page3.statusCode).toBe(200);
		const body3 = page3.json();
		expect(body3.results).toHaveLength(1);
		expect(body3.page.has_more).toBe(false);
		expect(body3.page.next_offset).toBeNull();
	});

	test("returns content_excerpt grapheme-safe (does not split emoji)", async () => {
		await createNode({
			author_name: "u",
			title: "needle",
			content: "😀".repeat(250) + "needle"
		});
		const res = await app.inject({ method: "GET", url: "/nodes/search?q=needle" });
		const r = res.json().results[0];
		const segmenter = new Intl.Segmenter("und", { granularity: "grapheme" });
		const count = [...segmenter.segment(r.content_excerpt)].length;
		expect(count).toBe(200);
	});
});
