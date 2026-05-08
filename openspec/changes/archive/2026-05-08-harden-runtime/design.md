## Context

The runtime today is a single `buildApp()` in `src/app.js` that wires Fastify
+ cookie + multipart + static + rate-limit + routes. It works for local dev
and the supertest API suite, but it is not yet shaped for an internet-facing
deployment behind a reverse proxy:

- No `helmet`, no explicit `cors`. The only hardened headers are the per-file
  CSP on `/uploads/*`.
- The CSRF posture documented in `add-user-auth/design.md` D9
  ("`SameSite=Lax` + JSON-only mutations") is not actually *enforced* — a
  rogue `application/x-www-form-urlencoded` POST would still be accepted by
  Fastify if it ever bypassed Lax (e.g. via a top-level GET → 302 chain or a
  buggy reverse proxy stripping headers).
- `pg.Pool` is created with only `connectionString`. There is no
  `statement_timeout`, no `application_name`, and the default `max=10`
  collapses under modest concurrency.
- `attachSession` swallows *all* errors as "no session". A transient DB
  outage looks identical to "logged out" to the client, which then redirects
  to login and doubles down on the failure.
- `request.ip` is used in the rate-limit `keyGenerator`, but Fastify's
  `trustProxy` defaults to `false`, so behind nginx every request looks like
  it came from `127.0.0.1`.
- `/health` returns `{ ok: true }` without touching the DB, so a half-dead
  process passes Kubernetes/PM2 probes.

This change is intentionally one focused pass over runtime concerns —
no business-logic changes, no UI changes, no schema changes.

## Goals / Non-Goals

**Goals:**

- Ship a baseline of HTTP security headers acceptable for production.
- Make the JSON-only-mutation contract from `add-user-auth` D9 **enforced**
  rather than implicit.
- Make `pg.Pool` survive a moderate production load and a single slow query.
- Distinguish "no session" from "system unavailable" in the auth path.
- Make per-IP rate limiting actually per-IP behind a reverse proxy, opt-in
  via env so dev/test behavior doesn't change silently.
- Add a real readiness probe.

**Non-Goals:**

- Adding CSRF tokens. The CSRF posture remains "SameSite=Lax + JSON-only +
  Origin/Sec-Fetch-Site check", consistent with D9. Tokens would be
  appropriate only if we ever accept HTML form submissions to mutating
  endpoints.
- Introducing a session cache (LRU). Listed as a P2 in the review but
  deferred — it would change cache invalidation semantics and deserves its
  own change.
- A full WAF / bot defense. helmet + CORS + per-IP limit is the floor, not
  the ceiling.
- Migrating away from the inline `DO $$ ... $$` schema migrations or
  introducing a migration tool. Out of scope.
- Splitting `client/src/App.jsx`. Frontend concern; separate change.

## Decisions

### D1: `@fastify/helmet` with conservative defaults, opt-out per-route only when needed

Use `app.register(helmet, { global: true })` with these adjustments from the
package default:

- `contentSecurityPolicy`: leave the package default (a strict same-origin
  CSP) for HTML responses. The per-`/uploads/*` `setHeaders` already emits a
  stricter image-only CSP via `@fastify/static`; that header **wins** for
  upload responses because helmet runs as `onRequest`/`onSend` while the
  static plugin sets headers on `reply` directly. We add a test to lock that
  ordering in.
- `crossOriginResourcePolicy`: `{ policy: "same-origin" }` so uploaded images
  cannot be hot-linked from third-party sites.
- `crossOriginOpenerPolicy`: `{ policy: "same-origin" }`.
- `referrerPolicy`: `{ policy: "no-referrer" }`.
- `hsts`: enabled only when `NODE_ENV === "production"` (avoids breaking
  local `http://127.0.0.1`).

**Alternative considered**: writing the headers manually with an `onSend`
hook. Rejected — helmet is ~6 KiB, well-maintained, already in the Fastify
plugin ecosystem, and gives us future header additions for free.

### D2: `@fastify/cors` with `origin: false`

`app.register(cors, { origin: false, credentials: true })`. Same-origin only;
no preflight will succeed for any cross-origin caller.

**Alternative considered**: omit the plugin entirely. Rejected because
without an explicit policy, future careless code (e.g. a dev who adds
`reply.header('Access-Control-Allow-Origin', '*')`) has nothing pushing
back. Registering `cors` makes the policy a positive declaration.

**Alternative considered**: env-driven allow-list (`CORS_ORIGINS=a,b`).
Rejected for v1 — there are no known cross-origin clients. Easy to add
later by changing one place.

### D3: CSRF guard as a global `onRequest` hook keyed on HTTP method

Add `src/middleware/csrf.js` exporting `enforceJsonMutation(request, reply)`.
Wire it in `buildApp()` as `app.addHook("onRequest", enforceJsonMutation)`,
running **before** Fastify's body parser (and therefore before `attachSession`,
which is a `preHandler`). The `onRequest` slot matters: an unknown
`Content-Type` would otherwise be rejected by Fastify's body parser with its
default 415 envelope `{statusCode, code, error, message}`, masking our
spec-mandated `{"error": "unsupported_media_type"}` body.

