## Context

The codebase is a small Fastify + PostgreSQL + React project (`tree-forum`). Current code in `src/auth.js`, `src/routes/media.js`, and `src/routes/nodes.js` has accumulated several security and concurrency defects (see `proposal.md`). The fixes touch ingress validation, an outbound HTTP fetch, and DB write paths — three different layers but all "trust boundary" code, so it makes sense to harden them together.

Constraints:

- ESM + Node 20+ runtime (project uses `"type": "module"` and `node:` prefixed core imports).
- Fastify 5, `@fastify/multipart` already in `package.json`, `undici` already present.
- Existing API tests use `app.inject` (Fastify in-process injection) with Vitest.
- `openspec/specs/` is empty — this change introduces the project's first 4 capability specs.
- Test DB lifecycle is governed by `tests/helpers/db.js` (`ensureSchema`, `resetNodes`).

## Goals / Non-Goals

**Goals:**
- Eliminate the documented P0/P1 vulnerabilities and concurrency bugs without changing the tree's data model.
- Keep the public surface area small: only `POST /upload` request shape changes; all other routes keep their response shapes.
- Each new behavior is covered by at least one API test (happy path + key failure mode).
- All security-relevant invariants are encoded as testable spec requirements (so future regressions are caught by `openspec validate` discipline).

**Non-Goals:**
- No user/auth system overhaul (still single API key).
- No database schema migration. Existing triggers in `sql/schema.sql` stay as-is.
- No frontend redesign; only `client/src/api.js` is touched to use `FormData`.
- No OpenAPI/Swagger generation, no ESLint/CI setup — those are separate proposals.
- No rate-limit policy changes.

## Decisions

### D1: API key — fail-closed + constant-time

**Decision**: When `process.env.API_KEY` is unset on a protected route, respond `503 {error: "server_misconfigured"}` and log an error. Compare provided vs expected with `crypto.timingSafeEqual` after length-equalizing via `Buffer.from`.

**Alternatives considered**:
- *Generate a random key on startup and log it*: convenient for dev, but encourages running without explicit configuration in prod. Rejected.
- *Skip auth in `NODE_ENV !== "production"`*: implicit env-based behavior is exactly the kind of footgun we're removing. Rejected.

**Rationale**: Fail-closed matches the principle of least surprise for a security control. `timingSafeEqual` requires equal-length buffers — we pad by comparing lengths first and only calling it on equal-length inputs (returning false otherwise), which is itself constant-time enough for this threat model (the attacker learns the *length* of the secret, which is acceptable).

### D2: SSRF — connect-time IP pinning

