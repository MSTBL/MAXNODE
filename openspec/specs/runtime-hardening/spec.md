# runtime-hardening Specification

## Purpose
TBD - created by archiving change harden-runtime. Update Purpose after archive.
## Requirements
### Requirement: Baseline HTTP security headers

The application SHALL apply baseline HTTP security headers to all responses
served by Fastify, regardless of route.

The minimum header set is:

- `X-Content-Type-Options: nosniff`
- `X-Frame-Options: DENY` (or equivalent `Content-Security-Policy:
  frame-ancestors 'none'`)
- `Referrer-Policy: no-referrer`
- `Cross-Origin-Resource-Policy: same-origin`
- `Cross-Origin-Opener-Policy: same-origin`
- `Strict-Transport-Security` with `max-age >= 15552000` (180 days), but
  ONLY when `NODE_ENV === "production"`
- A `Content-Security-Policy` header on HTML responses

The per-`/uploads/*` CSP defined in `src/app.js` (image-only, no scripts)
SHALL continue to be applied and SHALL take precedence over the baseline
CSP for upload responses.

#### Scenario: Headers present on health endpoint

- **WHEN** a client sends `GET /health`
- **THEN** the response includes `X-Content-Type-Options: nosniff`,
  `Referrer-Policy: no-referrer`, and a non-empty `Content-Security-Policy`

#### Scenario: HSTS only in production

- **WHEN** the server runs with `NODE_ENV=production` and a client sends
  any request
- **THEN** the response includes a `Strict-Transport-Security` header
- **WHEN** the server runs with `NODE_ENV=test` or `NODE_ENV=development`
- **THEN** the response does NOT include a `Strict-Transport-Security` header

#### Scenario: Upload CSP is preserved

- **WHEN** a client requests `GET /uploads/<existing-file>`
- **THEN** the response `Content-Security-Policy` header equals the
  upload-specific policy `default-src 'none'; img-src 'self'; style-src
  'unsafe-inline'` and is NOT replaced by the global baseline CSP

### Requirement: Same-origin CORS policy

The application SHALL reject all cross-origin requests by default. There
is no allow-list of trusted origins in this version.

#### Scenario: Cross-origin preflight rejected

- **WHEN** a browser sends an `OPTIONS` preflight request to any route
  with `Origin: https://evil.example`
- **THEN** the response does NOT include `Access-Control-Allow-Origin`
  matching that origin

#### Scenario: Same-origin request unaffected

- **WHEN** a same-origin browser request is made to any route
- **THEN** the request succeeds with its normal status code and the
  response is not blocked by CORS-imposed headers

### Requirement: JSON Content-Type required for mutating routes

The application SHALL require `Content-Type: application/json` on every `POST`, `PATCH`, `PUT`, and `DELETE` request **that carries a non-empty body**, before the route handler runs. Bodyless mutating requests (no `Content-Length` or `Content-Length: 0` and no `Transfer-Encoding`) SHALL skip the Content-Type check, because there is no body to misinterpret. Violations SHALL respond with HTTP `415` and JSON body `{"error": "unsupported_media_type"}`. The response MUST be produced before any business handler runs, so no side effects occur.

For every request whose method is `POST`, `PATCH`, `PUT`, or `DELETE`, the
application SHALL require the `Content-Type` header to begin with
`application/json` BEFORE the route handler runs **whenever the request
carries a non-empty body**. Requests with no body (no `Content-Length` or
`Content-Length: 0`, and no `Transfer-Encoding: chunked`) SHALL bypass the
Content-Type check. Violations SHALL respond with HTTP `415` and JSON body
`{"error": "unsupported_media_type"}`. The response MUST be produced before
any business handler runs, so no side effects occur.

Two route-level exceptions apply regardless of body presence:

1. `POST /upload` SHALL require `Content-Type` to begin with
   `multipart/form-data`.
2. `POST /auth/logout` SHALL accept any `Content-Type` (including a missing
   header), because it carries no body.