The guard runs only when `request.method` is in
`{POST, PATCH, PUT, DELETE}`. For every such request:

1. **Content-Type check.**
   - **Skip entirely** if the request carries no body (no `Content-Length`
     or `Content-Length: 0`, and no `Transfer-Encoding: chunked`). DELETE
     calls to `/auth/sessions/:id` and `/auth/sessions` fall in this
     bucket — there is no payload to misinterpret.
   - Otherwise: if `request.routeOptions.config.csrfContentType === "multipart"`
     (set on `POST /upload`), require `Content-Type` to start with
     `multipart/form-data`.
   - Else if `request.routeOptions.config.csrfContentType === "any"` (set on
     `POST /auth/logout`, which has an empty body), skip the Content-Type
     check.
   - Else require `Content-Type` to start with `application/json`.

   Mismatch → `415 unsupported_media_type`.

2. **Cross-site check.** Read `Sec-Fetch-Site`:
   - `same-origin` or `none` → allow.
   - `same-site` → allow (subdomain of same registrable domain; we don't
     run on multi-subdomain today, but accept it to match Lax cookie
     semantics).
   - `cross-site` → reject with `403 cross_site_blocked`.
   - **Header missing** → fall through to `Origin` check:
     - If `Origin` is missing → allow (server-to-server, curl, supertest).
     - If `Origin` is present and matches `request.protocol` + `request.host`
       (host comparison honoring `trustProxy`) → allow.
     - Else → `403 cross_site_blocked`.

**Why route config flag, not URL pattern matching**: keeps the policy on
the route declaration. Easy to grep, no central regex to keep in sync.

**Why look at `Sec-Fetch-Site` first**: it is unforgeable by browser JS
(it is a "fetch metadata" header). All evergreen browsers send it. `Origin`
fallback covers older browsers and non-browser clients.

**Alternative considered**: only enforce JSON Content-Type. Rejected — a
top-level `<form action="//site/api">` POST with `enctype="text/plain"`
sends `Content-Type: text/plain`, which our guard correctly blocks, but a
malicious page could also use `enctype="application/json"` (browsers don't
prevent setting that). The Origin/Sec-Fetch-Site layer catches that.

**Alternative considered**: full CSRF tokens. Rejected — see Non-Goals.

### D4: `pg.Pool` config from env with documented defaults

```js
new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: Number(process.env.PG_POOL_MAX || 20),
  idleTimeoutMillis: Number(process.env.PG_IDLE_TIMEOUT_MS || 30_000),
  connectionTimeoutMillis: Number(process.env.PG_CONNECTION_TIMEOUT_MS || 5_000),
  statement_timeout: Number(process.env.PG_STATEMENT_TIMEOUT_MS || 10_000),
  application_name: process.env.PG_APPLICATION_NAME || "tree-forum"
});
```

Defaults chosen for a small/medium VPS: `max=20` matches typical PG
`max_connections=100` shared across a few app processes; `statement_timeout=10s`
catches bugs without killing legitimate `LIKE %x%` searches that we already
cap with `LIMIT`.

`statement_timeout` is sent by `node-postgres` as a `SET` on each new
connection — verified in pg docs; not a per-query thing.

**Alternative considered**: hardcode in `db.js`. Rejected — operators
need to tune `max` and `statement_timeout` per deployment.

### D5: `attachSession` returns 503 on real DB error

Today the catch block warns and falls through. Change to:

- If `findSession` throws (any error) → `reply.code(503).send({ error:
  "session_lookup_unavailable" })` and `return` (short-circuit; the route
  never runs).
- Missing cookie / invalid signature / expired session → unchanged: leave
  `request.user = null` and continue.

This means a DB outage now produces a clear 503 instead of "everyone is
silently logged out." `/health` continues to return 200 so the process
itself stays alive; `/ready` (D7) is the new probe that reflects DB
health.

**Compatibility note**: the frontend currently treats `/auth/me` returning
`{user: null}` as "not logged in." After this change it can also receive a
`503`. Frontend handling of `/auth/me` 503 is not changed here — existing
generic error handling will surface "网络错误" — but the contract change is
documented in the spec.

**Alternative considered**: 500 instead of 503. Rejected — 503 with
`Retry-After` is the standard "system temporarily unavailable" code and
plays well with load balancers.

### D6: `trustProxy` opt-in via env

`Fastify({ trustProxy: process.env.TRUST_PROXY === "1" || false, ... })`.
When enabled, `request.ip` is taken from the rightmost trusted entry of
`X-Forwarded-For`. The rate-limit `keyGenerator` stays
`(req) => req.ip` — it now resolves correctly because Fastify did the work.

