-- Required for fuzzy/substring search via GIN trigram indexes (used by /search).
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Required for case-insensitive unique usernames.
CREATE EXTENSION IF NOT EXISTS citext;

-- =========================================================================
-- users: account identity. Free-text `username` is the login name (private).
-- The publicly-displayed `author_name` on each node is unrelated to this.
-- =========================================================================
CREATE TABLE IF NOT EXISTS users (
  id BIGSERIAL PRIMARY KEY,
  username CITEXT UNIQUE NOT NULL CHECK (char_length(username) BETWEEN 3 AND 32),
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Pre-seed the system user (id=1). Its password_hash is a sentinel that
-- argon2 verify() will always reject, so login as 'system' is impossible.
-- Used to own legacy nodes that pre-date the auth system.
INSERT INTO users (id, username, password_hash)
VALUES (1, 'system', '!!disabled')
ON CONFLICT (id) DO NOTHING;

-- Bump the sequence past 1 so the next real user gets id 2+.
SELECT setval(
  pg_get_serial_sequence('users', 'id'),
  GREATEST((SELECT MAX(id) FROM users), 1),
  true
);

-- =========================================================================
-- sessions: cookie-backed login state. One row per active login.
-- Cleanup of expired rows runs on server startup (see src/auth/sessions.js).
-- =========================================================================
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_agent TEXT,
  ip INET,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_user_id
ON sessions(user_id);

CREATE INDEX IF NOT EXISTS idx_sessions_expires_at
ON sessions(expires_at);

-- =========================================================================
-- nodes: posts in the forum tree. Most columns are immutable post-creation;
-- only title/content/edited_at may be UPDATEd (enforced by guard_nodes_update).
-- =========================================================================
CREATE TABLE IF NOT EXISTS nodes (
  id BIGSERIAL PRIMARY KEY,
  root_id BIGINT NOT NULL,
  parent_id BIGINT NULL REFERENCES nodes(id),
  depth INT NOT NULL CHECK (depth >= 0 AND depth <= 32),
  author_name VARCHAR(64) NOT NULL CHECK (char_length(author_name) >= 1),
  title VARCHAR(200) NOT NULL CHECK (char_length(title) >= 1 AND char_length(title) <= 200),
  content TEXT NOT NULL CHECK (char_length(content) >= 1 AND char_length(content) <= 50000),
  child_count INT NOT NULL DEFAULT 0 CHECK (child_count >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Internal-only: the account that created this node. NEVER serialized in API responses.
  author_user_id BIGINT REFERENCES users(id),
  -- Most-recent edit timestamp; NULL means never edited.
  edited_at TIMESTAMPTZ
);

-- Forward-compatibility migration: add title column if the table existed
-- before this column was introduced. Backfills existing rows with a sensible
-- default so the NOT NULL constraint can be enforced.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'nodes' AND column_name = 'title'
  ) THEN
    ALTER TABLE nodes ADD COLUMN title VARCHAR(200);
    ALTER TABLE nodes DISABLE TRIGGER USER;
    UPDATE nodes SET title = '#' || id::text || ' 节点' WHERE title IS NULL;
    ALTER TABLE nodes ENABLE TRIGGER USER;
    ALTER TABLE nodes ALTER COLUMN title SET NOT NULL;
    ALTER TABLE nodes ADD CONSTRAINT nodes_title_len_chk
      CHECK (char_length(title) >= 1 AND char_length(title) <= 200);
  END IF;
END$$;

-- Forward-compatibility migration: add author_user_id and edited_at if they
-- don't exist yet, then enforce NOT NULL on author_user_id by attaching
-- legacy rows to the system user.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'nodes' AND column_name = 'author_user_id'
  ) THEN
    ALTER TABLE nodes ADD COLUMN author_user_id BIGINT REFERENCES users(id);
    ALTER TABLE nodes DISABLE TRIGGER USER;
    UPDATE nodes SET author_user_id = 1 WHERE author_user_id IS NULL;
    ALTER TABLE nodes ENABLE TRIGGER USER;
    ALTER TABLE nodes ALTER COLUMN author_user_id SET NOT NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'nodes' AND column_name = 'edited_at'
  ) THEN
    ALTER TABLE nodes ADD COLUMN edited_at TIMESTAMPTZ;
  END IF;
END$$;

-- For fresh installs the column was added inline above as nullable; on
-- re-runs against a fresh DB we still need to assert NOT NULL once a row
-- exists. The block below handles the "fresh table, no rows yet" case
-- safely — it does nothing because the column already has the right shape.
DO $$
BEGIN
  -- Backfill any legacy rows lacking author_user_id.
  IF EXISTS (SELECT 1 FROM nodes WHERE author_user_id IS NULL) THEN
    ALTER TABLE nodes DISABLE TRIGGER USER;
    UPDATE nodes SET author_user_id = 1 WHERE author_user_id IS NULL;
    ALTER TABLE nodes ENABLE TRIGGER USER;
  END IF;
END$$;

-- Make author_user_id NOT NULL if the column allows nulls (idempotent on subsequent runs).
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'nodes' AND column_name = 'author_user_id'
      AND is_nullable = 'YES'
  ) THEN
    ALTER TABLE nodes ALTER COLUMN author_user_id SET NOT NULL;
  END IF;
END$$;

CREATE INDEX IF NOT EXISTS idx_nodes_parent_created_id
ON nodes(parent_id, created_at, id);

