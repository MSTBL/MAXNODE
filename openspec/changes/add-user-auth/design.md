## Context

The project just removed all API Key authentication, leaving every write endpoint open. We are introducing a real account system as the replacement, but with an unusual twist driven by the product owner: **the publicly displayed `author_name` on a node is not the user's account username — it is a free-text field the poster types each time they post**, allowing intentional anonymization, role-play, or pseudonymous use within a single account.

This means we have **two parallel identity concepts** that must be carefully kept apart:
- **Account identity** (`user_id` + `username`): used only for authentication, authorization, audit. Never appears in API responses about nodes.
- **Display identity** (`author_name` on a node): user-typed at post time, public, may be anything within length limits, may collide with other users' names.

Existing constraints we must respect:
- The `nodes` table has DB triggers (`guard_nodes_insert`, `guard_nodes_update`) that currently forbid all UPDATEs and DELETEs. Editing requires loosening the UPDATE rule.
- The application is single-tree by construction (one root node, id=1). The migration must not break the existing root node.
- We deploy on Windows for development; native modules with `node-gyp` are painful here.
- Tests run serially against a separate `maxnode_test` database via `vitest` `globalSetup`.

## Goals / Non-Goals

**Goals:**
- Restore write protection lost when API Key was removed. Only logged-in users can `POST /nodes`, `POST /upload`, `PATCH /nodes/:id`.
- Preserve full anonymity of public display: no API response ever leaks `author_user_id` or `username` of a poster.
- Author-only edit: a node can be modified only by the account that created it.
- Auditable edit history: every edit records `{node_id, edited_at, editor_user_id}`. The list of timestamps is publicly visible on the node detail page; the editor's user_id is **not** exposed.
- Session control: users can list active sessions, revoke individual sessions, and "log out everywhere".
- Login throttling against brute force.
- Migration: existing root node #1 keeps working; upgrade path is automated by `schema.sql` re-run.

**Non-Goals:**
- Email verification / password reset via email (no SMTP available; deferred).
- OAuth / third-party login.
- Personal access tokens for third-party clients (explicitly removed in previous change; can be re-added later).
- Storing old content in revisions (only timestamps; can be upgraded to full snapshots later).
- Rich account profile pages (avatars, bios, etc.).
- Account deletion / data export (GDPR-style features) — out of scope for this change.
- CSRF tokens. We rely on `SameSite=Lax` cookie + JSON-only mutations + same-origin policy. Acceptable for v1; reconsider if we ever expose form-encoded mutations.
- Admin / moderation roles. All accounts are equal in this change.

## Decisions

### D1: Password hashing — argon2id via `@node-rs/argon2`

**Decision**: Use argon2id with OWASP 2023 recommended parameters (`memoryCost=19456 KiB`, `timeCost=2`, `parallelism=1`). Library: `@node-rs/argon2`.

**Why**:
- argon2id won the Password Hashing Competition and is the current OWASP top recommendation.
- `@node-rs/argon2` ships pre-built Rust binaries for Windows/macOS/Linux — no `node-gyp` compilation pain.
- Self-describing hash format (`$argon2id$v=19$m=...,t=...,p=...$<salt>$<hash>`) lets us tune parameters in the future while old hashes keep verifying.

**Alternatives considered**:
- `bcrypt` (`bcryptjs` for pure JS): older, weaker against GPU attack, but battle-tested. Rejected because argon2 is strictly stronger and adoption friction is gone with `@node-rs/argon2`.
- `scrypt` (Node built-in `crypto.scrypt`): no native dep, but lacks ergonomic verify API and no widely-used parameter recipe. Rejected.

### D2: Session mechanism — opaque cookie + PostgreSQL `sessions` table

**Decision**: On login we generate a 256-bit random session id, store `(id, user_id, user_agent, ip, created_at, last_seen_at, expires_at)` in `sessions`, and set a signed cookie `tf_sid=<id>` with `HttpOnly`, `SameSite=Lax`, `Secure` (in production), 30-day expiry.

