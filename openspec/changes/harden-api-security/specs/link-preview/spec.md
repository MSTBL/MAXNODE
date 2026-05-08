## ADDED Requirements

### Requirement: Preview accepts only HTTP/HTTPS public URLs without credentials
The system SHALL reject preview requests at `GET /preview` whose `url` parameter is missing, malformed, uses any protocol other than `http:` or `https:`, or contains userinfo (`user:pass@host`).

#### Scenario: Missing url parameter
- **WHEN** an authenticated client sends `GET /preview` with no `url` query parameter
- **THEN** the response status is `400` and the body equals `{ "error": "missing_url" }`

#### Scenario: Non-HTTP scheme rejected
- **WHEN** an authenticated client sends `GET /preview?url=file:///etc/passwd`
- **THEN** the response status is `400` and the body equals `{ "error": "invalid_protocol" }`

#### Scenario: Credentials in URL rejected
- **WHEN** an authenticated client sends `GET /preview?url=https://user:pass@example.com/`
- **THEN** the response status is `400` and the body equals `{ "error": "credentials_not_allowed" }`

### Requirement: Preview blocks requests targeting reserved IP ranges
The system SHALL resolve the target hostname before fetching, and SHALL reject the request if any resolved address falls in a reserved/internal range. Reserved ranges include, but are not limited to: IPv4 `0.0.0.0/8`, `10/8`, `100.64/10`, `127/8`, `169.254/16`, `172.16/12`, `192.168/16`, `224/4`, `240/4`; IPv6 `::`, `::1`, `fc00::/7`, `fe80::/10`, `::ffff:0:0/96`, `64:ff9b::/96`.

#### Scenario: Localhost hostname is rejected
- **WHEN** an authenticated client sends `GET /preview?url=http://localhost/`
- **THEN** the response status is `400` and the body equals `{ "error": "private_address_blocked" }`

#### Scenario: Private RFC1918 hostname is rejected
- **WHEN** an authenticated client sends `GET /preview?url=http://192.168.1.1/`
- **THEN** the response status is `400` and the body equals `{ "error": "private_address_blocked" }`

#### Scenario: Loopback IPv6 is rejected
- **WHEN** an authenticated client sends `GET /preview?url=http://[::1]/`
- **THEN** the response status is `400` and the body equals `{ "error": "private_address_blocked" }`

### Requirement: Preview pins resolved IP at connect time
The system SHALL connect to the exact IP address it validated, not re-resolving the hostname inside the HTTP client. This prevents DNS-rebinding attacks where the second DNS resolution returns an internal address.

#### Scenario: Hostname that resolves to public IP at validation but private IP at connect is still blocked
- **WHEN** the preview validates `attacker.example` to a public IP, then `attacker.example` would resolve to `127.0.0.1` at connect time
- **THEN** the underlying HTTP client connects to the validated public IP (not `127.0.0.1`), so the attack does not succeed
- **AND** if reconnection or redirect would target a reserved IP, the request fails with `{ "error": "private_address_blocked" }`

### Requirement: Preview enforces response type, size, and timeout limits
The system SHALL enforce a 5-second total timeout, accept only responses whose `Content-Type` begins with `text/html`, and abort the response stream once 1 MiB has been read. On any limit breach, the response body is `{ "error": "fetch_failed" }` with status `500` (or `400` for type mismatch).

#### Scenario: Timeout returns fetch_failed
- **WHEN** the upstream server takes longer than 5 seconds to respond
- **THEN** the response status is `500` and the body equals `{ "error": "fetch_failed" }`

#### Scenario: Non-HTML content type is rejected
- **WHEN** the upstream returns `Content-Type: application/octet-stream`
- **THEN** the response status is `400` and the body equals `{ "error": "unsupported_content_type" }`

#### Scenario: Oversized HTML is truncated and request fails
- **WHEN** the upstream returns an HTML response larger than 1 MiB
- **THEN** the response status is `500` and the body equals `{ "error": "fetch_failed" }`
- **AND** no more than ~1 MiB has been read from the upstream

### Requirement: Preview returns OG-tag-derived metadata on success
The system SHALL parse the fetched HTML and return `{ url, title, description, image }` where each metadata field falls back through OpenGraph → Twitter → standard `<title>` / `<meta name="description">`, and is `null` if no source is available.

#### Scenario: Successful preview with OG tags
- **WHEN** the upstream returns HTML containing `<meta property="og:title" content="Hello">` and `<meta property="og:description" content="World">`
- **THEN** the response status is `200` and the body matches `{ "url": "<input>", "title": "Hello", "description": "World", "image": null }`
