import path from "node:path";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import { pool } from "../../src/db.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const schemaPath = path.join(__dirname, "..", "..", "sql", "schema.sql");

export async function ensureSchema() {
	const sql = await readFile(schemaPath, "utf8");
	await pool.query(sql);
}

// Resets domain tables to a known state between tests.
//
// We TRUNCATE in a single statement so the foreign-key cascades resolve
// in one pass, and re-seed the system user (id=1) so any code that owns
// legacy nodes to user #1 still has a valid FK target.
export async function resetNodes() {
	await pool.query(
		"TRUNCATE node_revisions, sessions, nodes, users RESTART IDENTITY CASCADE"
	);
	await pool.query(
		`INSERT INTO users (id, username, password_hash)
		 VALUES (1, 'system', '!!disabled')
		 ON CONFLICT (id) DO NOTHING`
	);
	await pool.query(
		`SELECT setval(pg_get_serial_sequence('users', 'id'),
			GREATEST((SELECT MAX(id) FROM users), 1), true)`
	);
}
