## ADDED Requirements

### Requirement: API key configuration is required at runtime
The system SHALL refuse to serve any protected route when the `API_KEY` environment variable is unset or empty, returning HTTP 503 with `{ "error": "server_misconfigured" }` and logging an error-level message identifying the missing variable.

#### Scenario: Missing API_KEY blocks protected request
- **WHEN** a client sends `POST /nodes` while `process.env.API_KEY` is unset
- **THEN** the response status is `503` and the body equals `{ "error": "server_misconfigured" }`
- **AND** the server log contains an error message naming `API_KEY` as the missing config

#### Scenario: Empty API_KEY treated as unset
- **WHEN** `process.env.API_KEY` is the empty string and a client sends `POST /upload`
- **THEN** the response status is `503` and the body equals `{ "error": "server_misconfigured" }`

### Requirement: API key is verified in constant time
The system SHALL compare the provided `x-api-key` header value against the configured `API_KEY` using a timing-safe equality function (`crypto.timingSafeEqual`), and SHALL NOT short-circuit on the first differing byte.

#### Scenario: Wrong key of equal length is rejected
- **WHEN** the configured key is `correct-secret-1234` and the client sends header `x-api-key: wrong-secret-12345`
- **THEN** the response status is `401` and the body equals `{ "error": "invalid_api_key" }`

#### Scenario: Wrong key of different length is rejected without crashing
- **WHEN** the configured key is `correct-secret-1234` and the client sends header `x-api-key: short`
- **THEN** the response status is `401` and the body equals `{ "error": "invalid_api_key" }`

### Requirement: Missing or correct API key behavior
The system SHALL reject protected requests with no `x-api-key` header (`401`), and SHALL allow requests whose header value exactly matches the configured key.

#### Scenario: Missing header is rejected
- **WHEN** a client sends `POST /nodes` with no `x-api-key` header
- **THEN** the response status is `401` and the body equals `{ "error": "invalid_api_key" }`

#### Scenario: Correct key is accepted
- **WHEN** a client sends `POST /nodes` with header `x-api-key: <configured value>` and an otherwise valid body
- **THEN** the request reaches the route handler (response is not `401` and not `503`)

### Requirement: Auth applies to documented protected routes
The system SHALL apply API key authentication to `POST /nodes`, `POST /upload`, and `GET /preview`. The `GET /health` and `GET /nodes/:id/view` routes SHALL remain public.

#### Scenario: Public health route does not require auth
- **WHEN** a client sends `GET /health` with no `x-api-key` header
- **THEN** the response status is `200` and the body equals `{ "ok": true }`

#### Scenario: Public view route does not require auth
- **WHEN** a client sends `GET /nodes/1/view` with no `x-api-key` header
- **THEN** the response status is not `401` (will be `200` if node 1 exists, `404` otherwise)
