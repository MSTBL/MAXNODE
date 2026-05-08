import { afterAll, afterEach, describe, expect, test } from "vitest";
import { buildApp } from "../../src/app.js";
import { pool } from "../../src/db.js";

// Verifies that TRUST_PROXY=1 makes Fastify honor X-Forwarded-For when
// computing request.ip (used by the rate-limit keyGenerator).

const hasDatabase = Boolean(process.env.DATABASE_URL);

describe("TRUST_PROXY env behavior", () => {
	if (!hasDatabase) {
		test.skip("DATABASE_URL is not set", () => { });
		return;
	}

	let app;
	const originalTrustProxy = process.env.TRUST_PROXY;

	afterEach(async () => {
		if (app) {
			await app.close();
			app = null;
		}
		if (originalTrustProxy === undefined) {
			delete process.env.TRUST_PROXY;
		} else {
			process.env.TRUST_PROXY = originalTrustProxy;
		}
	});

	afterAll(async () => {
		await pool.end();
	});

	test("TRUST_PROXY=1 → request.ip reflects X-Forwarded-For", async () => {
		process.env.TRUST_PROXY = "1";
		app = buildApp();
		// Register a tiny probe route that echoes request.ip back.
		app.get("/__probe_ip", async (req) => ({ ip: req.ip }));
		await app.ready();

		const res = await app.inject({
			method: "GET",
			url: "/__probe_ip",
			headers: { "x-forwarded-for": "203.0.113.10" }
		});
		expect(res.statusCode).toBe(200);
		expect(res.json().ip).toBe("203.0.113.10");
	});

	test("TRUST_PROXY unset → X-Forwarded-For is ignored", async () => {
		delete process.env.TRUST_PROXY;
		app = buildApp();
		app.get("/__probe_ip", async (req) => ({ ip: req.ip }));
		await app.ready();

		const res = await app.inject({
			method: "GET",
			url: "/__probe_ip",
			headers: { "x-forwarded-for": "203.0.113.10" }
		});
		expect(res.statusCode).toBe(200);
		// Without trustProxy, req.ip is the direct socket peer; under
		// app.inject() that's typically 127.0.0.1, never the spoofed XFF.
		expect(res.json().ip).not.toBe("203.0.113.10");
	});
});
