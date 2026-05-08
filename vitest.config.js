import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		environment: "node",
		include: ["tests/api/**/*.test.js", "tests/db/**/*.test.js"],
		testTimeout: 30000,
		// Force DATABASE_URL → maxnode_test before any test file loads, so
		// running `npm test` cannot touch the dev/prod database. See
		// tests/globalSetup.js for the exact rewrite rules.
		globalSetup: ["./tests/globalSetup.js"],
		// API tests share a single Postgres database. Running multiple test
		// files in parallel causes DDL deadlocks (CREATE OR REPLACE FUNCTION,
		// DROP/CREATE TRIGGER) and TRUNCATE-vs-other-tx contention. Force
		// single-file-at-a-time execution; tests within a file are still
		// fast and isolated by `resetNodes()` between cases.
		fileParallelism: false,
		pool: "forks",
		poolOptions: {
			forks: { singleFork: true }
		}
	}
});
