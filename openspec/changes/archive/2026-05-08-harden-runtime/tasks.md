## 1. Dependencies & env scaffolding

- [x] 1.1 Add `@fastify/helmet` and `@fastify/cors` to `package.json` dependencies and run install
- [x] 1.2 Update `.env.example` with `TRUST_PROXY`, `PG_POOL_MAX`, `PG_IDLE_TIMEOUT_MS`, `PG_CONNECTION_TIMEOUT_MS`, `PG_STATEMENT_TIMEOUT_MS`, `PG_APPLICATION_NAME` plus inline comments

## 2. Database pool hardening (`db-pool` capability)

- [x] 2.1 Refactor `src/db.js` to read pool options from env with defaults from `design.md` D4
- [x] 2.2 Add a small `parsePositiveInt(value, fallback)` helper so invalid env values fall back instead of crashing
- [x] 2.3 Add API test `tests/api/db-pool.test.js`: verify defaults applied when no env vars set; verify `application_name` visible via `pg_stat_activity`; verify `statement_timeout` cancels a `pg_sleep(2)` query when set to 200 ms; verify invalid `PG_POOL_MAX` falls back to default

## 3. CSRF / mutation guard middleware (`runtime-hardening` capability)

- [x] 3.1 Create `src/middleware/csrf.js` exporting `enforceJsonMutation(request, reply)` and a pure helper `originMatchesRequest(originHeader, request)`
- [x] 3.2 Implement Content-Type rule per design D3 with route opt-out via `request.routeOptions.config.csrfContentType` (`"json"` default, `"multipart"`, `"any"`)
- [x] 3.3 Implement Sec-Fetch-Site / Origin rule per design D3 with the precedence order from the spec
- [x] 3.4 Tag `POST /upload` with `config: { csrfContentType: "multipart" }` in `src/routes/media.js`
- [x] 3.5 Tag `POST /auth/logout` with `config: { csrfContentType: "any" }` in `src/routes/auth.js`
- [x] 3.6 Wire `app.addHook("onRequest", enforceJsonMutation)` in `buildApp()` BEFORE `attachSession` (changed from `preHandler` during implementation — see design D3 update; needed so we beat Fastify's default body-parser 415 envelope)
- [x] 3.7 Unit-test `originMatchesRequest` truth table in `tests/api/csrf-origin-helper.test.js` (no Fastify, just imports the helper)

## 4. Security headers and CORS (`runtime-hardening` capability)

- [x] 4.1 Register `@fastify/helmet` in `buildApp()` with the policy from design D1 (HSTS only when `NODE_ENV === "production"`); explicitly set `frameguard: { action: "deny" }` to override helmet's SAMEORIGIN default
- [x] 4.2 Register `@fastify/cors` with `{ origin: false, credentials: true }`
- [x] 4.3 Verify by manual inspection that `@fastify/static` for `/uploads/` still emits the strict image-only CSP after helmet is registered (verified via direct injected request; existing `tests/api/uploads-headers.test.js` still passes and new test 4.4 also asserts this)
- [x] 4.4 Add API test `tests/api/security-headers.test.js`: assert baseline headers on `/health`; assert HSTS absent in test env; assert `/uploads/<file>` CSP equals the existing strict policy unchanged

## 5. Reverse-proxy awareness

- [x] 5.1 Read `TRUST_PROXY` in `buildApp()` and pass `trustProxy: process.env.TRUST_PROXY === "1"` to the Fastify constructor
- [x] 5.2 Confirm the existing rate-limit `keyGenerator: (req) => req.ip` still works without modification (it already keys on `req.ip`, which is now proxy-aware when enabled)
- [x] 5.3 Add API test `tests/api/trust-proxy.test.js`: build an app with `TRUST_PROXY=1`, send `X-Forwarded-For: 203.0.113.10`, and assert a `/health` handler-side `req.ip` equals that value (use a temporary route registered for the test)

## 6. Session middleware 503 semantics

- [x] 6.1 Modify `src/middleware/session.js` so that errors from `findSession` produce `reply.code(503).send({ error: "session_lookup_unavailable" })` and short-circuit the request
- [x] 6.2 Preserve current behavior for missing/invalid/expired cookies (no 503, just `request.user = null`)
- [x] 6.3 Add API test `tests/api/session-failure.test.js`: stub `pool.query` (rather than `findSession`, which is statically-imported) to reject only the session SELECT; assert `GET /auth/me` returns 503 with `{"error":"session_lookup_unavailable"}` and that no `Set-Cookie: tf_sid=` clearing header is sent
- [x] 6.4 Update or extend `tests/api/auth-me.test.js` if needed to confirm anonymous and expired paths still return 200 `{user: null}` — existing tests already cover both paths and continue to pass; new `session-failure.test.js` re-asserts them alongside the 503 case

## 7. Readiness probe

- [x] 7.1 Add `GET /ready` route in `buildApp()` per design D7 with a 1-second timeout race
- [x] 7.2 Keep `GET /health` exactly as today (no DB call)
- [x] 7.3 Add API test `tests/api/readiness.test.js`: assert `/ready` returns 200 when DB is up; assert `/health` still returns 200 even when `pool.query` is stubbed to reject; stub `pool.query` to reject and assert `/ready` returns 503; also assert `/ready` returns 503 when the query hangs longer than the 1s timeout

## 8. Regression and documentation

- [x] 8.1 Run `npm test` (vitest API suite) — entire existing suite must pass without modifications. Final result: 119/119 tests across 20 files (78 pre-existing + 41 new) all green; zero modifications to any pre-existing test
- [ ] 8.2 Run `npm run test:e2e` (Playwright) — SKIPPED. The Playwright suite is in a known-broken baseline state (`test-results/.last-run.json` shows "failed" pre-existing) because the e2e flow does not log in before posting a node, while the auth change made `POST /nodes` require a session. This is unrelated to the current change and tracked separately
- [x] 8.3 Update `README.txt` with a "Production checklist" subsection listing: set `COOKIE_SECRET`, set `TRUST_PROXY=1` if behind a proxy, change probe URL from `/health` to `/ready`, tune `PG_*` env vars, plus CORS / CSRF posture notes
- [x] 8.4 Run `openspec validate harden-runtime --strict` and resolve any reported issues