#### Scenario: Form-encoded POST blocked

- **WHEN** a client sends `POST /nodes` with
  `Content-Type: application/x-www-form-urlencoded` and any body
- **THEN** the response status is `415`
- **AND** the response body is `{"error": "unsupported_media_type"}`
- **AND** no `nodes` row is inserted

#### Scenario: text/plain POST blocked

- **WHEN** a client sends `POST /auth/login` with
  `Content-Type: text/plain`
- **THEN** the response status is `415`

#### Scenario: JSON POST allowed

- **WHEN** a client sends `POST /auth/login` with
  `Content-Type: application/json` and a valid body
- **THEN** the route handler runs and returns its normal response code

#### Scenario: Multipart upload allowed

- **WHEN** an authenticated client sends `POST /upload` with
  `Content-Type: multipart/form-data; boundary=...` and a valid image part
- **THEN** the route handler runs and returns its normal `200` response

#### Scenario: Multipart on JSON-only route blocked

- **WHEN** a client sends `POST /nodes` with
  `Content-Type: multipart/form-data; boundary=...`
- **THEN** the response status is `415`

#### Scenario: Logout with no body allowed

- **WHEN** an authenticated client sends `POST /auth/logout` with no
  `Content-Type` header and an empty body
- **THEN** the response status is `204`

#### Scenario: Bodyless DELETE allowed without Content-Type

- **WHEN** an authenticated client sends `DELETE /auth/sessions/<id>` with
  no `Content-Type` header and no request body
- **THEN** the request is NOT rejected with `415` and the route handler runs

### Requirement: Cross-site mutation guard

The application SHALL reject cross-site `POST`/`PATCH`/`PUT`/`DELETE` requests by inspecting the `Sec-Fetch-Site` and `Origin` headers before any route handler runs. Rejected requests SHALL respond with HTTP `403` and JSON body `{"error": "cross_site_blocked"}`.

The decision rule MUST be evaluated in this order:

1. If `Sec-Fetch-Site` is `same-origin`, `same-site`, or `none`, allow.
2. If `Sec-Fetch-Site` is `cross-site`, reject.
3. If `Sec-Fetch-Site` is missing:
   - If `Origin` is missing, allow (server-to-server / curl / test client).
   - If `Origin` is present and its scheme + host + port equals the
     request's own origin (computed from `request.protocol` and
     `request.host`, honoring `trustProxy`), allow.
   - Otherwise reject.

The Content-Type guard MUST run first; a request that fails Content-Type
checks SHALL receive `415` regardless of its `Sec-Fetch-Site`/`Origin`.

#### Scenario: Cross-site POST blocked

- **WHEN** a client sends `POST /nodes` with valid JSON,
  `Sec-Fetch-Site: cross-site`, and `Origin: https://evil.example`
- **THEN** the response status is `403`
- **AND** the response body is `{"error": "cross_site_blocked"}`

#### Scenario: Same-origin POST allowed

- **WHEN** a client sends `POST /nodes` with valid JSON and
  `Sec-Fetch-Site: same-origin`
- **THEN** the route handler runs

#### Scenario: Mismatched Origin without Sec-Fetch-Site blocked

- **WHEN** a client sends `POST /nodes` with valid JSON, no
  `Sec-Fetch-Site`, and `Origin: https://evil.example` while the request
  was made to host `127.0.0.1:3000`
- **THEN** the response status is `403`

#### Scenario: Server-to-server request allowed

- **WHEN** a client (e.g. supertest, curl) sends `POST /nodes` with valid
  JSON, no `Sec-Fetch-Site` header, and no `Origin` header
- **THEN** the route handler runs

#### Scenario: Sec-Fetch-Site beats Origin

- **WHEN** a client sends `POST /nodes` with `Sec-Fetch-Site: same-origin`
  and `Origin: https://evil.example`
- **THEN** the route handler runs (Sec-Fetch-Site is consulted first and
  is unforgeable by browser JS)

