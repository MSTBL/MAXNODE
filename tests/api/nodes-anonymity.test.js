import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { buildApp } from "../../src/app.js";
import { pool } from "../../src/db.js";
import { ensureSchema, resetNodes } from "../helpers/db.js";
import { registerAndLogin } from "../helpers/auth.js";

const hasDatabase = Boolean(process.env.DATABASE_URL);

const FORBIDDEN_KEYS = new Set(["author_user_id", "editor_user_id", "username"]);

// Recursively walk the JSON tree and assert no forbidden key appears.
function assertNoLeak(value, pathTrail = "$") {
	if (value === null || typeof value !== "object") return;
	if (Array.isArray(value)) {
		value.forEach((v, i) => assertNoLeak(v, `${pathTrail}[${i}]`));
		return;
	}
	for (const k of Object.keys(value)) {
		if (FORBIDDEN_KEYS.has(k)) {
			throw new Error(`forbidden key "${k}" leaked at ${pathTrail}.${k}`);
		}
		assertNoLeak(value[k], `${pathTrail}.${k}`);
	}
}

describe("nodes anonymity (no internal user fields leak)", () => {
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
		const session = await registerAndLogin(app, { prefix: "anon" });
		cookie = session.cookieHeader;
	});

	afterAll(async () => {
		if (app) await app.close();
		await pool.end();
	});

	test("POST /nodes response does not include author_user_id", async () => {
		const res = await app.inject({
			method: "POST",
			url: "/nodes",
			headers: { "content-type": "application/json", cookie },
			payload: JSON.stringify({
				author_name: "displayed",
				title: "root",
				content: "root body"
			})
		});
		expect(res.statusCode).toBe(201);
		assertNoLeak(res.json());
	});

	test("GET /nodes/:id/view response does not include user fields", async () => {
		await app.inject({
			method: "POST",
			url: "/nodes",
			headers: { "content-type": "application/json", cookie },
			payload: JSON.stringify({ author_name: "alice-public", title: "t", content: "root" })
		});
		await app.inject({
			method: "POST",
			url: "/nodes",
			headers: { "content-type": "application/json", cookie },
			payload: JSON.stringify({
				parent_id: 1,
				author_name: "bob-public",
				title: "child",
				content: "child body"
			})
		});
		// Edit the root so we also get a revision row in the response.
		await app.inject({
			method: "PATCH",
			url: "/nodes/1",
			headers: { "content-type": "application/json", cookie },
			payload: JSON.stringify({ title: "edited" })
		});

		const res = await app.inject({ method: "GET", url: "/nodes/1/view" });
		expect(res.statusCode).toBe(200);
		assertNoLeak(res.json());
	});

	test("GET /nodes/search response does not include user fields", async () => {
		await app.inject({
			method: "POST",
			url: "/nodes",
			headers: { "content-type": "application/json", cookie },
			payload: JSON.stringify({
				author_name: "carol-public",
				title: "needle root",
				content: "needle body"
			})
		});

		const res = await app.inject({ method: "GET", url: "/nodes/search?q=needle" });
		expect(res.statusCode).toBe(200);
		assertNoLeak(res.json());
	});
});
