## ADDED Requirements

### Requirement: Single-root invariant for the forum tree
The system SHALL ensure that the entire forum is one tree rooted at node `id = 1`. The first `POST /nodes` with no `parent_id` creates this root; subsequent root-creation attempts SHALL be rejected.

#### Scenario: First root creation succeeds
- **WHEN** the `nodes` table is empty and an authenticated client sends `POST /nodes` with `{ author_name, content }` (no `parent_id`)
- **THEN** the response status is `201` and the returned node has `id = 1`, `parent_id = null`, `depth = 0`, `root_id = 1`

#### Scenario: Second root creation is rejected
- **WHEN** node `1` already exists and an authenticated client sends `POST /nodes` with `{ author_name, content }` (no `parent_id`)
- **THEN** the response status is `400` and the body equals `{ "error": "parent_required_after_root" }`

#### Scenario: Concurrent root creators do not both succeed
- **WHEN** two authenticated clients send `POST /nodes` with no `parent_id` simultaneously against an empty `nodes` table
- **THEN** exactly one response is `201` with the created root, and the other is `409` with `{ "error": "root_already_exists" }` or `400` with `{ "error": "parent_required_after_root" }`
- **AND** the database contains exactly one row in `nodes`

### Requirement: Child-node creation honors parent and depth bound
The system SHALL allow creating a child node only when `parent_id` references an existing node belonging to root `1`, and the resulting `depth` would be at most `32`.

#### Scenario: Valid child creation
- **WHEN** an authenticated client sends `POST /nodes` with `{ parent_id: 1, author_name, content }` and node 1 exists with `depth = 0`
- **THEN** the response status is `201` and the returned node has `parent_id = 1`, `depth = 1`, `root_id = 1`

#### Scenario: Unknown parent rejected
- **WHEN** an authenticated client sends `POST /nodes` with `{ parent_id: 999999, ... }` and no such node exists
- **THEN** the response status is `404` and the body equals `{ "error": "parent_not_found" }`

#### Scenario: Depth limit enforced
- **WHEN** an authenticated client sends `POST /nodes` with a `parent_id` whose `depth` is `32`
- **THEN** the response status is `400` and the body equals `{ "error": "max_depth_exceeded" }`

### Requirement: child_count is consistent under concurrent writes
The system SHALL serialize concurrent inserts that share the same `parent_id` such that the parent's `child_count` always equals the actual number of child rows. Implementations SHALL acquire a row-level lock on the parent (`SELECT ... FOR UPDATE`) within the same transaction that performs the insert and increment.

#### Scenario: Concurrent siblings produce correct count
- **WHEN** ten authenticated clients concurrently send `POST /nodes` with the same `parent_id`
- **THEN** all ten responses are `201`
- **AND** after they all complete, `SELECT child_count FROM nodes WHERE id = <parent_id>` equals `10`
- **AND** `SELECT COUNT(*) FROM nodes WHERE parent_id = <parent_id>` equals `10`

### Requirement: View pagination uses cursor-pair tuples
The system SHALL accept `cursor_created_at` and `cursor_id` as a pair on `GET /nodes/:id/view`; supplying only one without the other SHALL be rejected with `400 invalid_query`.

#### Scenario: Cursor pair both present is accepted
- **WHEN** an authenticated client sends `GET /nodes/1/view?cursor_created_at=2025-01-01T00:00:00Z&cursor_id=5`
- **THEN** the response status is `200`

#### Scenario: Cursor without pair is rejected
- **WHEN** a client sends `GET /nodes/1/view?cursor_id=5` (no `cursor_created_at`)
- **THEN** the response status is `400` and the body matches `{ "error": "invalid_query", "detail": <Zod issues mentioning the cursor pair> }`

### Requirement: Content excerpts are grapheme-safe
The system SHALL truncate `content_excerpt` fields by Unicode grapheme cluster (using `Intl.Segmenter`), not by UTF-16 code unit, so that emoji, surrogate pairs, and combining marks are not split.

#### Scenario: Emoji at the cap is preserved or omitted whole
- **WHEN** a node's `content` is the 4-byte emoji "😀" repeated 250 times and the client requests `GET /nodes/<id>/view`
- **THEN** the returned `content_excerpt` is exactly 200 graphemes long
- **AND** the byte representation contains no half emoji (no lone surrogate)