**Decision**: For `/preview`, after the initial DNS check, build an `undici.Agent` with a custom `connect` function that:
1. Re-resolves the hostname *itself* (don't trust the OS DNS cache between the validation and the fetch).
2. Picks one resolved address, re-runs `isPrivateIp` on it, rejects if private.
3. Connects to that *exact pinned IP* (passing it as `hostname` override to `connect`) while keeping the original `Host` header.

The fetch additionally enforces:
- 5s total timeout via `AbortSignal.timeout(5000)`.
- `Content-Type` must start with `text/html` (read from response headers before consuming the body).
- Response body capped at 1 MiB; we read in chunks and abort the stream once the cap is exceeded.

**Alternatives considered**:
- *Just trust `dns.lookup` then call `fetch` normally*: this is the current code; vulnerable to DNS rebinding because `fetch` re-resolves. Rejected.
- *Use a separate HTTP-fetch microservice in a sandbox*: overkill for this project. Deferred.

**Rationale**: The `undici` API supports custom dispatchers/connectors cleanly. Pinning the IP at connect time eliminates the rebinding window without adding infrastructure.

### D3: `isPrivateIp` semantics — explicit allowlist of reserved ranges

**Decision**: Rewrite as `isReservedAddress(ip)` returning `true` for any of: IPv4 private/loopback/link-local/CGNAT/reserved (`0.0.0.0/8`, `10/8`, `100.64/10`, `127/8`, `169.254/16`, `172.16/12`, `192.168/16`, multicast `224/4`, reserved `240/4`), IPv6 unspecified/loopback (`::`, `::1`), unique-local (`fc00::/7` → fc/fd prefix), link-local (`fe80::/10`), IPv4-mapped (`::ffff:0:0/96`), and 4-to-6 translation (`64:ff9b::/96`). All other valid IPs return `false`. Invalid IPs return `true` (fail-closed for parser corner cases).

**Rationale**: Explicit allowlist is too brittle (the public Internet is not enumerable). Reserved-range denylist is the standard SSRF approach. Naming the function `isReservedAddress` makes the intent obvious and avoids the current "default true" trap.

### D4: `/upload` — multipart streaming + magic-byte validation

**Decision**:
- Register `@fastify/multipart` with `limits: { fileSize: 8 MiB, files: 1, fields: 0 }`.
- Handler reads `await request.file()`, writes to a temp filename in `uploads/`, then renames after validation passes.
- Read the first 4100 bytes (sufficient for `file-type` to detect all supported image formats) into a buffer, then call `fileTypeFromBuffer`. If the detected MIME is not in the allowed set OR doesn't match the extension, delete the temp file and return `415`.
- Filename sanitation kept (`Date.now()-<sanitized>`), but the *extension* is now derived from the detected type, not from the upload (so `evil.exe` renamed to `evil.png` would still be detected and rejected).

**Alternatives considered**:
- *Buffer the entire upload then validate*: simpler but a 7 MiB upload sits in memory; current request volumes are tiny so the difference is small, but streaming-then-rename matches Fastify idioms and was free given multipart is already a dependency.
- *Quarantine uploads in a separate folder behind an auth-checked download endpoint*: better defense-in-depth but a larger change. Deferred.

**Rationale**: Magic-byte detection is the canonical fix for ext-spoofing. `file-type` is a 0-runtime-dep, well-maintained library.

### D5: Static `/uploads/*` hardening

**Decision**: Use `@fastify/static`'s `setHeaders` callback to attach:
- `X-Content-Type-Options: nosniff`
- `Content-Disposition: inline` (don't force-download, but prevent type sniffing)
- `Content-Security-Policy: default-src 'none'; img-src 'self'; style-src 'unsafe-inline'`

**Rationale**: Defense-in-depth in case a future change widens the allowed file types or magic-byte detection misses an edge case.

### D6: Root-node creation — idempotent insert

**Decision**: Replace the `SELECT COUNT(*) → branch → INSERT` pattern with:
```sql
INSERT INTO nodes (id, root_id, parent_id, depth, author_name, content)
VALUES (1, 1, NULL, 0, $1, $2)
ON CONFLICT (id) DO NOTHING
RETURNING ...
```
If the returning rowset is empty, the request races against another root creator — return `409 {error: "root_already_exists"}`. Drop the `setval` call (no longer needed since we always pass `id=1` explicitly for root and let the sequence advance on its own for children — but we still need `setval(1)` once after the root insert so that the next child gets `id=2`; encapsulate this in the same transaction).

For child creation, the "is parent valid?" check uses `SELECT id, root_id, depth FROM nodes WHERE id = $1 FOR UPDATE` (locks the parent row).

**Rationale**: Removes the read-modify-write race window and matches PG idioms.

### D7: `child_count` consistency

**Decision**: The `SELECT ... FOR UPDATE` from D6 holds the parent row lock for the duration of the transaction. The subsequent `UPDATE nodes SET child_count = child_count + 1` is then guaranteed to be serialized w.r.t. concurrent siblings.

**Trade-off**: Slightly higher contention on hot parent nodes. Acceptable given the workload (this is a small forum).

### D8: Cursor pair validation

**Decision**: Add `.refine` to `viewQuerySchema`:
```js
.refine(d => (d.cursor_created_at == null) === (d.cursor_id == null),
        { message: "cursor_created_at and cursor_id must both be present or both absent",
          path: ["cursor_id"] })
```

### D9: Grapheme-aware excerpt

**Decision**: Replace `s.slice(0, 200)` with a helper:
```js
function excerpt(s, max = 200) {
  const seg = new Intl.Segmenter("und", { granularity: "grapheme" });
  let out = "", count = 0;
  for (const { segment } of seg.segment(s)) {
    if (count >= max) break;
    out += segment; count++;
  }
  return out;
}
```
`Intl.Segmenter` is available in Node 16+ so no polyfill is needed.

## Risks / Trade-offs

- **[Risk]** Existing deployments without `API_KEY` set will break on next deploy. → **Mitigation**: Highlighted as BREAKING in proposal; `README.txt` and `.env.example` updates included in tasks; release notes will call this out.
- **[Risk]** Existing `/upload` clients (third-party API consumers) will break. → **Mitigation**: BREAKING in proposal; client/src/api.js updated in same PR; document the new contract in spec.
- **[Risk]** `file-type` adds a small dependency. → **Mitigation**: It's MIT, single-author-but-extremely-popular (used by many security tools), zero runtime deps.
- **[Risk]** Connect-time DNS pinning may be incompatible with some proxy setups (HTTP_PROXY env var). → **Mitigation**: Document that `/preview` does not honor proxies; if a proxy is needed in future, threat model needs revisiting.
- **[Risk]** `SELECT ... FOR UPDATE` could deadlock if two requests lock parents in different orders — but each request only locks one parent, so no order-based deadlock is possible.
- **[Trade-off]** Length-leak via `timingSafeEqual` length-check: acceptable since the length is configurable by the operator and not secret in itself.

## Migration Plan

1. Merge change. Bump minor version (breaking flag).
2. Operators set `API_KEY` in `.env` before redeploy (we'll fail-fast at startup if missing — see Open Questions).
3. Any third-party clients of `/upload` must switch to multipart; we publish the new contract in the spec file.
4. Rollback: previous commit restores old behavior; no DB migration is involved so rollback is just `git revert`.

## Open Questions

- **Q1**: Should we additionally fail-fast at *startup* when `API_KEY` is unset (refuse to call `app.listen`)? Currently the design only fails per-request (503). Startup-fail would be louder and less surprising. → **Proposed default**: yes, also check at startup; will confirm during apply.
- **Q2**: Should `/preview` cache results? Out of scope for this change; tracked as a future improvement.