**Why**:
- Real-time revocation is required by use cases (logout, kick a device, "log out everywhere" after password change). JWT cannot revoke without an extra blacklist, defeating its main advantage.
- Single backend, single database, no microservices — JWT's stateless cross-service strength has no application here.
- PostgreSQL is already in the stack; no need for Redis. Sessions for a forum-scale workload are tiny (1 row per active login, indexed by id).
- Signing the cookie value with `@fastify/cookie`'s secret prevents tampering and lets us detect malformed cookies cheaply before a DB hit.

**Cookie attributes**:
- `HttpOnly`: defends against XSS reading the token.
- `SameSite=Lax`: blocks cross-site POST CSRF for our JSON endpoints; still allows top-level GETs (e.g., links).
- `Secure`: set when `NODE_ENV === "production"` only, so local `http://localhost` dev keeps working.
- `Path=/`: cookie available across the whole app.
- `Max-Age=30 days`: matches `sessions.expires_at`; extended on activity (sliding window via `last_seen_at` write throttled to once/5min).

**Alternatives considered**:
- JWT: rejected (D1 reasoning above).
- Server-signed cookie carrying user_id (no DB row): no revocation — same JWT problem in disguise.
- Redis-backed sessions: premature; no Redis in stack today.

### D3: Display name remains free-text on `nodes.author_name`; `author_user_id` is internal-only

**Decision**:
- `nodes.author_name VARCHAR(64)` keeps its current semantics: user-typed at post time, public, no uniqueness constraint, no relation to any user account.
- `nodes.author_user_id BIGINT NOT NULL REFERENCES users(id)` is a new column populated from the authenticated session. **It MUST NOT appear in any JSON serialization** of a node.

**Why**:
- This is the product requirement (user explicitly asked for "anonymous display, real-identity edits").
- Collapsing them would force users into a single public identity per account, breaking the design intent.
- Keeping the columns physically separate makes accidental leakage impossible at the SQL layer (we just never `SELECT author_user_id` in node-view queries).

**Enforcement strategy**:
- The node-view, search, and create response handlers explicitly enumerate the columns they project; `author_user_id` is never in those lists.
- A new test (`tests/api/nodes-anonymity.test.js`) asserts that responses for `/nodes/:id/view`, `/nodes/search`, and `POST /nodes` never contain the keys `author_user_id`, `editor_user_id`, or `username`.

### D4: Edit permission — only the account that created the node

**Decision**: `PATCH /nodes/:id` requires session. Authorization rule: the request is allowed iff `nodes.author_user_id === session.user_id`. No moderator override in this change.

**Editable fields**: `title`, `content` only. Not `author_name` (immutable display history), not `parent_id`/`depth`/`root_id` (would break the tree).

**DB-level enforcement**: The rewritten `guard_nodes_update` trigger denies any UPDATE that tries to change a column outside `{title, content, edited_at}`. This is defense-in-depth against application bugs.

**Why edits at all when nodes were originally immutable?**: User feedback: "I want to fix typos in my own posts." Strict immutability was an early design choice, not a hard requirement.

### D5: Edit history — timestamps-only via `node_revisions` table

**Decision**: Each successful edit inserts one row into `node_revisions(id, node_id, edited_at, editor_user_id)`. The node-view response includes `revisions: [{edited_at}, ...]` (newest first, capped at 50) and `self.edited_at` (most recent or null).

**Why timestamps only, not snapshots**:
- Storage: nodes are up to 50 KB; full snapshots multiply storage cost by edit count.
- Product need today is "show that this post has been edited and when". Diff/restore are not asked-for.
- Upgrade path: `node_revisions` can later add `old_title TEXT, old_content TEXT` columns. The API contract `revisions: [{edited_at}]` can grow new optional fields without breaking clients.

**Editor identity**: `editor_user_id` is recorded for forensic / audit purposes (e.g., future moderator tools) but is **not exposed** in the API. Same anonymization principle as `author_user_id`.

### D6: Trigger relaxation — surgical, not removal

**Decision**: Replace `guard_nodes_update` with a version that allows UPDATE only if:
- The author_user_id matches the session-bound editor (enforced at app layer; trigger cannot read sessions).
- The set of changed columns ⊆ `{title, content, edited_at}`.

The `guard_nodes_delete` trigger stays — nodes are still never deleted; we have no "delete my post" feature.

**Why the trigger doesn't check session**: PostgreSQL triggers can't see HTTP context. Authorization is enforced at the route layer. The trigger is the safety net against accidental UPDATEs in scripts, migrations, or future code that bypasses the route logic.

