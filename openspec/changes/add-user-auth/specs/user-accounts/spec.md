## ADDED Requirements

### Requirement: User registration creates a new account with a unique username
The system SHALL allow a client to create a new account by submitting a `username` and `password`. Usernames SHALL be case-insensitively unique across the `users` table. Passwords SHALL be hashed with argon2id (variant 2id, OWASP 2023 parameters) before storage. The plaintext password SHALL never be persisted or logged.

#### Scenario: Successful registration
- **WHEN** a client `POST /auth/register` with body `{"username": "alice", "password": "correcthorsebattery"}` and no account named "alice" (case-insensitive) exists
- **THEN** the response is `201` with body `{"user": {"id": <number>, "username": "alice"}}` and a session cookie is set so the client is logged in immediately

#### Scenario: Username already taken (case-insensitive)
- **WHEN** an account with username "Alice" already exists and a client `POST /auth/register` with `{"username": "alice", ...}`
- **THEN** the response is `409 {"error": "username_taken"}` and no row is inserted

#### Scenario: Reserved username rejected
- **WHEN** a client `POST /auth/register` with `{"username": "system", ...}` (or `"admin"`, `"root"`)
- **THEN** the response is `400 {"error": "username_reserved"}`

### Requirement: Username and password format validation
The system SHALL validate username and password format on registration. Usernames SHALL match `^[a-zA-Z0-9_-]{3,32}$`. Passwords SHALL be at least 8 characters and at most 200 characters; no character class requirements (per NIST SP 800-63B).

#### Scenario: Username too short
- **WHEN** a client `POST /auth/register` with `{"username": "ab", "password": "longenough"}`
- **THEN** the response is `400 {"error": "invalid_body"}` with detail indicating username length

#### Scenario: Password too short
- **WHEN** a client `POST /auth/register` with `{"username": "alice", "password": "1234567"}`
- **THEN** the response is `400 {"error": "invalid_body"}` with detail indicating password length

#### Scenario: Disallowed username characters
- **WHEN** a client `POST /auth/register` with `{"username": "ali ce", ...}` (contains space)
- **THEN** the response is `400 {"error": "invalid_body"}`

### Requirement: Login authenticates by verifying password against stored hash
The system SHALL accept `POST /auth/login` with `{username, password}` and return a session cookie iff the password verifies against the stored argon2id hash. Failed logins SHALL return a generic `401 invalid_credentials` regardless of whether the username exists or the password is wrong (no enumeration). Login attempts SHALL be rate-limited per `(client_ip, username)` tuple to 10 per 15 minutes; the 11th attempt SHALL return `429 too_many_requests` without consulting the password hash.

#### Scenario: Correct credentials
- **WHEN** an account "alice" exists with password "secretpw1234" and a client `POST /auth/login` with those exact values
- **THEN** the response is `200 {"user": {"id": ..., "username": "alice"}}` and a `tf_sid=<value>` cookie is set with `HttpOnly`, `SameSite=Lax`, expiring in 30 days

#### Scenario: Wrong password returns generic error
- **WHEN** account "alice" exists and a client `POST /auth/login` with `{"username": "alice", "password": "wrong"}`
- **THEN** the response is `401 {"error": "invalid_credentials"}` and no cookie is set

#### Scenario: Unknown username returns same generic error
- **WHEN** no account named "ghost" exists and a client `POST /auth/login` with `{"username": "ghost", "password": "anything"}`
- **THEN** the response is `401 {"error": "invalid_credentials"}` (identical to wrong-password case)

#### Scenario: Login throttled after repeated failures
- **WHEN** the same `(ip, "alice")` tuple has failed 10 logins within the last 15 minutes and an 11th attempt arrives
- **THEN** the response is `429 {"error": "too_many_requests"}` and the password hash is NOT computed

### Requirement: The system SHALL NOT expose account identity in any node-related response
Any API that returns node information (`POST /nodes`, `GET /nodes/:id/view`, `GET /nodes/search`, `PATCH /nodes/:id`) MUST NOT include the keys `author_user_id`, `editor_user_id`, or `username` anywhere in its response body. The display field `author_name` (free-text typed at post time) is the only identity field exposed.

#### Scenario: Create response omits account id
- **WHEN** a logged-in user "alice" `POST /nodes` with `{"author_name": "anon", ...}`
- **THEN** the response body's `node` object SHALL NOT contain a key matching `author_user_id`, `editor_user_id`, or `username`, and `node.author_name` SHALL equal `"anon"` (not `"alice"`)

#### Scenario: View response omits account id
- **WHEN** any client `GET /nodes/:id/view`
- **THEN** the response (top-level, `self`, `parent`, `children`, `revisions`) SHALL NOT contain `author_user_id`, `editor_user_id`, or `username` anywhere

#### Scenario: Search response omits account id
- **WHEN** any client `GET /nodes/search?q=...`
- **THEN** each item in `results` SHALL NOT contain `author_user_id`, `editor_user_id`, or `username`

### Requirement: GET /auth/me returns the currently logged-in account
The system SHALL provide `GET /auth/me`. With a valid session cookie it SHALL return `{user: {id, username}}`. Without a valid session it SHALL return `200 {user: null}` (not 401), so the frontend can probe login state without an error.

#### Scenario: Logged-in user
- **WHEN** a client with a valid `tf_sid` cookie `GET /auth/me`
- **THEN** the response is `200 {"user": {"id": <id>, "username": <name>}}`

#### Scenario: Anonymous user
- **WHEN** a client with no cookie (or an invalid/expired cookie) `GET /auth/me`
- **THEN** the response is `200 {"user": null}`

### Requirement: The "system" user account is reserved and never able to log in
The system SHALL ensure a `system` user (id=1) exists after schema bootstrap, owning legacy nodes that pre-date the auth system. Its `password_hash` SHALL be a sentinel value that no argon2id verification will ever accept.

#### Scenario: System user pre-seeded by schema
- **WHEN** `sql/schema.sql` is run against an empty database
- **THEN** a row exists in `users` with `id=1, username='system', password_hash='!!disabled'`

#### Scenario: Cannot log in as system
- **WHEN** a client `POST /auth/login` with `{"username": "system", "password": "anything"}`
- **THEN** the response is `401 {"error": "invalid_credentials"}` (verify against `!!disabled` always fails)
