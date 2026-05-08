// src/middleware/csrf.js
//
// Defense-in-depth guard that runs on every state-changing request
// (POST/PATCH/PUT/DELETE) BEFORE any route handler. Two layers:
//
//  1. Content-Type allowlist. Default is `application/json`. Routes opt out by
//     setting `config: { csrfContentType: "multipart" | "any" }` in their
//     route options (e.g. POST /upload uses "multipart"; POST /auth/logout
//     uses "any" because it carries no body). Bodyless mutating requests
//     (no Content-Length / Content-Length: 0, no Transfer-Encoding) skip
//     this check entirely — there is no payload to misinterpret.
//
//  2. Same-site origin check via `Sec-Fetch-Site` (preferred — unforgeable by
//     browser JS) with `Origin` fallback for older browsers and non-browser
//     clients. Server-to-server callers that send neither header are allowed
//     so curl/CI/supertest keep working.
//
// See openspec/changes/harden-runtime/{design,specs/runtime-hardening/spec}.md
// for the full decision rule.

const MUTATING_METHODS = new Set(["POST", "PATCH", "PUT", "DELETE"]);

function startsWithIgnoreCase(haystack, needle) {
	if (typeof haystack !== "string") return false;
	return haystack.toLowerCase().startsWith(needle);
}

// Pick the route-declared csrfContentType, defaulting to "json".
function resolveContentTypeMode(request) {
	const cfg = request.routeOptions?.config?.csrfContentType;
	if (cfg === "multipart" || cfg === "any" || cfg === "json") return cfg;
	return "json";
}

function checkContentType(request, mode) {
	if (mode === "any") return true;
	if (!hasRequestBody(request)) return true; // bodyless DELETE/POST: nothing to misinterpret
	const ct = request.headers["content-type"] ?? "";
	if (mode === "multipart") return startsWithIgnoreCase(ct, "multipart/form-data");
	// mode === "json"
	return startsWithIgnoreCase(ct, "application/json");
}

// True if the request advertises a non-empty body. Used so the Content-Type
// check is skipped on bodyless mutating requests (e.g. DELETE /auth/sessions).
// The cross-site check still runs.
function hasRequestBody(request) {
	const headers = request.headers ?? {};
	if (headers["transfer-encoding"]) return true;
	const len = headers["content-length"];
	if (len === undefined) return false;
	const n = Number(len);
	return Number.isFinite(n) && n > 0;
}

// Compare an `Origin` header against the request's own origin.
// Pure function — exported for unit testing without a Fastify instance.
//
// `request` only needs `protocol` and `host` (Fastify already populates these
// honoring trustProxy). Falls back to `headers.host` when `request.host` is
// absent.
export function originMatchesRequest(originHeader, request) {
	if (typeof originHeader !== "string" || originHeader.length === 0) return false;
	let originUrl;
	try {
		originUrl = new URL(originHeader);
	} catch {
		return false;
	}

	const protocol = request?.protocol ?? "http";
	const host = request?.host ?? request?.headers?.host ?? "";
	if (!host) return false;

	// Build the request's own origin and parse it the same way to normalize
	// default-port elision (https://example.com vs https://example.com:443).
	let selfUrl;
	try {
		selfUrl = new URL(`${protocol}://${host}`);
	} catch {
		return false;
	}

	return (
		originUrl.protocol === selfUrl.protocol &&
		originUrl.hostname === selfUrl.hostname &&
		originUrl.port === selfUrl.port
	);
}

// Decide whether to allow the cross-site-check layer for this request.
// Returns true on allow, false on reject.
function checkCrossSite(request) {
	const sfs = request.headers["sec-fetch-site"];
	if (sfs === "same-origin" || sfs === "same-site" || sfs === "none") return true;
	if (sfs === "cross-site") return false;

	// Sec-Fetch-Site missing → fall back to Origin.
	const origin = request.headers["origin"];
	if (!origin) return true; // server-to-server / curl / supertest
	return originMatchesRequest(origin, request);
}

export async function enforceJsonMutation(request, reply) {
	if (!MUTATING_METHODS.has(request.method)) return;

	const mode = resolveContentTypeMode(request);
	if (!checkContentType(request, mode)) {
		return reply.code(415).send({ error: "unsupported_media_type" });
	}

	if (!checkCrossSite(request)) {
		return reply.code(403).send({ error: "cross_site_blocked" });
	}
}
