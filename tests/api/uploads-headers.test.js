import { afterAll, beforeAll, describe, expect, test } from "vitest";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync, mkdirSync, writeFileSync, unlinkSync } from "node:fs";
import { buildApp } from "../../src/app.js";
import { pool } from "../../src/db.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const uploadsDir = path.join(__dirname, "..", "..", "uploads");
const fixtureName = `headers-fixture-${Date.now()}.txt`;
const fixturePath = path.join(uploadsDir, fixtureName);

const hasDatabase = Boolean(process.env.DATABASE_URL);

describe("uploads static security headers", () => {
	if (!hasDatabase) {
		test.skip("DATABASE_URL is not set", () => { });
		return;
	}

	let app;

	beforeAll(async () => {
		process.env.NODE_ENV = "test";
		if (!existsSync(uploadsDir)) mkdirSync(uploadsDir, { recursive: true });
		writeFileSync(fixturePath, "hello");
		app = buildApp();
		await app.ready();
	});

	afterAll(async () => {
		if (existsSync(fixturePath)) unlinkSync(fixturePath);
		if (app) await app.close();
		await pool.end();
	});

	test("GET /uploads/<file> includes security headers", async () => {
		const res = await app.inject({
			method: "GET",
			url: `/uploads/${fixtureName}`
		});
		expect(res.statusCode).toBe(200);
		expect(res.headers["x-content-type-options"]).toBe("nosniff");
		expect(res.headers["content-disposition"]).toBe("inline");
		expect(res.headers["content-security-policy"]).toBe(
			"default-src 'none'; img-src 'self'; style-src 'unsafe-inline'"
		);
	});
});
