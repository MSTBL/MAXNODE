// Vitest globalSetup: runs ONCE before any test file loads.
// Its only job is to force DATABASE_URL to point at the dedicated test DB
// (maxnode_test), so test runs can never touch the dev/prod database via
// .env or environment leakage.
//
// We rewrite the database name component of the existing DATABASE_URL when
// possible (so credentials/host stay in sync with the operator's setup).
// If DATABASE_URL is not set, we fall back to a sensible local default.

import "dotenv/config";

const DEFAULT_TEST_DB = "maxnode_test";

function rewriteDbName(url, dbName) {
	try {
		const parsed = new URL(url);
		parsed.pathname = "/" + dbName;
		return parsed.toString();
	} catch {
		return null;
	}
}

export default function setup() {
	const original = process.env.DATABASE_URL;
	const explicit = process.env.TEST_DATABASE_URL;

	if (explicit) {
		process.env.DATABASE_URL = explicit;
	} else if (original) {
		const rewritten = rewriteDbName(original, DEFAULT_TEST_DB);
		process.env.DATABASE_URL =
			rewritten ?? `postgres://postgres:postgres@127.0.0.1:5432/${DEFAULT_TEST_DB}`;
	} else {
		process.env.DATABASE_URL = `postgres://postgres:postgres@127.0.0.1:5432/${DEFAULT_TEST_DB}`;
	}

	// Always run with NODE_ENV=test so the app skips rate-limit registration.
	process.env.NODE_ENV = "test";

	// Mute the chatty Fastify pino logger during tests unless the operator
	// explicitly wants debug output.
	if (!process.env.LOG_LEVEL) process.env.LOG_LEVEL = "warn";

	// Tiny breadcrumb so it's obvious which DB the suite hit.
	// eslint-disable-next-line no-console
	console.log(`[vitest] DATABASE_URL → ${process.env.DATABASE_URL}`);
}
