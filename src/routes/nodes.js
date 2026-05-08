import { z } from "zod";
import { pool } from "../db.js";
import { requireSession } from "../middleware/session.js";

// `author_name` is the public display name on a post — totally separate from
// the account `username` (which we never expose). User picks it per post.
const createNodeSchema = z.object({
  parent_id: z.number().int().positive().nullable().optional(),
  author_name: z.string().min(1).max(64),
  title: z.string().min(1).max(200),
  content: z.string().min(1).max(50000)
});

// PATCH body: at least one of {title, content} must be present. Everything
// else (author_name, parent_id, etc.) is silently ignored — even by zod —
// because the schema strips unknowns by default.
const patchNodeSchema = z
  .object({
    title: z.string().min(1).max(200).optional(),
    content: z.string().min(1).max(50000).optional()
  })
  .refine((d) => d.title !== undefined || d.content !== undefined, {
    message: "patch body must include at least one of title/content"
  });

const viewQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(20),
    cursor_created_at: z.string().datetime().optional(),
    cursor_id: z.coerce.number().int().positive().optional()
  })
  .refine(
    (d) => (d.cursor_created_at == null) === (d.cursor_id == null),
    {
      message:
        "cursor_created_at and cursor_id must both be present or both absent",
      path: ["cursor_id"]
    }
  );

const SEARCH_FIELDS = ["all", "title", "content", "author"];

const searchQuerySchema = z.object({
  q: z.string().min(1).max(100),
  field: z.enum(SEARCH_FIELDS).default("all"),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  offset: z.coerce.number().int().min(0).max(1000).default(0)
});

function escapeLikePattern(s) {
  return s.replace(/[\\%_]/g, (c) => "\\" + c);
}

// Defensive enumeration: every field is listed by name so it's impossible
// for `author_user_id` (or any future internal column) to leak into the
// API response just because we did `...row`.
function mapNode(row) {
  return {
    id: Number(row.id),
    root_id: Number(row.root_id),
    parent_id: row.parent_id === null ? null : Number(row.parent_id),
    depth: Number(row.depth),
    author_name: row.author_name,
    title: row.title,
    content: row.content,
    child_count: Number(row.child_count),
    created_at: row.created_at,
    edited_at: row.edited_at ?? null
  };
}

const EXCERPT_SEGMENTER = new Intl.Segmenter("und", { granularity: "grapheme" });

export function excerpt(s, max = 200) {
  if (typeof s !== "string" || s.length === 0) return s ?? "";
  let out = "";
  let count = 0;
  for (const { segment } of EXCERPT_SEGMENTER.segment(s)) {
    if (count >= max) break;
    out += segment;
    count++;
  }
  return out;
}

