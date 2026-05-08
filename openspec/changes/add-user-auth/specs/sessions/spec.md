## ADDED Requirements

### Requirement: Successful login or registration issues a session cookie backed by a sessions row
The system SHALL, upon successful registration or login, generate a 256-bit cryptographically random session id, INSERT a row into `sessions` with `(id, user_id, user_agent, ip, created_at, last_seen_at, expires_at)` where `expires_at = now() + 30 days`, and set a signed cookie named `tf_sid` carrying the session id. The cookie SHALL have attributes `HttpOnly`, `Path=/`, `SameSite=Lax`, `Max-Age=2592000` (30 days), and `Secure` when `NODE_ENV=production`.

#### Scenario: Cookie attributes on login
- **WHEN** a client `POST /auth/login` with valid credentials
- **THEN** the response includes a `Set-Cookie: tf_sid=<value>; HttpOnly; Path=/; SameSite=Lax; Max-Age=2592000` header (and `Secure` if `NODE_ENV=production`), AND a row exists in `sessions` whose `id` matches the cookie value's signed payload

#### Scenario: Sessions row stores client metadata
- **WHEN** a client logs in with `User-Agent: Mozilla/5.0 ...` from IP `203.0.113.10`
- **THEN** the resulting `sessions` row has `user_agent='Mozilla/5.0 ...'` and `ip='203.0.113.10'`

### Requirement: Authenticated routes accept any non-expired session whose id is present in the sessions table
The system SHALL, on every request to a protected route, read the `tf_sid` cookie, verify its signature, look up the session id in `sessions`, and reject (`401 not_authenticated`) if the cookie is missing, the signature is invalid, the session id is not found, or `expires_at <= now()`. On a valid session, the request handler SHALL receive `request.user = {id, username}`.

#### Scenario: Missing cookie on protected route
- **WHEN** a client without a `tf_sid` cookie sends `POST /nodes`
- **THEN** the response is `401 {"error": "not_authenticated"}` and no node is inserted

#### Scenario: Tampered cookie signature
- **WHEN** a client sends `tf_sid=<id>.<bad-signature>`
- **THEN** the response is `401 {"error": "not_authenticated"}` and no DB lookup is performed

#### Scenario: Session expired
- **WHEN** a client's session row has `expires_at` in the past
- **THEN** the response is `401 {"error": "not_authenticated"}` and the request handler is not invoked

#### Scenario: Valid session reaches handler
- **WHEN** a client with a valid, non-expired session `POST /nodes` with valid body
- **THEN** the route handler executes and `request.user.id` equals the `user_id` of the session row

### Requirement: Active sessions are visible to the user owning them
The system SHALL provide `GET /auth/sessions` which returns the calling user's active (non-expired) sessions, each containing `{id, user_agent, ip, created_at, last_seen_at, is_current}`. The current session is marked `is_current: true`. Sessions belonging to other users SHALL NOT be returned.

#### Scenario: List own sessions
- **WHEN** logged-in user "alice" has 3 active sessions and `GET /auth/sessions`
- **THEN** the response is `200 {"sessions": [{...}, {...}, {...}]}` where exactly one has `is_current: true` and all 3 belong to alice

#### Scenario: Anonymous user
- **WHEN** a client without a session `GET /auth/sessions`
- **THEN** the response is `401 {"error": "not_authenticated"}`

### Requirement: Logout deletes the current session row and clears the cookie
The system SHALL provide `POST /auth/logout` which deletes the current session row from the `sessions` table and instructs the client to clear the cookie via `Set-Cookie: tf_sid=; Max-Age=0`.

#### Scenario: Logout when logged in
- **WHEN** a logged-in client `POST /auth/logout`
- **THEN** the session row is deleted, the response is `204 No Content` with `Set-Cookie: tf_sid=; ... Max-Age=0`, and a subsequent `GET /auth/me` returns `{user: null}`

#### Scenario: Logout when not logged in
- **WHEN** a client without a valid session `POST /auth/logout`
- **THEN** the response is `204 No Content` (idempotent — no error)

### Requirement: Users can revoke individual sessions or all other sessions
The system SHALL provide `DELETE /auth/sessions/:id` to revoke a specific session and `DELETE /auth/sessions` to revoke all sessions for the calling user **except the current one**. Both endpoints require an active session. A user MUST NOT be able to delete sessions belonging to another user.

#### Scenario: Revoke a specific other session
- **WHEN** logged-in user "alice" has sessions A (current) and B, and sends `DELETE /auth/sessions/B`
- **THEN** session B is deleted, A is preserved, response is `204 No Content`

#### Scenario: Revoke another user's session is forbidden
- **WHEN** logged-in user "alice" sends `DELETE /auth/sessions/X` where X belongs to "bob"
- **THEN** the response is `404 {"error": "session_not_found"}` (do not leak existence) and X is not deleted

#### Scenario: Log out everywhere except current
- **WHEN** logged-in user "alice" with sessions A (current), B, C sends `DELETE /auth/sessions`
- **THEN** sessions B and C are deleted, A is preserved, response is `204 No Content`

### Requirement: Session activity timestamp is updated lazily to avoid write amplification
The system SHALL update `sessions.last_seen_at` on authenticated requests, but only when the existing `last_seen_at` is older than 5 minutes, so most requests perform zero writes.

#### Scenario: Recent activity does not write
- **WHEN** a session was last seen 30 seconds ago and a new request arrives
- **THEN** no UPDATE on `sessions` is issued

#### Scenario: Stale activity writes
- **WHEN** a session was last seen 10 minutes ago and a new request arrives
- **THEN** an UPDATE sets `last_seen_at = now()`

### Requirement: Expired sessions are cleaned up periodically
The system SHALL periodically remove rows from `sessions` where `expires_at <= now()`. v1 implementation: run cleanup once at server startup. The cleanup SHALL NOT block server readiness; failures SHALL be logged but not crash the process.

#### Scenario: Startup cleanup
- **WHEN** the server starts and `sessions` contains 3 expired rows
- **THEN** within a few seconds of startup, those rows are deleted; non-expired rows are untouched
