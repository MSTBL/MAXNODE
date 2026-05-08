import { describe, expect, test } from "vitest";
import { originMatchesRequest } from "../../src/middleware/csrf.js";

// Pure-function unit tests — no Fastify, no DB. Locks down the truth table
// for the Origin-fallback path in the CSRF guard.

function fakeReq({ protocol = "http", host = "127.0.0.1:3000", headers = {} } = {}) {
	return { protocol, host, headers };
}

describe("originMatchesRequest", () => {
	test("matching origin (http, with port)", () => {
		expect(originMatchesRequest("http://127.0.0.1:3000", fakeReq())).toBe(true);
	});

	test("matching origin including a path is still a match (URL parses)", () => {
		expect(
			originMatchesRequest("http://127.0.0.1:3000/some/path", fakeReq())
		).toBe(true);
	});

	test("mismatched host", () => {
		expect(
			originMatchesRequest("http://evil.example", fakeReq())
		).toBe(false);
	});

	test("mismatched scheme (https vs http)", () => {
		expect(
			originMatchesRequest(
				"https://127.0.0.1:3000",
				fakeReq({ protocol: "http" })
			)
		).toBe(false);
	});

	test("mismatched port", () => {
		expect(
			originMatchesRequest(
				"http://127.0.0.1:9999",
				fakeReq({ host: "127.0.0.1:3000" })
			)
		).toBe(false);
	});

	test("default port elision (https://example.com == https://example.com:443)", () => {
		expect(
			originMatchesRequest(
				"https://example.com",
				fakeReq({ protocol: "https", host: "example.com:443" })
			)
		).toBe(true);
		expect(
			originMatchesRequest(
				"https://example.com:443",
				fakeReq({ protocol: "https", host: "example.com" })
			)
		).toBe(true);
	});

	test("missing/empty origin returns false", () => {
		expect(originMatchesRequest("", fakeReq())).toBe(false);
		expect(originMatchesRequest(undefined, fakeReq())).toBe(false);
		expect(originMatchesRequest(null, fakeReq())).toBe(false);
	});

	test("malformed origin returns false instead of throwing", () => {
		expect(originMatchesRequest("not a url", fakeReq())).toBe(false);
		expect(originMatchesRequest("javascript:alert(1)", fakeReq())).toBe(false);
	});

	test("falls back to headers.host when request.host missing", () => {
		expect(
			originMatchesRequest(
				"http://example.com",
				{ protocol: "http", headers: { host: "example.com" } }
			)
		).toBe(true);
	});

	test("returns false when no host can be resolved", () => {
		expect(
			originMatchesRequest("http://anything", { protocol: "http", headers: {} })
		).toBe(false);
	});
});