### D7: System user for legacy data

**Decision**: The migration creates a `system` user (id 1, password_hash = invalid sentinel like `'!!disabled'` so it can never log in) and assigns the existing root node #1's `author_user_id = 1`. Any node already in the DB without a known author also gets attached to this user.

**Why**:
- `nodes.author_user_id` will be `NOT NULL` going forward; legacy rows need a value.
- Using a real user row (instead of a magic NULL) keeps FKs clean and lets the rest of the code treat all nodes uniformly.
- The `'!!disabled'` sentinel is not a valid argon2id hash, so `verify()` will always return false — login is impossible.

### D8: Brute-force protection on login

**Decision**: `POST /auth/login` is rate-limited per (IP, username) tuple via `@fastify/rate-limit`'s `keyGenerator`. Limit: 10 attempts per 15 minutes per tuple. Failed attempts above the limit return 429.

Successful login resets nothing additional — rate limiter has its own decay window.

**Why per-(IP, username)** instead of per-IP or per-username:
- Per-IP only: legitimate users on shared NAT IPs could be locked out by one attacker.
- Per-username only: distributed attackers can spread across IPs to evade.
- Combined: requires an attacker to control many IPs **and** target one username — practically the right balance.

**Login response uniformity**: Failed login always returns 401 `{error: "invalid_credentials"}` regardless of whether the username exists or the password is wrong. Prevents username enumeration.

### D9: CSRF posture — `SameSite=Lax` + JSON-only

**Decision**: We don't add CSRF tokens in this change. Defense layers we rely on:
1. `SameSite=Lax` cookie blocks cross-site automatic POSTs.
2. All mutating endpoints require `Content-Type: application/json` (already enforced by Fastify body parser); HTML forms can't easily produce that without explicit JS.
3. Origin policy for our own JS keeps requests same-origin.

**Trade-off**: An attacker who can run JS on a same-origin context (e.g., XSS) can call our API, but at that point CSRF tokens wouldn't help either — they'd just steal the token from the page. We accept this and treat XSS prevention as the primary defense.

If we ever add traditional HTML form submission to a mutating endpoint, we MUST add CSRF tokens. Documented as a future requirement.

### D10: Frontend integration — minimal new routes within the existing query-string router

**Decision**: Keep using the project's lightweight URL-state pattern (no react-router). New views:
- `/?view=login` — login form, redirects back to previous view on success
- `/?view=register` — registration form
- `/?view=account` — current user info + active sessions list with revoke buttons

The "current user" state is fetched once on app mount (`GET /auth/me`) and stored in a `useCurrentUser` hook context. Composer area shows the user's username with a hint "this is private; what name appears on your post is the field below" plus the existing free-text `author_name` field.

The "edit" pencil icon appears on a node's detail card only when `currentUser.id === node._editable === true` — the server tells us whether the current user can edit (rather than exposing `author_user_id` for the client to compare). This preserves anonymization while giving the UI the signal it needs.

**API design hint**: `GET /nodes/:id/view` response gains `self.can_edit: boolean` derived server-side. No `author_user_id` ever ships.

### D11: Edit UI form factor — button + modal dialog

**Decision**: The "edit" affordance on the node detail card is a small `✎ 编辑` button. Clicking it opens a centered modal dialog containing two fields (title input + Markdown editor pre-filled with current content) and `取消 / 保存` actions. Save calls `PATCH /nodes/:id` and on success closes the modal and refreshes the view.

**Why over inline editing**:
- Reuses the existing composer's Markdown editor component without coupling layout.
- Editing is infrequent — modal friction is acceptable, layout stability matters more.
- View vs. edit modes are visually distinct (modal overlay vs. card content), reducing accidental edits.
- Matches the convention of comparable forums (Discourse, GitHub, Stack Overflow).

**Edit history disclosure**: Defaults to collapsed. The card shows `已编辑 N 次` as a clickable label that expands to a list of timestamps. When `N === 0` the disclosure is not rendered at all.

## Risks / Trade-offs

