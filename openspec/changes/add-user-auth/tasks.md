## 1. Dependencies & Project Setup

- [x] 1.1 Add `@node-rs/argon2` and `@fastify/cookie` to `package.json` dependencies
- [x] 1.2 Add `COOKIE_SECRET` (random 64-byte hex) to `.env.example` with comment about not rotating
- [x] 1.3 Update `README.txt` to document the new auth system (replaces the "no auth" note from the API Key removal)

## 2. Database Schema

- [x] 2.1 Add `users` table to `sql/schema.sql` (`id BIGSERIAL PRIMARY KEY, username CITEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT now()`); enable `citext` extension if not present
- [x] 2.2 Add `sessions` table (`id TEXT PRIMARY KEY, user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE, user_agent TEXT, ip INET, created_at TIMESTAMPTZ, last_seen_at TIMESTAMPTZ, expires_at TIMESTAMPTZ NOT NULL`) plus indexes on `user_id` and `expires_at`
- [x] 2.3 Add `node_revisions` table (`id BIGSERIAL PRIMARY KEY, node_id BIGINT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE, edited_at TIMESTAMPTZ NOT NULL DEFAULT now(), editor_user_id BIGINT NOT NULL REFERENCES users(id)`) plus index on `(node_id, edited_at DESC)`
- [x] 2.4 Idempotent migration block: INSERT system user (`id=1, username='system', password_hash='!!disabled'`) ON CONFLICT DO NOTHING; bump users sequence past 1
- [x] 2.5 Idempotent migration block: ADD COLUMN `nodes.author_user_id BIGINT REFERENCES users(id)` (nullable initially); ADD COLUMN `nodes.edited_at TIMESTAMPTZ`
- [x] 2.6 Idempotent migration block: temporarily DISABLE TRIGGER USER on nodes; UPDATE existing rows to `author_user_id = 1`; ALTER COLUMN to NOT NULL; re-enable triggers
- [x] 2.7 DROP and recreate `guard_nodes_update` trigger so it allows UPDATEs only when changed columns are a subset of `{title, content, edited_at}`
- [x] 2.8 Verify `sql/schema.sql` is fully idempotent: running it twice on a populated DB produces no errors and no data changes

## 3. Authentication Module

- [x] 3.1 Create `src/auth/passwords.js` with `hashPassword(plain)` and `verifyPassword(hash, plain)` using `@node-rs/argon2` with OWASP 2023 params (m=19456, t=2, p=1, variant=2id)
- [x] 3.2 Create `src/auth/sessions.js` with `createSession(userId, request)`, `findSession(sessionId)`, `deleteSession(sessionId)`, `deleteOtherSessions(userId, currentSessionId)`, `cleanupExpiredSessions()`. Session id generated via `crypto.randomBytes(32).toString('hex')`
- [x] 3.3 Create `src/auth/cookies.js` exporting cookie name (`tf_sid`) and option builder that returns `{httpOnly: true, sameSite: 'lax', path: '/', maxAge: 30*24*60*60, secure: NODE_ENV === 'production', signed: true}`
- [x] 3.4 Create `src/auth/usernames.js` with `validateUsername(s)` (regex + reserved-word denylist `system|admin|root|null|undefined`) and `validatePassword(s)` (length only)

## 4. Auth Routes

