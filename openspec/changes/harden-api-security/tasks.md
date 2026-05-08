## 1. Dependencies & Configuration

- [x] 1.1 Add `file-type` to `dependencies` in `package.json` and run `npm install`
- [x] 1.2 Update `package.json` script: change `test:e2e:install` to `playwright install` (drop `--with-deps`)
- [x] 1.3 Add `.env.example` documenting required `API_KEY` and optional `DATABASE_URL`, `DISABLE_RATE_LIMIT`, `DEBUG_NODES`, `VITE_DEV_SERVER_URL`
- [x] 1.4 Update `README.txt` to document the new `API_KEY` requirement (server refuses requests if unset) and the new multipart `/upload` contract

## 2. API Auth Hardening (`src/auth.js`)

- [x] 2.1 Rewrite `requireApiKey` to fail-closed (503 `server_misconfigured`) when `API_KEY` is unset/empty, with error-level log
- [x] 2.2 Use `crypto.timingSafeEqual` on equal-length buffers; reject unequal-length without calling timingSafeEqual
- [x] 2.3 Optional startup guard in `src/server.js`: log a warning at startup when `API_KEY` is missing (does not exit; per-request 503 is the contract)

## 3. Static Upload Hardening (`src/app.js`)

- [x] 3.1 In the `/uploads/` `fastifyStatic` registration, add a `setHeaders` callback that attaches `X-Content-Type-Options: nosniff`, `Content-Disposition: inline`, `Content-Security-Policy: default-src 'none'; img-src 'self'; style-src 'unsafe-inline'`
- [x] 3.2 Register `@fastify/multipart` with `limits: { fileSize: 8 * 1024 * 1024, files: 1, fields: 0 }` before `mediaRoutes`

## 4. Media Upload Rewrite (`src/routes/media.js`)

- [x] 4.1 Replace base64-JSON `/upload` handler with a multipart handler using `request.file()`
- [x] 4.2 Stream upload to a temp file in `uploads/`, capture first ~4100 bytes for `fileTypeFromBuffer` detection
- [x] 4.3 Validate detected MIME against allowed image set (`image/png`, `image/jpeg`, `image/gif`, `image/webp`, `image/heic`, `image/heif`); on mismatch, delete temp file and return `415 unsupported_file_type`
- [x] 4.4 Derive final extension from detected MIME (not from client filename); rename temp file to `${Date.now()}-${sanitized}.<ext>`
- [x] 4.5 Return `413 file_too_large` on multipart `fileSize` limit error
- [x] 4.6 Sanitize the persisted filename component to `[A-Za-z0-9._-]` only

## 5. SSRF / Preview Hardening (`src/routes/media.js`)

- [x] 5.1 Rewrite `isPrivateIp` as `isReservedAddress(ip)` covering IPv4 ranges (`0.0.0.0/8`, `10/8`, `100.64/10`, `127/8`, `169.254/16`, `172.16/12`, `192.168/16`, `224/4`, `240/4`) and IPv6 ranges (`::`, `::1`, `fc00::/7`, `fe80::/10`, `::ffff:0:0/96`, `64:ff9b::/96`); fail-closed for invalid input
- [x] 5.2 Update `validatePreviewUrl` to use the new helper and to emit `private_address_blocked` on any reserved match
- [x] 5.3 Build an `undici.Agent` with a custom `connect` that pins the validated IP at TCP-connect time (DNS-rebinding-safe)
- [x] 5.4 Use `AbortSignal.timeout(5000)` for total timeout; check response `Content-Type` starts with `text/html` (else `400 unsupported_content_type`)
- [x] 5.5 Stream response body with a 1 MiB cap; abort and return `500 fetch_failed` on overrun

## 6. Node-Tree Concurrency Fixes (`src/routes/nodes.js`)

- [x] 6.1 Replace root existence check `SELECT COUNT(*)` with `SELECT 1 FROM nodes WHERE id = 1 LIMIT 1`
- [x] 6.2 Use `INSERT ... ON CONFLICT (id) DO NOTHING RETURNING ...` for root insert; if no row returned, respond `409 root_already_exists`
- [x] 6.3 For child insert, change parent SELECT to `SELECT id, root_id, depth FROM nodes WHERE id = $1 FOR UPDATE`
- [x] 6.4 Keep `child_count` increment as-is — now correct because parent row is locked
- [x] 6.5 Add `.refine` to `viewQuerySchema` requiring `cursor_created_at` and `cursor_id` to be both present or both absent
- [x] 6.6 Add `excerpt(s, max=200)` helper using `Intl.Segmenter`; replace both `.slice(0, 200)` calls in `/nodes/:id/view`
- [x] 6.7 Remove the scattered `if (debugNodes)` log lines in favor of `request.log.debug(...)` (controlled by `LOG_LEVEL`)

## 7. Frontend (`client/src/api.js`)

- [x] 7.1 Update the upload helper to send `FormData` with a `file` part instead of JSON `{filename, data}`
- [x] 7.2 Drop client-side base64 encoding; pass the `File` object directly
- [x] 7.3 Smoke-check `App.jsx` to ensure it still calls the upload helper with a `File` (no source-of-truth changes elsewhere)

## 8. Tests — API (`tests/api/`)

- [x] 8.1 Add `tests/api/auth.test.js`: unset `API_KEY` → 503; empty `API_KEY` → 503; correct key → handler reached; wrong key (equal & different length) → 401
- [x] 8.2 Add `tests/api/upload.test.js`: multipart valid PNG → 200 + URL; oversized → 413; wrong-magic (text bytes named `.png`) → 415; mismatched magic vs ext → 415; legacy JSON body → 4xx
- [x] 8.3 Add `tests/api/preview.test.js`: missing url → 400; non-http scheme → 400; credentials in URL → 400; `localhost`/`127.0.0.1`/`192.168.*`/`[::1]` → 400 `private_address_blocked`; (use a local fixture HTTP server) oversized HTML → 500; non-text/html content-type → 400; happy path with OG tags → 200
- [x] 8.4 Extend `tests/api/nodes.test.js`: concurrent root creators (two parallel `app.inject`) → exactly one 201; ten concurrent children → all 201 + `child_count == 10`; cursor without pair → 400; unknown parent → 404; depth=33 → 400
- [x] 8.5 Add `tests/api/uploads-headers.test.js`: GET `/uploads/<existing>` includes the three security headers

## 9. Tests — E2E (`tests/e2e/`)

- [ ] 9.1 Update or add a smoke test that exercises the new multipart upload flow from the UI (only if existing flow covered upload; otherwise leave for a follow-up) — DEFERRED: existing E2E does not cover upload; out of scope for this change.

## 10. Validation & Verification

- [x] 10.1 Run `npm test` (Vitest) — all green (40/40 passing)
- [x] 10.2 Run `openspec validate harden-api-security --strict` — passes
- [ ] 10.3 Manual smoke: `npm run dev`, create root + child via UI, upload an image, request a preview for a public URL — to be performed by the operator
- [ ] 10.4 Manual smoke: temporarily unset `API_KEY` and confirm 503 on `POST /nodes` — to be performed by the operator
