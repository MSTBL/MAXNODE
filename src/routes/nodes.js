import { z } from "zod";
import { pool } from "../db.js";
import { requireApiKey } from "../auth.js";

const createNodeSchema = z.object({
  parent_id: z.number().int().positive().nullable().optional(),
  author_name: z.string().min(1).max(64),
  content: z.string().min(1).max(50000)
});

const viewQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor_created_at: z.string().datetime().optional(),
  cursor_id: z.coerce.number().int().positive().optional()
});

function mapNode(row) {
  return {
    id: Number(row.id),
    root_id: Number(row.root_id),
    parent_id: row.parent_id === null ? null : Number(row.parent_id),
    depth: Number(row.depth),
    author_name: row.author_name,
    content: row.content,
    child_count: Number(row.child_count),
    created_at: row.created_at
  };
}

export async function nodesRoutes(fastify) {
  fastify.post(
    "/nodes",
    {
      preHandler: requireApiKey,
      config: {
        rateLimit: {
          max: 10,
          timeWindow: "1 minute"
        }
      }
    },
    async (request, reply) => {
    const parsed = createNodeSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: "invalid_body",
        detail: parsed.error.flatten()
      });
    }

    const { parent_id = null, author_name, content } = parsed.data;
    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      let rootId = 1;
      let depth = 0;

      const countRes = await client.query("SELECT COUNT(*)::bigint AS c FROM nodes");
      const nodeCount = Number(countRes.rows[0].c);

      if (parent_id !== null) {
        const parentRes = await client.query(
          "SELECT id, root_id, depth FROM nodes WHERE id = $1",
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

        depth = Number(parent.depth) + 1;

        if (depth > 32) {
          await client.query("ROLLBACK");
          return reply.code(400).send({ error: "max_depth_exceeded" });
        }
      } else if (nodeCount > 0) {
        await client.query("ROLLBACK");
        return reply.code(400).send({ error: "parent_required_after_root" });
      }

      const insertSql =
        parent_id === null
          ? `INSERT INTO nodes (id, root_id, parent_id, depth, author_name, content)
             VALUES (1, 1, NULL, 0, $1, $2)
             RETURNING id, root_id, parent_id, depth, author_name, content, child_count, created_at`
          : `INSERT INTO nodes (root_id, parent_id, depth, author_name, content)
             VALUES (1, $1, $2, $3, $4)
             RETURNING id, root_id, parent_id, depth, author_name, content, child_count, created_at`;

      const insertParams =
        parent_id === null
          ? [author_name, content]
          : [parent_id, depth, author_name, content];

      const insertRes = await client.query(insertSql, insertParams);

      const created = insertRes.rows[0];

      if (parent_id !== null) {
        await client.query("UPDATE nodes SET child_count = child_count + 1 WHERE id = $1", [parent_id]);
      }

      await client.query("COMMIT");

      return reply.code(201).send({ node: mapNode(created) });
    } catch (err) {
      await client.query("ROLLBACK");
      request.log.error(err);
      return reply.code(500).send({ error: "internal_error" });
    } finally {
      client.release();
    }
    }
  );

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
         n.content,
         n.child_count,
         n.created_at,
         p.id AS p_id,
         p.author_name AS p_author_name,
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

    let childrenSql = `
      SELECT id, parent_id, author_name, content, child_count, created_at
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

    return reply.send({
      parent: row.p_id
        ? {
            id: Number(row.p_id),
            author_name: row.p_author_name,
            content_excerpt: row.p_content.slice(0, 200),
            created_at: row.p_created_at
          }
        : null,
      self: {
        id: Number(row.id),
        root_id: Number(row.root_id),
        parent_id: row.parent_id === null ? null : Number(row.parent_id),
        depth: Number(row.depth),
        author_name: row.author_name,
        content: row.content,
        child_count: Number(row.child_count),
        created_at: row.created_at
      },
      children: items.map((c) => ({
        id: Number(c.id),
        parent_id: Number(c.parent_id),
        author_name: c.author_name,
        content_excerpt: c.content.slice(0, 200),
        child_count: Number(c.child_count),
        created_at: c.created_at
      })),
      page: {
        limit,
        has_more: hasMore,
        next_cursor: nextCursor
      }
    });
  });
}
