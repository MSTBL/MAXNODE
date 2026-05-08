## Why

The current API has several security and correctness issues that put the service at risk: (1) missing `API_KEY` env var silently disables auth, (2) string-equality auth check is timing-attack-vulnerable, (3) the URL preview endpoint is exposed to DNS-rebinding SSRF, (4) uploads are validated only by file extension and use base64-in-JSON which inflates payloads and forces in-memory buffering, (5) public `/uploads/` responses lack hardening headers, and (6) concurrent writes to `nodes` can race on root creation and on `child_count` accounting. These issues should be fixed together because they share threat surface (ingress validation) and several touch the same modules.

## What Changes

- **BREAKING (deployment)**: A missing `API_KEY` env var now fails closed (HTTP 503) instead of silently allowing all traffic. Operators must set `API_KEY` before starting the server.
- API key comparison uses `crypto.timingSafeEqual` to prevent timing attacks.
- `/preview` enforces: HTTPS/HTTP only, no credentials in URL, public-IP only at DNS lookup AND at TCP connect time (DNS-rebinding-safe), `Content-Type: text/html` only, response size cap (1 MiB), 5s total timeout via `AbortSignal`.
- Private-IP detection (`isPrivateIp`) is rewritten with explicit semantics: returns `true` only for known reserved/loopback/link-local ranges (v4 + v6, including IPv4-mapped v6), and `false` for everything else (default-allow public addresses). Loopback `::1` and unspecified `::` remain blocked.
- **BREAKING (API shape)**: `POST /upload` switches from JSON `{filename, data:base64}` to `multipart/form-data` (`@fastify/multipart`, already a dependency). Streams to disk with a hard size cap, validates magic bytes against the allowed image types (not just extension), and rejects on mismatch.
- `/uploads/*` static responses include `X-Content-Type-Options: nosniff`, `Content-Disposition: inline; filename="..."`, and `Content-Security-Policy: default-src 'none'`.
- `POST /nodes` root creation uses `INSERT ... ON CONFLICT DO NOTHING` + rowCount check instead of a `SELECT COUNT(*)` race. The "is there a root?" check uses `SELECT 1 FROM nodes WHERE id = 1 LIMIT 1`.
- `POST /nodes` child creation locks the parent row with `SELECT ... FOR UPDATE` before incrementing `child_count`, eliminating the lost-update race.
- `GET /nodes/:id/view` query schema enforces that `cursor_created_at` and `cursor_id` are both present or both absent (Zod `.refine`).
- `content_excerpt` truncation switches from `String#slice` (byte/char-unit) to `Intl.Segmenter` grapheme-based truncation so emoji and surrogate pairs are not split.
- `package.json`: `test:e2e:install` drops the `--with-deps` flag (no-op on Windows, source of confusion).

## Capabilities

### New Capabilities
- `api-auth`: API key authentication contract — header name, fail-closed behavior, constant-time comparison, error response shape.
- `media-upload`: Image upload contract — transport (multipart), size limits, allowed types (extension + magic-byte), response shape, served-file headers.
- `link-preview`: Outbound URL preview contract — protocol/credential rules, SSRF defenses (DNS + connect-time IP check), response cap, supported response shape.
- `node-tree`: Tree node create/read contract — single-root invariant, depth bound, cursor pagination shape, child-count consistency guarantees, content-excerpt semantics.

### Modified Capabilities
<!-- None: openspec/specs/ is currently empty; everything is new. -->

## Impact

- **Code**: `src/auth.js`, `src/app.js` (multipart registration, static headers), `src/routes/media.js` (rewrite of upload + preview), `src/routes/nodes.js` (root race fix, FOR UPDATE on parent, schema refine, grapheme truncate).
- **APIs (BREAKING)**: `POST /upload` request shape changes; clients must send multipart instead of JSON base64. `client/src/api.js` and any third-party uploader must be updated.
- **Deployment (BREAKING)**: Server refuses to serve protected routes if `API_KEY` is unset. Update `.env`, deployment manifests, and CI.
- **Dependencies**: Add `file-type` (magic-byte detection). `@fastify/multipart` already present.
- **Tests**: Add API tests for auth fail-closed, multipart upload happy/sad paths, magic-byte rejection, preview SSRF rejection (private IP, credentials in URL, oversized response), root-creation idempotency, concurrent child creation child_count consistency, cursor schema validation. Update existing E2E if it relied on JSON upload.
- **Docs**: Update `README.txt` with new `API_KEY` requirement and upload contract.
