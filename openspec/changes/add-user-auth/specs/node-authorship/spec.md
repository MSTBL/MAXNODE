## ADDED Requirements

### Requirement: Creating a node requires authentication and binds the node to the creator's account
The system SHALL require an authenticated session for `POST /nodes`. The new node SHALL be inserted with `author_user_id = request.user.id`. The body's `author_name` field remains free-text and SHALL be stored verbatim as `nodes.author_name` (the public display value), independent of the user's account username.

#### Scenario: Logged-in user creates node with arbitrary display name
- **WHEN** logged-in user "alice" `POST /nodes` with body `{"parent_id": 1, "author_name": "anonymous-coward", "title": "t", "content": "c"}`
- **THEN** the response is `201` with `node.author_name === "anonymous-coward"`, AND the database row has `author_user_id = alice.id`, AND the response body contains no `author_user_id`

#### Scenario: Anonymous client rejected
- **WHEN** a client without a valid session `POST /nodes`
- **THEN** the response is `401 {"error": "not_authenticated"}` and no row is inserted

### Requirement: Node detail responses signal edit permission via a server-derived boolean
The system SHALL include in `GET /nodes/:id/view` response a field `self.can_edit: boolean` set to `true` iff the current request's session belongs to the same user that owns the node (`session.user_id === node.author_user_id`). For anonymous clients `can_edit` SHALL always be `false`. The client SHALL NOT be given any other identity data to make this decision.

#### Scenario: Owner sees can_edit true
- **WHEN** logged-in user "alice" (who created node #5) `GET /nodes/5/view`
- **THEN** the response has `self.can_edit === true`

#### Scenario: Non-owner sees can_edit false
- **WHEN** logged-in user "bob" (who did NOT create node #5) `GET /nodes/5/view`
- **THEN** the response has `self.can_edit === false` and the response contains no `author_user_id`

#### Scenario: Anonymous client sees can_edit false
- **WHEN** a client without a session `GET /nodes/5/view`
- **THEN** the response has `self.can_edit === false`

### Requirement: PATCH /nodes/:id allows the original author to edit title and content only
The system SHALL accept `PATCH /nodes/:id` with body `{title?, content?}` (at least one field). The request SHALL succeed iff:
1. A valid session is present.
2. The node exists.
3. `session.user_id === node.author_user_id`.

The handler SHALL update only the supplied fields plus `edited_at = now()`, insert a row into `node_revisions(node_id, edited_at, editor_user_id)` in the same transaction, and return `200 {node}` with the updated row. The fields `parent_id`, `depth`, `root_id`, `author_name`, `author_user_id`, `child_count`, `created_at` SHALL NOT be modifiable through this endpoint.

#### Scenario: Owner edits successfully
- **WHEN** logged-in user "alice" (owner of node #5 with `title="old"`) sends `PATCH /nodes/5` with `{"title": "new title"}`
- **THEN** the response is `200`, `nodes.title` is now `"new title"`, `nodes.edited_at` is set, AND a `node_revisions` row exists with `node_id=5, editor_user_id=alice.id`

#### Scenario: Non-owner forbidden
- **WHEN** logged-in user "bob" (not the owner) sends `PATCH /nodes/5`
- **THEN** the response is `403 {"error": "not_owner"}` and the node is unchanged

#### Scenario: Anonymous client unauthorized
- **WHEN** a client without a session sends `PATCH /nodes/5`
- **THEN** the response is `401 {"error": "not_authenticated"}`

#### Scenario: Empty body rejected
- **WHEN** owner sends `PATCH /nodes/5` with `{}`
- **THEN** the response is `400 {"error": "invalid_body"}` (must change at least one field)

#### Scenario: Attempt to change non-editable field is silently ignored
- **WHEN** owner sends `PATCH /nodes/5` with `{"author_name": "newname", "title": "real change"}`
- **THEN** the response is `200`, `title` is updated, `author_name` is unchanged (the disallowed field is dropped, not erroring)

#### Scenario: Database trigger blocks unauthorized column changes as defense-in-depth
- **WHEN** any code attempts `UPDATE nodes SET parent_id = 99 WHERE id = 5` (bypassing the route)
- **THEN** the `guard_nodes_update` trigger raises an exception and the UPDATE fails

### Requirement: Each edit creates a node_revisions row recording when and by whom
The system SHALL maintain a `node_revisions` table with columns `(id, node_id, edited_at, editor_user_id)`. Every successful `PATCH /nodes/:id` SHALL atomically insert exactly one row into `node_revisions`. The first edit's `edited_at` SHALL match `nodes.edited_at` after the update. Original creation SHALL NOT produce a `node_revisions` row.

#### Scenario: First edit
- **WHEN** owner edits node #5 for the first time
- **THEN** `node_revisions` contains exactly 1 row for `node_id=5`, `nodes.edited_at` equals that row's `edited_at`

#### Scenario: Multiple edits accumulate
- **WHEN** owner edits node #5 three times in succession
- **THEN** `node_revisions` contains 3 rows for `node_id=5` with strictly increasing `edited_at`, and `nodes.edited_at` equals the most recent

#### Scenario: Failed edit does not create a revision row
- **WHEN** non-owner attempts `PATCH /nodes/5` and gets 403
- **THEN** `node_revisions` row count for node #5 is unchanged

### Requirement: GET /nodes/:id/view exposes edit history as timestamps only, never editor identity
The system SHALL include in the view response a `revisions` array `[{edited_at: timestamptz}, ...]` ordered newest-first, capped at the 50 most recent entries, AND `self.edited_at` set to the most recent edit timestamp or `null` if never edited. The `editor_user_id` MUST NOT appear anywhere in the response.

#### Scenario: Never edited
- **WHEN** node #5 has never been edited
- **THEN** `GET /nodes/5/view` returns `self.edited_at === null` and `revisions === []`

#### Scenario: Edited three times
- **WHEN** node #5 has been edited 3 times
- **THEN** `GET /nodes/5/view` returns `revisions` with length 3, ordered newest-first, each item ONLY containing `edited_at` (no `editor_user_id`, no `id`)

#### Scenario: Cap at 50
- **WHEN** node #5 has been edited 100 times
- **THEN** `revisions` length is exactly 50, containing the 50 most recent edits

### Requirement: Legacy nodes get the system user as their author
The system SHALL, during `sql/schema.sql` migration, ensure every existing `nodes` row has `author_user_id` set. Rows lacking a value SHALL be set to the system user (id=1). After migration, `nodes.author_user_id` is `NOT NULL`.

#### Scenario: Existing root node migrated
- **WHEN** a database with a pre-existing root node #1 (no `author_user_id` column) runs the new `schema.sql`
- **THEN** node #1 has `author_user_id = 1` (the system user) and the column is `NOT NULL`

#### Scenario: Fresh install needs no migration
- **WHEN** `schema.sql` runs against an empty database
- **THEN** the system user is created and the `nodes.author_user_id` column is created `NOT NULL` from the start