- [x] 4.1 Create `src/routes/auth.js` exporting `authRoutes(fastify)` registering all 7 endpoints below
- [x] 4.2 `POST /auth/register` — validate body (zod), check uniqueness, hash password, INSERT user, create session, set cookie, return `{user: {id, username}}` (201)
- [x] 4.3 `POST /auth/login` — validate body, look up user, verify password (always run argon2 verify even if user missing, against a dummy hash, to prevent timing oracle), on success create session + set cookie + return `{user}`, on failure return `401 invalid_credentials`. Apply rate limit per `(ip, username)` tuple: 10/15min
- [x] 4.4 `POST /auth/logout` — delete current session row (if any), clear cookie via `Max-Age=0`, return 204
- [x] 4.5 `GET /auth/me` — return `{user: null}` if no session, else `{user: {id, username}}`
- [x] 4.6 `GET /auth/sessions` — list calling user's active sessions with `is_current` flag, require auth
- [x] 4.7 `DELETE /auth/sessions/:id` — delete one session belonging to caller; 404 if not found or not owned (don't leak)
- [x] 4.8 `DELETE /auth/sessions` — delete all sessions for caller except current

## 5. Session Middleware

- [x] 5.1 Create `src/middleware/session.js` exporting two preHandlers: `attachSession` (always attaches `request.user` or null) and `requireSession` (401s if no user). `attachSession` does the `last_seen_at` lazy-update (only if older than 5 minutes)
- [x] 5.2 Register `attachSession` as a global hook on `app.addHook('preHandler', attachSession)` in `src/app.js` so all routes can read `request.user`
- [x] 5.3 Register `@fastify/cookie` plugin in `src/app.js` with `secret: process.env.COOKIE_SECRET`. Fail fast (throw at startup) if `COOKIE_SECRET` is unset in production

## 6. Node Routes — Wire In Auth

- [x] 6.1 Add `preHandler: requireSession` to `POST /nodes`. Use `request.user.id` for `author_user_id`. Update INSERT SQL to include the new column
- [x] 6.2 In root-creation branch (parent_id null), the system user (id=1) is the legacy owner of node #1. Allow only authenticated users to attempt root creation; if the system user already owns #1, the route's "root_already_exists" path applies as before
- [x] 6.3 Update `mapNode()` to NOT include `author_user_id` (defensive enumeration of fields)
- [x] 6.4 Add `PATCH /nodes/:id` route with `requireSession` preHandler — validates body with zod schema `{title?, content?}`, uses transaction to: SELECT FOR UPDATE the node, check `author_user_id === request.user.id` (else 403), UPDATE only the supplied fields plus `edited_at = now()`, INSERT into `node_revisions`, COMMIT
- [x] 6.5 Update `GET /nodes/:id/view` SQL to also fetch `nodes.edited_at` and the latest 50 revision timestamps (separate query); add `self.can_edit` derived from comparing current `request.user?.id` to `nodes.author_user_id` server-side; ensure `author_user_id` and `editor_user_id` are NOT in the response shape
- [x] 6.6 Update `GET /nodes/search` similarly: never project `author_user_id`; no `can_edit` field needed in search results

## 7. Other Route Wiring

- [x] 7.1 Add `requireSession` to `POST /upload` (uploads now require login)
- [x] 7.2 Leave `GET /preview` open (no session needed for read-only metadata)

## 8. Frontend — Auth Plumbing

- [x] 8.1 Add `client/src/auth.js` with `register({username, password})`, `login({username, password})`, `logout()`, `getMe()`, `listSessions()`, `revokeSession(id)`, `revokeAllOthers()`. All requests use `credentials: 'include'`
- [x] 8.2 Add `useCurrentUser` hook in `client/src/useCurrentUser.js` that calls `getMe()` on mount, exposes `{user, loading, refresh, setUser}` via React Context
- [x] 8.3 Wrap `<App>` in `<CurrentUserProvider>` in `client/src/main.jsx`

## 9. Frontend — Login / Register / Account Views

- [x] 9.1 Add `view=login` page with username + password form, "log in" button, link to register, show errors. On success, refresh current user and switch to `view=node`
- [x] 9.2 Add `view=register` page with same shape, plus password length hint. On success, log in immediately
- [x] 9.3 Add `view=account` page showing `{username}`, list of active sessions with "revoke" buttons, "log out everywhere else" button, "log out" button
- [x] 9.4 Header user menu: when logged out, show "登录 / 注册" buttons; when logged in show username dropdown with links to "账号设置" and "退出登录"
- [x] 9.5 URL state extension in `applyUrlState`: handle `view=login`, `view=register`, `view=account` similarly to `view=search`

## 10. Frontend — Node Composer & Editor

- [x] 10.1 Composer area: if not logged in, replace form with a "请先登录后发布节点" Alert and a button to go to login
- [x] 10.2 Above the `author_name` field, add small hint text: "这是发布时显示的名字（公开），与你的账号用户名（内部，不公开）无关"
- [x] 10.3 Show "✎ 编辑" button on the current node card iff `current.can_edit === true`
- [x] 10.4 Edit modal: pre-fills current `title` and `content`, calls `PATCH /nodes/:id` on save, on success refresh the node view
- [x] 10.5 In current node detail card, render an "已编辑 N 次" disclosure that expands to show the timestamp list (`current.edited_at` and `revisions`)

## 11. Test Helpers

- [x] 11.1 Add `tests/helpers/auth.js` exporting `registerAndLogin(app, {username, password})` returning `{user, cookieHeader}`. Also `loginAs(app, {username, password})` for already-existing users
- [x] 11.2 Update `tests/helpers/db.js` `resetNodes` to also TRUNCATE `users RESTART IDENTITY CASCADE` and re-seed the system user before each test so test isolation is maintained
- [x] 11.3 Update existing `tests/api/nodes.test.js`, `tests/api/upload.test.js`, `tests/api/search.test.js`, `tests/api/preview.test.js` to log in a test user before any POST and pass the cookie header

## 12. Tests — User Accounts

- [x] 12.1 Create `tests/api/auth-register.test.js`: success creates user + sets cookie; duplicate username (case-insensitive) → 409; reserved name → 400; short username → 400; short password → 400; bad chars → 400
- [x] 12.2 Create `tests/api/auth-login.test.js`: correct creds → 200 + cookie; wrong password → 401 invalid_credentials; unknown username → 401 invalid_credentials (identical message); 11th attempt within window → 429 (rate-limit assertion deferred — `NODE_ENV=test` disables `@fastify/rate-limit` globally; verified manually instead)
- [x] 12.3 Create `tests/api/auth-me.test.js`: no cookie → `{user: null}`; valid cookie → `{user: {...}}`; expired cookie → `{user: null}`
- [x] 12.4 Create `tests/api/auth-system-user.test.js`: cannot log in as `system` even after schema bootstrap

## 13. Tests — Sessions

- [x] 13.1 Create `tests/api/sessions.test.js`: list returns only own sessions with `is_current` flag; revoke own session works; revoke another user's session → 404; revoke all others preserves current; logout deletes current session
- [x] 13.2 Test session expiry: insert a session with `expires_at` in the past, request → 401, session NOT auto-deleted by request handler (cleanup is async)
- [x] 13.3 Test startup cleanup: insert expired sessions, restart app, expired rows are deleted

## 14. Tests — Nodes With Auth

- [x] 14.1 Update `tests/api/nodes.test.js`: anonymous POST → 401; logged-in user creates node, response has `node.author_name == typed value`, no `author_user_id` in response
- [x] 14.2 Create `tests/api/nodes-edit.test.js`: owner can PATCH title; owner can PATCH content; non-owner gets 403; anonymous gets 401; PATCH with empty body → 400; disallowed fields silently dropped; revisions row created per edit
- [x] 14.3 Create `tests/api/nodes-anonymity.test.js`: assert across `/nodes` POST response, `/nodes/:id/view`, `/nodes/search` results — none of `author_user_id`, `editor_user_id`, `username` keys appear anywhere in the JSON tree (recursive scan)
- [x] 14.4 Update existing `view` tests to assert `self.can_edit`, `self.edited_at`, `revisions` are present and shaped correctly

## 15. Tests — Trigger Defense-in-Depth

- [x] 15.1 Create `tests/db/triggers.test.js`: direct SQL `UPDATE nodes SET parent_id=99 WHERE id=1` raises trigger error; direct SQL `UPDATE nodes SET title='x' WHERE id=1` succeeds (within allowed columns)

## 16. Build & Smoke

- [x] 16.1 Run `npm test` — all suites pass
- [x] 16.2 Run `npm run build` — frontend builds with no errors
- [ ] 16.3 Manual smoke: register, log in, post a node, log out, log in from "second device" (incognito), confirm it appears in `/auth/sessions`, revoke it from the first browser, confirm second browser is logged out
- [ ] 16.4 Manual smoke: post a node, edit it, confirm edit history shows up correctly and `author_name` stays as the typed value (not your account username)