### Requirement: Distinguish missing session from session-lookup failure

The session-loading middleware SHALL distinguish "no valid session" from
"could not determine session because of a system fault". Specifically:

- A missing, malformed, expired, or unsigned-invalid session cookie SHALL
  resolve `request.user = null` and `request.session = null` and continue
  the request, exactly as today.
- An unexpected error thrown by the underlying session lookup (e.g. the
  database is unreachable, a query fails) SHALL short-circuit the request
  with HTTP `503` and JSON body
  `{"error": "session_lookup_unavailable"}`. The session cookie SHALL NOT
  be cleared in this case.

#### Scenario: Missing cookie resolves to anonymous

- **WHEN** a client sends `GET /auth/me` with no `tf_sid` cookie
- **THEN** the response status is `200`
- **AND** the response body is `{"user": null}`

#### Scenario: Expired session resolves to anonymous

- **WHEN** a client sends `GET /auth/me` with a `tf_sid` cookie that
  signs to an expired session id
- **THEN** the response status is `200`
- **AND** the response body is `{"user": null}`

#### Scenario: DB error returns 503

- **WHEN** a client sends `GET /auth/me` with any cookie value AND the
  underlying session-lookup query throws
- **THEN** the response status is `503`
- **AND** the response body is `{"error": "session_lookup_unavailable"}`
- **AND** the `Set-Cookie` header (if any) does NOT clear `tf_sid`

### Requirement: Reverse-proxy-aware client IP

The Fastify instance SHALL honor the `TRUST_PROXY` environment variable.
When `TRUST_PROXY=1`, Fastify SHALL be constructed with `trustProxy:
true` so that `request.ip`, `request.protocol`, and `request.host`
reflect the leftmost trusted entries of `X-Forwarded-*` headers.

When `TRUST_PROXY` is unset or any value other than `1`, the Fastify
instance SHALL be constructed with `trustProxy: false` (current
behavior).

The rate-limit `keyGenerator` SHALL key on `request.ip`. Combined with
the `trustProxy` setting, this produces:

- per-real-client-IP limits when behind a proxy with `TRUST_PROXY=1`
- per-direct-socket-peer limits otherwise

#### Scenario: TRUST_PROXY honored

- **WHEN** the server starts with `TRUST_PROXY=1` and a request arrives
  with `X-Forwarded-For: 203.0.113.10`
- **THEN** `request.ip` inside the handler equals `203.0.113.10`

#### Scenario: TRUST_PROXY disabled by default

- **WHEN** the server starts without `TRUST_PROXY` set and a request
  arrives with `X-Forwarded-For: 203.0.113.10`
- **THEN** `request.ip` inside the handler equals the direct socket peer
  address (NOT `203.0.113.10`)

### Requirement: Readiness probe distinct from liveness

The application SHALL expose two separate health endpoints:

- `GET /health` SHALL return HTTP `200` with body `{"ok": true}` whenever
  the Fastify process is alive. It SHALL NOT touch the database.
- `GET /ready` SHALL return HTTP `200` with body `{"ok": true}` only when
  a `SELECT 1` against the configured `pg.Pool` completes within 1
  second. Otherwise it SHALL return HTTP `503` with body `{"ok": false}`.

#### Scenario: Health does not query DB

- **WHEN** the database is unreachable AND a client sends `GET /health`
- **THEN** the response status is `200`
- **AND** the response body is `{"ok": true}`

#### Scenario: Ready returns 200 when DB is up

- **WHEN** the database is healthy AND a client sends `GET /ready`
- **THEN** the response status is `200`
- **AND** the response body is `{"ok": true}`

#### Scenario: Ready returns 503 when DB is down

- **WHEN** the underlying `pg.Pool.query("SELECT 1")` rejects (or hangs
  longer than 1 second) AND a client sends `GET /ready`
- **THEN** the response status is `503`
- **AND** the response body is `{"ok": false}`

