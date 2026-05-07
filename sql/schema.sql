CREATE TABLE IF NOT EXISTS nodes (
  id BIGSERIAL PRIMARY KEY,
  root_id BIGINT NOT NULL,
  parent_id BIGINT NULL REFERENCES nodes(id),
  depth INT NOT NULL CHECK (depth >= 0 AND depth <= 32),
  author_name VARCHAR(64) NOT NULL CHECK (char_length(author_name) >= 1),
  content TEXT NOT NULL CHECK (char_length(content) >= 1 AND char_length(content) <= 50000),
  child_count INT NOT NULL DEFAULT 0 CHECK (child_count >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_nodes_parent_created_id
ON nodes(parent_id, created_at, id);

CREATE INDEX IF NOT EXISTS idx_nodes_root_created_id
ON nodes(root_id, created_at, id);

CREATE INDEX IF NOT EXISTS idx_nodes_root_depth
ON nodes(root_id, depth);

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

CREATE OR REPLACE FUNCTION guard_nodes_update()
RETURNS trigger AS $$
BEGIN
  -- Allow one-time root_id initialization for root nodes: 0 -> id.
  IF OLD.root_id = 0
     AND NEW.root_id = OLD.id
     AND NEW.parent_id IS NULL
     AND NEW.depth = OLD.depth
     AND NEW.author_name = OLD.author_name
     AND NEW.content = OLD.content
     AND NEW.child_count = OLD.child_count
     AND NEW.created_at = OLD.created_at THEN
    RETURN NEW;
  END IF;

  -- Allow internal counter maintenance on parent nodes.
  IF NEW.child_count <> OLD.child_count
     AND NEW.root_id = OLD.root_id
     AND NEW.parent_id IS NOT DISTINCT FROM OLD.parent_id
     AND NEW.depth = OLD.depth
     AND NEW.author_name = OLD.author_name
     AND NEW.content = OLD.content
     AND NEW.created_at = OLD.created_at THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'nodes are immutable: update is forbidden';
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