export async function nodesRoutes(fastify) {
  // -------------------------------------------------------------------
  // POST /nodes — create a node (root or child). Requires login.
  // -------------------------------------------------------------------
  fastify.post(
    "/nodes",
    {
      preHandler: requireSession,
      config: {
        rateLimit: {
          max: 10,
          timeWindow: "1 minute"
        }
      }
    },
    async (request, reply) => {
      request.log.debug({ body: request.body }, "nodes:create start");
      const parsed = createNodeSchema.safeParse(request.body);
      if (!parsed.success) {
        request.log.debug({ issues: parsed.error.flatten() }, "nodes:create invalid body");
        return reply.code(400).send({
          error: "invalid_body",
          detail: parsed.error.flatten()
        });
      }

      const { parent_id = null, author_name, title, content } = parsed.data;
      const authorUserId = request.user.id;
      const client = await pool.connect();

      try {
        await client.query("BEGIN");

        if (parent_id === null) {
          // Root creation: idempotent insert. ON CONFLICT DO NOTHING means a
          // racing concurrent root-creator gets an empty RETURNING set and
          // we respond with 409 instead of fighting over PK conflicts.
          const insertRes = await client.query(
            `INSERT INTO nodes (id, root_id, parent_id, depth, author_name, title, content, author_user_id)
             VALUES (1, 1, NULL, 0, $1, $2, $3, $4)
             ON CONFLICT (id) DO NOTHING
             RETURNING id, root_id, parent_id, depth, author_name, title, content, child_count, created_at, edited_at`,
            [author_name, title, content, authorUserId]
          );

          if (insertRes.rowCount === 0) {
            await client.query("ROLLBACK");
            const existsRes = await pool.query(
              "SELECT 1 FROM nodes WHERE id = 1 LIMIT 1"
            );
            if (existsRes.rowCount > 0) {
              return reply.code(400).send({ error: "parent_required_after_root" });
            }
            return reply.code(409).send({ error: "root_already_exists" });
          }

          await client.query(
            "SELECT setval(pg_get_serial_sequence('nodes', 'id'), $1, true)",
            [insertRes.rows[0].id]
          );

          await client.query("COMMIT");
          return reply.code(201).send({ node: mapNode(insertRes.rows[0]) });
        }

        // Child creation: lock the parent row to serialize child_count writes.
        const parentRes = await client.query(
          "SELECT id, root_id, depth FROM nodes WHERE id = $1 FOR UPDATE",
          [parent_id]
        );

        if (parentRes.rowCount === 0) {
          await client.query("ROLLBACK");
          return reply.code(404).send({ error: "parent_not_found" });
        }

        const parent = parentRes.rows[0];

        if (Number(parent.root_id) !== 1) {
          await client.query("ROLLBACK");
          return reply.code(400).send({ error: "invalid_parent_tree" });
        }

        const depth = Number(parent.depth) + 1;
        if (depth > 32) {
          await client.query("ROLLBACK");
          return reply.code(400).send({ error: "max_depth_exceeded" });
        }

        const insertRes = await client.query(
          `INSERT INTO nodes (root_id, parent_id, depth, author_name, title, content, author_user_id)
           VALUES (1, $1, $2, $3, $4, $5, $6)
           RETURNING id, root_id, parent_id, depth, author_name, title, content, child_count, created_at, edited_at`,
          [parent_id, depth, author_name, title, content, authorUserId]
        );

        await client.query(
          "UPDATE nodes SET child_count = child_count + 1 WHERE id = $1",
          [parent_id]
        );

        await client.query("COMMIT");
        return reply.code(201).send({ node: mapNode(insertRes.rows[0]) });
      } catch (err) {
        try {
          await client.query("ROLLBACK");
        } catch { }

        if (err && err.code === "P0001") {
          const msg = String(err.message || "");
          if (msg.includes("only one root node is allowed")) {
            return reply.code(400).send({ error: "parent_required_after_root" });
          }
        }

        request.log.error({ err }, "nodes:create error");
        return reply.code(500).send({ error: "internal_error" });
      } finally {
        client.release();
      }
    }
  );

  // -------------------------------------------------------------------
  // PATCH /nodes/:id — owner-only edit. Records a revision row per save.
  // Allowed fields: title, content (any others silently dropped by zod).
  // -------------------------------------------------------------------
  fastify.patch(
    "/nodes/:id",
    {
      preHandler: requireSession,
      config: {
        rateLimit: {
          max: 30,
          timeWindow: "1 minute"
        }
      }
    },
    async (request, reply) => {
      const nodeId = Number(request.params.id);
      if (!Number.isInteger(nodeId) || nodeId <= 0) {
        return reply.code(400).send({ error: "invalid_node_id" });
      }

      const parsed = patchNodeSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: "invalid_body",
          detail: parsed.error.flatten()
        });
      }
      const { title, content } = parsed.data;

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const cur = await client.query(
          `SELECT id, author_user_id, title, content
             FROM nodes
            WHERE id = $1
            FOR UPDATE`,
          [nodeId]
        );
        if (cur.rowCount === 0) {
          await client.query("ROLLBACK");
          return reply.code(404).send({ error: "node_not_found" });
        }

        const row = cur.rows[0];
        if (Number(row.author_user_id) !== request.user.id) {
          await client.query("ROLLBACK");
          return reply.code(403).send({ error: "forbidden" });
        }

        const newTitle = title !== undefined ? title : row.title;
        const newContent = content !== undefined ? content : row.content;

        // No-op short-circuit: if neither value actually changed, don't
        // record a revision (avoids meaningless audit rows from re-saves).
        if (newTitle === row.title && newContent === row.content) {
          await client.query("ROLLBACK");
          const sameRes = await pool.query(
            `SELECT id, root_id, parent_id, depth, author_name, title, content,
                    child_count, created_at, edited_at
               FROM nodes WHERE id = $1`,
            [nodeId]
          );
          return reply.send({ node: mapNode(sameRes.rows[0]), changed: false });
        }

        const upd = await client.query(
          `UPDATE nodes
              SET title = $2, content = $3, edited_at = now()
            WHERE id = $1
            RETURNING id, root_id, parent_id, depth, author_name, title, content,
                      child_count, created_at, edited_at`,
          [nodeId, newTitle, newContent]
        );

        await client.query(
          `INSERT INTO node_revisions (node_id, editor_user_id)
           VALUES ($1, $2)`,
          [nodeId, request.user.id]
        );

        await client.query("COMMIT");
        return reply.send({ node: mapNode(upd.rows[0]), changed: true });
      } catch (err) {
        try { await client.query("ROLLBACK"); } catch { }
        request.log.error({ err }, "nodes:patch error");
        return reply.code(500).send({ error: "internal_error" });
      } finally {
        client.release();
      }
    }
  );

  // -------------------------------------------------------------------
  // GET /nodes/:id/view
  // Public. Adds `self.can_edit`, `self.edited_at`, and `revisions[]`.
  // -------------------------------------------------------------------
  fastify.get("/nodes/:id/view", async (request, reply) => {
    const nodeId = Number(request.params.id);
    if (!Number.isInteger(nodeId) || nodeId <= 0) {
      return reply.code(400).send({ error: "invalid_node_id" });
    }

    const parsedQuery = viewQuerySchema.safeParse(request.query ?? {});
    if (!parsedQuery.success) {
      return reply.code(400).send({
        error: "invalid_query",
        detail: parsedQuery.error.flatten()
      });
    }

    const { limit, cursor_created_at, cursor_id } = parsedQuery.data;

    const selfRes = await pool.query(
      `SELECT
         n.id,
         n.root_id,
         n.parent_id,
         n.depth,
         n.author_name,
         n.title,
         n.content,
         n.child_count,
         n.created_at,
         n.edited_at,
         n.author_user_id,
         p.id AS p_id,
         p.author_name AS p_author_name,
         p.title AS p_title,
         p.content AS p_content,
         p.created_at AS p_created_at
       FROM nodes n
       LEFT JOIN nodes p ON p.id = n.parent_id
       WHERE n.id = $1`,
      [nodeId]
    );

    if (selfRes.rowCount === 0) {
      return reply.code(404).send({ error: "node_not_found" });
    }

    const row = selfRes.rows[0];

    // Pull the most recent 50 revision timestamps (descending). We
    // intentionally do NOT expose `editor_user_id` to the client.
    const revRes = await pool.query(
      `SELECT edited_at
         FROM node_revisions
        WHERE node_id = $1
        ORDER BY edited_at DESC
        LIMIT 50`,
      [nodeId]
    );

    let childrenSql = `
      SELECT id, parent_id, author_name, title, content, child_count, created_at, edited_at
      FROM nodes
      WHERE parent_id = $1
    `;
    const params = [nodeId];

    if (cursor_created_at && cursor_id) {
      params.push(cursor_created_at, cursor_id);
      childrenSql += ` AND (created_at, id) > ($2::timestamptz, $3::bigint)`;
    }

    childrenSql += ` ORDER BY created_at ASC, id ASC LIMIT ${limit + 1}`;

    const childRes = await pool.query(childrenSql, params);
    const hasMore = childRes.rows.length > limit;
    const items = hasMore ? childRes.rows.slice(0, limit) : childRes.rows;

    const nextCursor = hasMore
      ? {
        cursor_created_at: items[items.length - 1].created_at,
        cursor_id: Number(items[items.length - 1].id)
      }
      : null;

    const canEdit =
      request.user != null &&
      Number(row.author_user_id) === Number(request.user.id);

    return reply.send({
      parent: row.p_id
        ? {
          id: Number(row.p_id),
          author_name: row.p_author_name,
          title: row.p_title,
          content_excerpt: excerpt(row.p_content, 200),
          created_at: row.p_created_at
        }
        : null,
      self: {
        id: Number(row.id),
        root_id: Number(row.root_id),
        parent_id: row.parent_id === null ? null : Number(row.parent_id),
        depth: Number(row.depth),
        author_name: row.author_name,
        title: row.title,
        content: row.content,
        child_count: Number(row.child_count),
        created_at: row.created_at,
        edited_at: row.edited_at ?? null,
        can_edit: canEdit
      },
      revisions: revRes.rows.map((r) => ({ edited_at: r.edited_at })),
      children: items.map((c) => ({
        id: Number(c.id),
        parent_id: Number(c.parent_id),
        author_name: c.author_name,
        title: c.title,
        content_excerpt: excerpt(c.content, 200),
        child_count: Number(c.child_count),
        created_at: c.created_at,
        edited_at: c.edited_at ?? null
      })),
      page: {
        limit,
        has_more: hasMore,
        next_cursor: nextCursor
      }
    });
  });

  // -------------------------------------------------------------------
  // GET /nodes/search — public; no `author_user_id` ever returned.
  // -------------------------------------------------------------------
  fastify.get(
    "/nodes/search",
    {
      config: {
        rateLimit: {
          max: 30,
          timeWindow: "1 minute"
        }
      }
    },
    async (request, reply) => {
      const parsed = searchQuerySchema.safeParse(request.query ?? {});
      if (!parsed.success) {
        return reply.code(400).send({
          error: "invalid_query",
          detail: parsed.error.flatten()
        });
      }

      const { q, field, limit, offset } = parsed.data;
      const pattern = "%" + escapeLikePattern(q) + "%";

      let whereSql;
      let rankSql;
      switch (field) {
        case "title":
          whereSql = "title ILIKE $1 ESCAPE '\\'";
          rankSql = "similarity(title, $2)";
          break;
        case "content":
          whereSql = "content ILIKE $1 ESCAPE '\\'";
          rankSql = "similarity(content, $2)";
          break;
        case "author":
          whereSql = "author_name ILIKE $1 ESCAPE '\\'";
          rankSql = "similarity(author_name, $2)";
          break;
        case "all":
        default:
          whereSql =
            "(title ILIKE $1 ESCAPE '\\' OR content ILIKE $1 ESCAPE '\\' OR author_name ILIKE $1 ESCAPE '\\')";
          rankSql =
            "GREATEST(similarity(title, $2) * 2.0, similarity(content, $2), similarity(author_name, $2) * 0.5)";
          break;
      }

      const sql = `
        SELECT
          id, root_id, parent_id, depth, author_name, title, content,
          child_count, created_at, edited_at,
          ${rankSql} AS rank
        FROM nodes
        WHERE ${whereSql}
        ORDER BY rank DESC, created_at DESC, id DESC
        LIMIT $3 OFFSET $4
      `;

      const rows = await pool.query(sql, [pattern, q, limit + 1, offset]);

      const hasMore = rows.rowCount > limit;
      const items = hasMore ? rows.rows.slice(0, limit) : rows.rows;

      return reply.send({
        query: { q, field, limit, offset },
        results: items.map((r) => ({
          id: Number(r.id),
          parent_id: r.parent_id === null ? null : Number(r.parent_id),
          depth: Number(r.depth),
          author_name: r.author_name,
          title: r.title,
          content_excerpt: excerpt(r.content, 200),
          child_count: Number(r.child_count),
          created_at: r.created_at,
          edited_at: r.edited_at ?? null,
          rank: Number(r.rank)
        })),
        page: {
          limit,
          offset,
          has_more: hasMore,
          next_offset: hasMore ? offset + limit : null
        }
      });
    }
  );
}
