import { afterAll, describe, expect, test } from "vitest";
import pg from "pg";
import { buildPoolConfig, parsePositiveInt, POOL_DEFAULTS } from "../../src/db.js";

const hasDatabase = Boolean(process.env.DATABASE_URL);

describe("db pool configuration", () => {
	test("parsePositiveInt returns default for missing/invalid/non-positive values", () => {
		expect(parsePositiveInt(undefined, 7)).toBe(7);
		expect(parsePositiveInt(null, 7)).toBe(7);
		expect(parsePositiveInt("", 7)).toBe(7);
		expect(parsePositiveInt("not-a-number", 7)).toBe(7);
		expect(parsePositiveInt("0", 7)).toBe(7);
		expect(parsePositiveInt("-3", 7)).toBe(7);
		expect(parsePositiveInt("1.5", 7)).toBe(7); // non-integer
	});

	test("parsePositiveInt accepts positive integers from strings or numbers", () => {
		expect(parsePositiveInt("12", 7)).toBe(12);
		expect(parsePositiveInt(12, 7)).toBe(12);
	});

	test("buildPoolConfig: defaults applied when no env vars set", () => {
		const cfg = buildPoolConfig({ DATABASE_URL: "postgres://x/y" });
		expect(cfg.max).toBe(POOL_DEFAULTS.max);
		expect(cfg.idleTimeoutMillis).toBe(POOL_DEFAULTS.idleTimeoutMillis);
		expect(cfg.connectionTimeoutMillis).toBe(POOL_DEFAULTS.connectionTimeoutMillis);
		expect(cfg.statement_timeout).toBe(POOL_DEFAULTS.statement_timeout);
		expect(cfg.application_name).toBe(POOL_DEFAULTS.application_name);
	});

	test("buildPoolConfig: env vars override defaults", () => {
		const cfg = buildPoolConfig({
			DATABASE_URL: "postgres://x/y",
			PG_POOL_MAX: "50",
			PG_STATEMENT_TIMEOUT_MS: "2000",
			PG_APPLICATION_NAME: "tree-forum-prod"
		});
		expect(cfg.max).toBe(50);
		expect(cfg.statement_timeout).toBe(2000);
		expect(cfg.application_name).toBe("tree-forum-prod");
		// Untouched options keep defaults.
		expect(cfg.idleTimeoutMillis).toBe(POOL_DEFAULTS.idleTimeoutMillis);
	});

	test("buildPoolConfig: invalid PG_POOL_MAX falls back to default (no crash)", () => {
		const cfg = buildPoolConfig({
			DATABASE_URL: "postgres://x/y",
			PG_POOL_MAX: "not-a-number"
		});
		expect(cfg.max).toBe(POOL_DEFAULTS.max);
	});
});

describe("db pool: live PostgreSQL behavior", () => {
	if (!hasDatabase) {
		test.skip("DATABASE_URL is not set", () => { });
		return;
	}

	const liveUrl = process.env.DATABASE_URL;
	let testPool;

	afterAll(async () => {
		if (testPool) await testPool.end();
	});

	test("statement_timeout actually cancels long-running queries", async () => {
		testPool = new pg.Pool(
			buildPoolConfig({
				DATABASE_URL: liveUrl,
				PG_STATEMENT_TIMEOUT_MS: "200"
			})
		);
		const start = Date.now();
		await expect(
			testPool.query("SELECT pg_sleep(2)")
		).rejects.toMatchObject({ code: "57014" }); // query_canceled
		const elapsed = Date.now() - start;
		// Must cancel well under the 2s sleep — generous bound to avoid CI flake.
		expect(elapsed).toBeLessThan(1500);
	});

	test("application_name is visible to PostgreSQL", async () => {
		const named = new pg.Pool(
			buildPoolConfig({
				DATABASE_URL: liveUrl,
				PG_APPLICATION_NAME: "tree-forum-test-probe"
			})
		);
		try {
			const { rows } = await named.query(
				"SELECT current_setting('application_name') AS app"
			);
			expect(rows[0].app).toBe("tree-forum-test-probe");
		} finally {
			await named.end();
		}
	});
});