- **[Risk]** Cookie auth + cross-port dev: Vite dev server runs on `:5173` and Fastify on `:3000`. A cookie set by `:3000` must reach `:5173` requests via Vite's proxy.
  → **Mitigation**: Confirm Vite's proxy is configured to forward cookies (default behavior). Document `VITE_DEV_SERVER_URL` interaction.

- **[Risk]** Existing tests assume no auth needed for `POST /nodes`. Adding session requirement breaks all of them.
  → **Mitigation**: Add a `loginAs(testUser)` helper in `tests/helpers/auth.js` that registers a user, logs in, and returns the cookie header. Update existing tests in one pass.

- **[Risk]** Migration of existing root node: if `nodes.author_user_id NOT NULL` is added before the system user exists, the ALTER fails.
  → **Mitigation**: Migration order in `schema.sql`: create `users`, INSERT system user, ADD COLUMN author_user_id NULLable, UPDATE existing rows to system user, ALTER COLUMN to NOT NULL. Wrap in `DO $$ ... $$` block guarded by `information_schema.columns` lookup so re-running is idempotent.

- **[Risk]** `sessions` table grows unbounded if we never delete expired rows.
  → **Mitigation**: A scheduled cleanup query `DELETE FROM sessions WHERE expires_at < now()` should run periodically. v1: run on app startup (cheap, infrequent). v2: cron-like timer.

- **[Risk]** `last_seen_at` write on every request causes write amplification.
  → **Mitigation**: Update `last_seen_at` only if the value is older than 5 minutes (compare with `now() - interval '5 minutes'` in the WHERE clause, so most requests do zero writes).

- **[Risk]** Free-text `author_name` lets a user impersonate another user's posts.
  → **Accepted trade-off**: This is the explicit product design. Users see this is a system where display names are not authoritative. We may later add a UI hint "this name is not verified" if abuse appears.

- **[Risk]** Username enumeration via registration error ("username taken").
  → **Accepted trade-off**: `POST /auth/register` returns 409 `{error: "username_taken"}` on conflict; this leaks existence. The alternative ("send a confirmation email regardless") needs SMTP we don't have. Forum norms accept this leak.

- **[Risk]** Cookie secret rotation invalidates all sessions.
  → **Mitigation**: `COOKIE_SECRET` env var is set once and persisted. Document in `.env.example`. If rotation is ever needed, accept that all users must re-login.

- **[Risk]** Argon2id parameters (~50ms per hash) make registration/login slow under contention.
  → **Accepted trade-off**: This is the intentional design of password hashing. Rate limit (D8) prevents abuse. CPU cost per legitimate login is negligible.

## Migration Plan

1. **Schema changes** (idempotent additions to `sql/schema.sql`):
   1. `CREATE TABLE users` if not exists.
   2. `INSERT INTO users (id=1, username='system', password_hash='!!disabled') ON CONFLICT DO NOTHING;` then bump sequence past 1.
   3. `CREATE TABLE sessions` if not exists.
   4. `CREATE TABLE node_revisions` if not exists.
   5. `ALTER TABLE nodes ADD COLUMN IF NOT EXISTS author_user_id BIGINT REFERENCES users(id)` (nullable initially).
   6. `UPDATE nodes SET author_user_id = 1 WHERE author_user_id IS NULL` (with trigger temporarily disabled).
   7. `ALTER TABLE nodes ALTER COLUMN author_user_id SET NOT NULL`.
   8. `ALTER TABLE nodes ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ`.
   9. Drop and recreate `guard_nodes_update` with the new allowlist of editable columns.
2. **Code rollout**: deploy server with new routes and middleware; existing GET endpoints remain unauthenticated and behave the same.
3. **First-run UX**: anonymous users hitting the composer get redirected to register/login.
4. **Rollback**: if a critical bug appears, revert server code; the schema additions are non-destructive (no column drops, only adds + a single trigger replacement). The previous trigger can be reinstalled to restore strict immutability if needed.

## Open Questions

- Should the "edited" indicator on the UI show a count ("edited 3 times") or just "edited"? — Defer to UI implementation; both are cheap.
- Do we want a max number of edits per node (e.g., 100) to prevent abuse? — Defer; not currently a concern.
- Should the system user's name "system" be reserved (i.e., disallow registration with that username)? — Yes; will be enforced as a hardcoded denylist alongside other reserved words like "admin", "root".