We don't expose the more elaborate `trustProxy: number` /
`trustProxy: subnet` forms in this change; documenters can add when they
have a real reverse-proxy topology.

**Alternative considered**: always-on `trustProxy: true`. Rejected — that
makes `X-Forwarded-For` spoofable in dev and in any deployment that does
*not* sit behind a proxy. Opt-in is the safer default.

### D7: `/ready` runs `SELECT 1` with a 1s timeout

```js
app.get("/ready", async (req, reply) => {
  try {
    await Promise.race([
      pool.query("SELECT 1"),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("ready_timeout")), 1000))
    ]);
    return { ok: true };
  } catch (err) {
    req.log.warn({ err }, "ready check failed");
    return reply.code(503).send({ ok: false });
  }
});
```

`/health` is unchanged — process liveness only. K8s/PM2 deployments should
move their readiness probe to `/ready`.

### D8: Module organization

- New: `src/middleware/csrf.js` (export `enforceJsonMutation` + tiny
  `originMatchesRequest` helper for testability).
- Modified: `src/app.js`, `src/db.js`, `src/middleware/session.js`,
  `src/routes/media.js` (set `config.csrfContentType: "multipart"` on
  `POST /upload`), `src/routes/auth.js` (set `config.csrfContentType:
  "any"` on `POST /auth/logout`).
- Modified: `.env.example` documents new vars.
- Tests: see Migration Plan.

## Risks / Trade-offs

- [Existing third-party callers send non-JSON to mutation endpoints] →
  Mitigation: documented as **BREAKING** in proposal; in practice the only
  client we know about is the bundled SPA which already sends JSON. Add a
  release note.
- [helmet's default CSP could break Vite dev with inline scripts] →
  Mitigation: helmet is registered in `buildApp()` which runs in both dev
  and prod. Vite serves on a different port (5173) and is not behind this
  Fastify instance, so dev is unaffected. The dev mode `GET /` redirect to
  `VITE_DEV_SERVER_URL` is a 302, which CSP doesn't constrain.
- [`Sec-Fetch-Site` missing + `Origin` missing → request allowed]: this is
  the server-to-server escape hatch. Risk: a future endpoint accepts a
  request that should have been blocked. Mitigation: documented in spec;
  any caller with a real browser will send at least one of those headers,
  so this only allows non-browser callers (CI, curl, internal services).
- [`statement_timeout=10s` kills legitimately slow analytical queries] →
  Mitigation: tunable via env. Current routes all `LIMIT` aggressively;
  10 s is generous.
- [Operators forget to set `TRUST_PROXY=1` behind nginx] → Mitigation:
  added to `.env.example` with explicit comment; rate limit becomes
  per-proxy-IP not per-client until set, which is the **same** behavior as
  today, just now opt-in upgradable.
- [Helmet headers conflict with the upload-specific CSP in `app.js`] →
  Mitigation: `@fastify/static`'s `setHeaders` runs after helmet's onSend,
  so the upload CSP wins. We add a test asserting the `/uploads/*` CSP
  remains the strict image-only one.

## Migration Plan

1. **Implementation order** (matches `tasks.md`):
   1. Add `@fastify/helmet`, `@fastify/cors` to `package.json`.
   2. Refactor `db.js` with env-driven options.
   3. Add `src/middleware/csrf.js` and unit-test `originMatchesRequest`
      in isolation (no Fastify needed).
   4. Wire helmet/cors/csrf/trustProxy into `buildApp()`.
   5. Update `attachSession` for 503 on DB error.
   6. Tag `POST /upload` and `POST /auth/logout` with their
      `csrfContentType` config flags.
   7. Add `/ready` route.
   8. Write API tests for each new behavior; verify the entire existing
      suite still passes unchanged.

2. **Test strategy**:
   - Unit: `originMatchesRequest(originHeader, req)` truth table.
   - API: cross-site POST blocked; non-JSON POST blocked; multipart upload
     still 200; `/auth/logout` still 204; `/auth/me` returns 503 when
     `findSession` throws (use vitest `vi.spyOn` to inject failure);
     `/ready` returns 503 when pool rejects; helmet headers present on
     `/health`; `/uploads/<file>` CSP unchanged.
   - Existing 11 API test files must pass unmodified — that is the
     regression contract.

3. **Rollout**:
   - Deploy as a normal release. No DB migration.
   - Operators: add `TRUST_PROXY=1` to env if behind a proxy. Update
     readiness probe URL from `/health` to `/ready` if applicable.

4. **Rollback**: revert the commit; no persistent state changed.

## Open Questions

- Should `/ready` also include a session table count or just `SELECT 1`?
  → Decided: just `SELECT 1`. Counting rows is a different probe.
- Should we rate-limit `/auth/me`? → P3 in the review, deferred to a
  separate change.
- Should `attachSession` 503 also clear the cookie? → No. The cookie may
  still be valid; clearing on a transient error would force a re-login on
  recovery. Leave it alone.
