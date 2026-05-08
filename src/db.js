import dotenv from "dotenv";
import pg from "pg";

dotenv.config();

const { Pool } = pg;

// Parse an env var as a positive integer; fall back to `defaultValue` if the
// input is missing, non-numeric, or <= 0. Never throws — bad config silently
// degrades to the documented default rather than crashing startup.
export function parsePositiveInt(value, defaultValue) {
  if (value === undefined || value === null || value === "") return defaultValue;
  const n = Number(value);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n <= 0) return defaultValue;
  return n;
}

// Pool defaults documented in openspec/changes/harden-runtime/specs/db-pool/spec.md.
// Each is overridable via env so operators can tune per deployment.
export const POOL_DEFAULTS = Object.freeze({
  max: 20,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  statement_timeout: 10_000,
  application_name: "tree-forum"
});

export function buildPoolConfig(env = process.env) {
  return {
    connectionString: env.DATABASE_URL,
    max: parsePositiveInt(env.PG_POOL_MAX, POOL_DEFAULTS.max),
    idleTimeoutMillis: parsePositiveInt(
      env.PG_IDLE_TIMEOUT_MS,
      POOL_DEFAULTS.idleTimeoutMillis
    ),
    connectionTimeoutMillis: parsePositiveInt(
      env.PG_CONNECTION_TIMEOUT_MS,
      POOL_DEFAULTS.connectionTimeoutMillis
    ),
    statement_timeout: parsePositiveInt(
      env.PG_STATEMENT_TIMEOUT_MS,
      POOL_DEFAULTS.statement_timeout
    ),
    application_name:
      typeof env.PG_APPLICATION_NAME === "string" && env.PG_APPLICATION_NAME.length > 0
        ? env.PG_APPLICATION_NAME
        : POOL_DEFAULTS.application_name
  };
}

export const pool = new Pool(buildPoolConfig());
