## ADDED Requirements

### Requirement: Upload uses multipart/form-data transport
The system SHALL accept image uploads at `POST /upload` only via `Content-Type: multipart/form-data` containing exactly one file part. JSON-encoded base64 uploads SHALL be rejected.

#### Scenario: Multipart upload succeeds
- **WHEN** an authenticated client sends `POST /upload` with a single `multipart/form-data` file part containing valid PNG bytes named `pic.png`
- **THEN** the response status is `200` and the body matches `{ "url": "/uploads/<timestamp>-<sanitized-name>.png" }`
- **AND** the file is readable at the returned URL

#### Scenario: Legacy JSON body is rejected
- **WHEN** an authenticated client sends `POST /upload` with `Content-Type: application/json` and body `{ "filename": "pic.png", "data": "<base64>" }`
- **THEN** the response status is `415` or `400` (not `200`)

### Requirement: Upload size is hard-capped
The system SHALL reject uploads whose body exceeds 8 MiB (`8 * 1024 * 1024` bytes), without buffering the entire file in memory before rejection.

#### Scenario: Oversized file is rejected
- **WHEN** an authenticated client uploads a file of 9 MiB
- **THEN** the response status is `413` and the body contains `{ "error": "file_too_large" }` (or equivalent multipart limit error)

### Requirement: Upload validates file type by magic bytes
The system SHALL inspect the actual file bytes to determine MIME type and SHALL reject uploads whose detected type is not in the allowed image set: `image/png`, `image/jpeg`, `image/gif`, `image/webp`, `image/heic`, `image/heif`. Extension-only validation is insufficient.

#### Scenario: Executable disguised with image extension is rejected
- **WHEN** an authenticated client uploads a file named `photo.png` whose actual bytes are a Windows PE executable
- **THEN** the response status is `415` and the body equals `{ "error": "unsupported_file_type" }`
- **AND** no file is persisted under `uploads/`

#### Scenario: Mismatched extension is auto-corrected to detected type
- **WHEN** an authenticated client uploads valid GIF bytes but names the file `pic.png`
- **THEN** the response status is `200` and the persisted filename uses the `.gif` extension (derived from magic-byte detection, not from the client-supplied name)

#### Scenario: Allowed image type is accepted
- **WHEN** an authenticated client uploads valid JPEG bytes named `photo.jpg`
- **THEN** the response status is `200` and a file with `.jpg` extension is created in `uploads/`

### Requirement: Stored filename is safe and unique
The system SHALL persist uploaded files with a name of the form `<unix-millis>-<sanitized-original>` where `<sanitized-original>` replaces any character outside `[A-Za-z0-9._-]` with `_`. The file extension SHALL be derived from the detected MIME type, not from the client-supplied filename.

#### Scenario: Filename with path traversal is sanitized
- **WHEN** an authenticated client uploads a valid PNG with filename `../../etc/passwd.png`
- **THEN** the persisted filename contains no `/` or `\`, no `..` path segments, and the file is stored under the configured `uploads/` directory

### Requirement: Served upload responses are hardened
The system SHALL serve files under `/uploads/*` with the response headers `X-Content-Type-Options: nosniff`, `Content-Disposition: inline`, and `Content-Security-Policy: default-src 'none'; img-src 'self'; style-src 'unsafe-inline'`.

#### Scenario: Static upload response includes security headers
- **WHEN** a client requests an existing file at `/uploads/<filename>`
- **THEN** the response includes `X-Content-Type-Options: nosniff`
- **AND** the response includes `Content-Disposition: inline`
- **AND** the response includes `Content-Security-Policy: default-src 'none'; img-src 'self'; style-src 'unsafe-inline'`
