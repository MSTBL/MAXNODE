## Why

The current Fastify app ships without baseline HTTP security headers, without an
explicit CORS policy, without enforced JSON-only mutation semantics (which the
existing CSRF posture in `add-user-auth` design D9 implicitly depends on),
without a `pg.Pool` configured for production load, and without a way to
distinguish "no session" from "DB transiently broken" in `attachSession`. It
also runs `request.ip` straight into the rate limiter, which silently collapses
to a single key behind any reverse proxy.

These are all small individually but together they make the difference between
"works on my machine" and "safe to put behind nginx/Cloudflare". This change
hardens the runtime in one focused pass.

## What Changes

- **API security headers**: register `@fastify/helmet` with a conservative
  default policy (frameguard deny, no-referrer, HSTS in production, baseline
  CSP for HTML responses). The existing per-`/uploads/` CSP stays.
- **CORS**: register `@fastify/cors` with `origin: false` (same-origin only).
  Future cross-origin clients must be added to an explicit allow-list.
- **CSRF defense-in-depth on mutations** (**BREAKING for non-JSON callers**):
  every state-changing route (`POST`, `PATCH`, `PUT`, `DELETE`) must satisfy
  *both*:
  1. `Content-Type` starts with `application/json` — except `POST /upload`
     which requires `multipart/form-data`, and `POST /auth/logout` which
     accepts an empty body.
  2. Browser-issued requests must carry either `Sec-Fetch-Site: same-origin`
     (or `none`), or — when `Sec-Fetch-Site` is missing — an `Origin` header
     whose origin matches the request's own origin. Server-to-server callers
     that send neither header are still allowed (preserves test/CLI usage).
  Violations return `415 unsupported_media_type` or `403 cross_site_blocked`
  before any handler runs.
- **`pg.Pool` production config**: set `max`, `idleTimeoutMillis`,
  `connectionTimeoutMillis`, `statement_timeout`, and `application_name` from
  env (with safe defaults). Avoids "one slow query kills everything" and
  pool exhaustion under load.
- **`attachSession` failure semantics** (**BREAKING for clients that read
  `/auth/me`**): a real DB error during session lookup now responds `503
  session_lookup_unavailable` instead of silently downgrading the user to
  anonymous. Missing/expired/invalid sessions still resolve to anonymous as
  before.
- **Reverse-proxy-aware client IP**: enable Fastify `trustProxy` (configurable
  via `TRUST_PROXY` env, default `false` to match current behavior in dev). The
  rate-limit `keyGenerator` switches to `request.ip` *after* `trustProxy` is
  honored, so per-IP limits work behind nginx/CF.
- **`/ready` endpoint**: returns 200 only when `SELECT 1` against the pool
  succeeds within a short timeout; returns 503 otherwise. `/health` stays
  process-liveness only.

## Capabilities

### New Capabilities

- `runtime-hardening`: HTTP security headers (helmet/CORS), enforced JSON
  Content-Type + Origin/Sec-Fetch-Site checks on mutating routes, the
  `/ready` readiness probe, and the `TRUST_PROXY` knob with its rate-limit
  implications.
- `db-pool`: production-grade `pg.Pool` configuration — tunable via env,
  with a documented `statement_timeout` and `application_name`.

### Modified Capabilities

<!-- No prior main specs exist in openspec/specs/ yet (the auth and
api-security changes haven't been archived). Behavior changes to those
capabilities are captured here as new requirements; when those changes are
archived, a follow-up sync may collapse the overlap. -->

- `sessions` *(deferred)*: `attachSession` 503 behavior conceptually belongs
  here, but the `sessions` capability spec lives only inside the unarchived
  `add-user-auth` change. Captured under `runtime-hardening` instead to keep
  this change self-contained.

## Impact

- **Code**:
  - `src/app.js` — register helmet, cors, trustProxy, hook for CSRF guard,
    `/ready` route.
  - `src/db.js` — pool options + env wiring.
  - `src/middleware/session.js` — distinguish DB error from "no session".
  - `src/middleware/csrf.js` *(new)* — `enforceJsonMutation` preHandler shared
    by routes (or a global `onRequest` hook gated on method).
  - `src/routes/media.js` — opt out of the JSON requirement for `/upload`.
  - `src/routes/auth.js` — opt out for `POST /auth/logout` (empty body).
- **Dependencies**: add `@fastify/helmet`, `@fastify/cors`.
- **Env**: new `TRUST_PROXY`, `PG_POOL_MAX`, `PG_STATEMENT_TIMEOUT_MS`,
  `PG_IDLE_TIMEOUT_MS`, `PG_CONNECTION_TIMEOUT_MS` (all optional, with
  sensible defaults). Documented in `.env.example`.
- **Tests**:
  - New API tests for: cross-site POST blocked, non-JSON POST blocked,
    multipart upload still works, `/auth/logout` still works, `/ready`
    returns 503 when pool is poisoned, security headers present on `/`.
  - Existing tests must continue to pass without modification (they all
    use Supertest with same-origin semantics and JSON bodies).
- **Operations**: deployers behind a proxy must set `TRUST_PROXY=1`. Without
  it, rate limiting falls back to whatever IP the proxy presents (typically
  127.0.0.1) — same as today, just now explicitly documented.
- **Backwards compatibility**: any third-party client posting
  `application/x-www-form-urlencoded` or `text/plain` to mutation endpoints
  will start receiving 415. The existing web UI sends JSON exclusively, so
  no UI change is required.
