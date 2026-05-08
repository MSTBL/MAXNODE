## Why

The system currently has zero authentication after API Key removal: any client can `POST /nodes`, `POST /upload`, or modify any data. This makes the service unsafe to expose beyond a trusted local network. We also lack any concept of "user" — every node only carries a self-reported `author_name` string, which means there is no way to enforce that only the original author can edit a node, no way to record an edit audit trail tied to a real identity, and no way for users to manage their own activity.

We are introducing a user account system that authenticates writes while deliberately preserving the existing **anonymous public display**: the publicly visible `author_name` on a node remains a free-text field the user types at post time and may differ from their account username. The real `user_id` is recorded internally for permission checks (edit own posts) and audit (edit history) but is **never exposed in any API response**.

## What Changes

- **NEW** `users` table with `username` (unique) and `password_hash` (argon2id).
- **NEW** `sessions` table backing cookie-based login state, supporting per-session revocation, "log out everywhere", and an active-devices list.
- **NEW** `node_revisions` table recording timestamp + editor for every edit (does not store old content — see design rationale).
- **NEW** `nodes.author_user_id` column linking a node to its real creator (internal only, never serialized).
- **BREAKING** `POST /nodes` now requires an authenticated session; `author_name` in the request body remains free-text and unrelated to the user's account username.
- **BREAKING** Node-mutating endpoints removed for the public: only the original author may edit their own node via the new `PATCH /nodes/:id`.
- **BREAKING** `nodes` schema trigger relaxes the "no UPDATE" rule for the `title`, `content`, and bookkeeping columns owned by the editing flow; all other columns remain immutable.
- **NEW** Endpoints:
  - `POST /auth/register`, `POST /auth/login`, `POST /auth/logout`, `GET /auth/me`
  - `GET /auth/sessions`, `DELETE /auth/sessions/:id`, `DELETE /auth/sessions` (log out everywhere except current)
  - `PATCH /nodes/:id` (author-only edit)
- **MODIFIED** `GET /nodes/:id/view` response gains a `revisions` array `[{edited_at}]` and an `edited_at` (most recent) field on the `self` block. `author_user_id` is **never** included.
- **NEW** Frontend pages: register, login, account settings (active sessions list).
- **NEW** Frontend "edit" affordance only visible to the original author of a node.
- Existing root node (#1) seeded by the migration is reassigned to a system-owned account so the schema constraint that every node has an `author_user_id` can be enforced.

## Capabilities

### New Capabilities
- `user-accounts`: Account lifecycle — register, password hashing rules, username uniqueness, anonymous public display contract.
- `sessions`: Session cookie issuance, validation, revocation, active-sessions API, log-out-everywhere semantics.
- `node-authorship`: Internal author_user_id storage rules, edit permission (only-author-can-edit), edit history recording.

### Modified Capabilities
<!-- No existing main specs to modify (openspec/specs/ is empty). Spec deltas are not needed. -->

## Impact

- **Database**: 3 new tables (`users`, `sessions`, `node_revisions`), 1 new column on `nodes` (`author_user_id`), 1 new column on `nodes` (`edited_at`), trigger `guard_nodes_update` is rewritten to allow scoped edits.
- **Server code**: New `src/auth/` module (password hashing, session issue/verify), new `src/routes/auth.js`, new `src/middleware/requireSession.js`. `src/routes/nodes.js` rewired to require session and accept `PATCH`.
- **Dependencies**: Add `@node-rs/argon2` (Rust-native argon2id, no node-gyp), `@fastify/cookie` for signed cookie handling. Add `crypto` (built-in) for session id generation.
- **Frontend**: New routes `?view=login`, `?view=register`, `?view=account`. New `useCurrentUser` hook reading `/auth/me`. Edit button + edit modal on node detail page. Existing composer requires login.
- **Tests**: New suites `tests/api/auth.test.js`, `tests/api/sessions.test.js`, `tests/api/nodes-edit.test.js`. Existing `tests/api/nodes.test.js` updated to log a test user in via cookie before posting.
- **Migration**: Existing root node (#1) gets `author_user_id` pointed at a seeded `system` user.
- **Security posture**: Restores write protection (was lost when API Key was removed). Adds login rate limiting. Adds CSRF consideration (mitigated via SameSite=Lax cookie + JSON-only mutations).