CREATE INDEX IF NOT EXISTS idx_nodes_root_created_id
ON nodes(root_id, created_at, id);

CREATE INDEX IF NOT EXISTS idx_nodes_root_depth
ON nodes(root_id, depth);

CREATE INDEX IF NOT EXISTS idx_nodes_author_user
ON nodes(author_user_id);

-- Trigram GIN indexes power /nodes/search (ILIKE %kw% + similarity ranking).
CREATE INDEX IF NOT EXISTS idx_nodes_title_trgm
ON nodes USING GIN (title gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_nodes_content_trgm
ON nodes USING GIN (content gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_nodes_author_trgm
ON nodes USING GIN (author_name gin_trgm_ops);

-- =========================================================================
-- node_revisions: edit audit trail. Stores timestamp + editor only (not the
-- old content). API exposes only timestamps; editor_user_id is internal.
-- =========================================================================
CREATE TABLE IF NOT EXISTS node_revisions (
  id BIGSERIAL PRIMARY KEY,
  node_id BIGINT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  edited_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  editor_user_id BIGINT NOT NULL REFERENCES users(id)
);

CREATE INDEX IF NOT EXISTS idx_node_revisions_node_edited
ON node_revisions(node_id, edited_at DESC);

-- =========================================================================
-- Triggers: enforce tree invariants and column-level immutability.
-- =========================================================================

CREATE OR REPLACE FUNCTION guard_nodes_insert()
RETURNS trigger AS $$
BEGIN
  -- This forum is a single tree rooted at node id=1.
  IF NEW.parent_id IS NULL THEN
    IF EXISTS (SELECT 1 FROM nodes) THEN
      RAISE EXCEPTION 'only one root node is allowed';
    END IF;
    IF NEW.id <> 1 THEN
      RAISE EXCEPTION 'root node id must be 1';
    END IF;
    IF NEW.root_id <> 1 OR NEW.depth <> 0 THEN
      RAISE EXCEPTION 'invalid root metadata';
    END IF;
  ELSE
    IF NEW.root_id <> 1 THEN
      RAISE EXCEPTION 'all nodes must belong to root 1';
    END IF;
    IF NEW.depth <= 0 THEN
      RAISE EXCEPTION 'non-root node depth must be greater than 0';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Defense-in-depth column-level UPDATE allowlist. The route layer already
-- enforces author-only edits; this trigger ensures any code path that
-- bypasses the route still cannot mutate forbidden columns.
--
-- Allowed: child_count bookkeeping, root_id one-time init, and
--          {title, content, edited_at} edits.
CREATE OR REPLACE FUNCTION guard_nodes_update()
RETURNS trigger AS $$
BEGIN
  -- Allow one-time root_id initialization for root nodes: 0 -> id.
  IF OLD.root_id = 0
     AND NEW.root_id = OLD.id
     AND NEW.parent_id IS NULL
     AND NEW.depth = OLD.depth
     AND NEW.author_name = OLD.author_name
     AND NEW.title = OLD.title
     AND NEW.content = OLD.content
     AND NEW.child_count = OLD.child_count
     AND NEW.created_at = OLD.created_at
     AND NEW.author_user_id = OLD.author_user_id THEN
    RETURN NEW;
  END IF;

  -- Allow internal counter maintenance on parent nodes.
  IF NEW.child_count <> OLD.child_count
     AND NEW.root_id = OLD.root_id
     AND NEW.parent_id IS NOT DISTINCT FROM OLD.parent_id
     AND NEW.depth = OLD.depth
     AND NEW.author_name = OLD.author_name
     AND NEW.title = OLD.title
     AND NEW.content = OLD.content
     AND NEW.created_at = OLD.created_at
     AND NEW.author_user_id = OLD.author_user_id THEN
    RETURN NEW;
  END IF;

  -- Allow author-edits: title/content/edited_at may change, nothing else.
  IF NEW.root_id = OLD.root_id
     AND NEW.parent_id IS NOT DISTINCT FROM OLD.parent_id
     AND NEW.depth = OLD.depth
     AND NEW.author_name = OLD.author_name
     AND NEW.child_count = OLD.child_count
     AND NEW.created_at = OLD.created_at
     AND NEW.author_user_id = OLD.author_user_id
     AND (NEW.title <> OLD.title OR NEW.content <> OLD.content OR NEW.edited_at IS DISTINCT FROM OLD.edited_at) THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'nodes update violates allowlist (only title/content/edited_at + bookkeeping permitted)';
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION forbid_nodes_delete()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'nodes are immutable: delete is forbidden';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_nodes_no_update ON nodes;
DROP TRIGGER IF EXISTS trg_nodes_no_delete ON nodes;
DROP TRIGGER IF EXISTS trg_nodes_guard_insert ON nodes;

CREATE TRIGGER trg_nodes_guard_insert
BEFORE INSERT ON nodes
FOR EACH ROW
EXECUTE FUNCTION guard_nodes_insert();

CREATE TRIGGER trg_nodes_no_update
BEFORE UPDATE ON nodes
FOR EACH ROW
EXECUTE FUNCTION guard_nodes_update();

CREATE TRIGGER trg_nodes_no_delete
BEFORE DELETE ON nodes
FOR EACH ROW
EXECUTE FUNCTION forbid_nodes_delete();
