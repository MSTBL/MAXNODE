import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { buildApp } from "../../src/app.js";
import { pool } from "../../src/db.js";
import { ensureSchema } from "../helpers/db.js";

const hasDatabase = Boolean(process.env.DATABASE_URL);

describe("readiness probe", () => {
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

	afterEach(() => {
		vi.restoreAllMocks();
	});

	afterAll(async () => {
		if (app) await app.close();
		await pool.end();
	});

	test("/health returns 200 and does not touch the DB", async () => {
		// Stub pool.query to reject — /health must NOT call it.
		const spy = vi
			.spyOn(pool, "query")
			.mockRejectedValue(new Error("DB down"));
		const res = await app.inject({ method: "GET", url: "/health" });
		expect(res.statusCode).toBe(200);
		expect(res.json()).toEqual({ ok: true });
		expect(spy).not.toHaveBeenCalled();
	});

	test("/ready returns 200 when DB is healthy", async () => {
		const res = await app.inject({ method: "GET", url: "/ready" });
		expect(res.statusCode).toBe(200);
		expect(res.json()).toEqual({ ok: true });
	});

	test("/ready returns 503 when SELECT 1 rejects", async () => {
		vi.spyOn(pool, "query").mockRejectedValue(new Error("DB down"));
		const res = await app.inject({ method: "GET", url: "/ready" });
		expect(res.statusCode).toBe(503);
		expect(res.json()).toEqual({ ok: false });
	});

	test("/ready returns 503 when SELECT 1 hangs longer than the timeout", async () => {
		vi.spyOn(pool, "query").mockImplementation(
			() => new Promise(() => { /* never resolves */ })
		);
		const res = await app.inject({ method: "GET", url: "/ready" });
		expect(res.statusCode).toBe(503);
		expect(res.json()).toEqual({ ok: false });
	});
});
