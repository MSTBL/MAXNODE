import crypto from "node:crypto";
import { pool } from "../db.js";

// Sessions live for 30 days from creation; last_seen_at is lazily updated
// by the attachSession middleware (only when older than 5 minutes) to
// avoid a write per request.
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
export const SESSION_LAST_SEEN_REFRESH_MS = 5 * 60 * 1000;

function newSessionId() {
	return crypto.randomBytes(32).toString("hex");
}

function trimToColumn(value, max) {
	if (typeof value !== "string") return null;
	if (value.length === 0) return null;
	return value.length > max ? value.slice(0, max) : value;
}

// Creates a new session row for the user. `request` is the Fastify request
// object (or a plain {ip, headers} bag in tests). Returns the session row.
export async function createSession(userId, request) {
	const id = newSessionId();
	const ua = trimToColumn(request?.headers?.["user-agent"] ?? null, 1024);
	const ip = request?.ip ?? null;
	const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000);
	const { rows } = await pool.query(
		`INSERT INTO sessions (id, user_id, user_agent, ip, expires_at)
     VALUES ($1, $2, $3, $4::inet, $5)
     RETURNING id, user_id, user_agent, ip, created_at, last_seen_at, expires_at`,
		[id, userId, ua, ip, expiresAt]
	);
	return rows[0];
}

// Returns the session row joined with the user, or null if missing/expired.
// Does NOT delete expired rows — startup cleanup handles that.
export async function findSession(sessionId) {
	if (typeof sessionId !== "string" || sessionId.length === 0) return null;
	const { rows } = await pool.query(
		`SELECT s.id, s.user_id, s.user_agent, s.ip, s.created_at,
            s.last_seen_at, s.expires_at,
            u.username
       FROM sessions s
       JOIN users u ON u.id = s.user_id
      WHERE s.id = $1
        AND s.expires_at > now()`,
		[sessionId]
	);
	return rows[0] ?? null;
}

// Lazy-update last_seen_at if it's older than the refresh threshold.
// Returns true if it actually wrote.
export async function touchSessionIfStale(sessionId, lastSeenAt) {
	if (!lastSeenAt) return false;
	const ageMs = Date.now() - new Date(lastSeenAt).getTime();
	if (ageMs < SESSION_LAST_SEEN_REFRESH_MS) return false;
	await pool.query(
		`UPDATE sessions SET last_seen_at = now() WHERE id = $1`,
		[sessionId]
	);
	return true;
}

export async function deleteSession(sessionId) {
	if (typeof sessionId !== "string" || sessionId.length === 0) return 0;
	const { rowCount } = await pool.query(
		`DELETE FROM sessions WHERE id = $1`,
		[sessionId]
	);
	return rowCount;
}

// Delete a single session by id, but only if it belongs to the given user.
// Returns the number of rows deleted (0 or 1).
export async function deleteSessionForUser(sessionId, userId) {
	if (typeof sessionId !== "string" || sessionId.length === 0) return 0;
	const { rowCount } = await pool.query(
		`DELETE FROM sessions WHERE id = $1 AND user_id = $2`,
		[sessionId, userId]
	);
	return rowCount;
}

// Used by "log out everywhere else": removes all sessions of `userId`
// except `currentSessionId`.
export async function deleteOtherSessions(userId, currentSessionId) {
	const { rowCount } = await pool.query(
		`DELETE FROM sessions WHERE user_id = $1 AND id <> $2`,
		[userId, currentSessionId]
	);
	return rowCount;
}

export async function listSessionsForUser(userId) {
	const { rows } = await pool.query(
		`SELECT id, user_agent, ip::text AS ip, created_at, last_seen_at, expires_at
       FROM sessions
      WHERE user_id = $1
      ORDER BY last_seen_at DESC`,
		[userId]
	);
	return rows;
}

// Run on server startup: drop expired rows so the table doesn't grow unbounded.
export async function cleanupExpiredSessions() {
	const { rowCount } = await pool.query(
		`DELETE FROM sessions WHERE expires_at <= now()`
	);
	return rowCount;
}
