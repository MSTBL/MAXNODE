import { z } from "zod";
import { pool } from "../db.js";
import {
	hashPassword,
	verifyPassword,
	DUMMY_PASSWORD_HASH
} from "../auth/passwords.js";
import {
	createSession,
	deleteSession,
	deleteSessionForUser,
	deleteOtherSessions,
	listSessionsForUser
} from "../auth/sessions.js";
import {
	SESSION_COOKIE_NAME,
	sessionCookieOptions,
	clearSessionCookieOptions
} from "../auth/cookies.js";
import {
	validateUsername,
	validatePassword,
	USERNAME_RULES,
	PASSWORD_RULES
} from "../auth/usernames.js";
import { requireSession } from "../middleware/session.js";

const credentialsSchema = z.object({
	username: z.string().min(1).max(64),
	password: z.string().min(1).max(1024)
});

function shapeUser(u) {
	return { id: Number(u.id), username: u.username };
}

function shapeSession(s, currentSessionId) {
	return {
		id: s.id,
		is_current: s.id === currentSessionId,
		user_agent: s.user_agent,
		ip: s.ip,
		created_at: s.created_at,
		last_seen_at: s.last_seen_at,
		expires_at: s.expires_at
	};
}

export async function authRoutes(fastify) {
	// -------------------------------------------------------------------
	// POST /auth/register
	// Body: { username, password }
	// -------------------------------------------------------------------
	fastify.post(
		"/auth/register",
		{
			config: {
				rateLimit: {
					max: 5,
					timeWindow: "15 minutes"
				}
			}
		},
		async (request, reply) => {
			const parsed = credentialsSchema.safeParse(request.body);
			if (!parsed.success) {
				return reply.code(400).send({
					error: "invalid_body",
					detail: parsed.error.flatten()
				});
			}
			const { username, password } = parsed.data;

			const usernameErr = validateUsername(username);
			if (usernameErr) {
				return reply.code(400).send({ error: usernameErr });
			}
			const passwordErr = validatePassword(password);
			if (passwordErr) {
				return reply.code(400).send({ error: passwordErr });
			}

			const hash = await hashPassword(password);

			let user;
			try {
				const ins = await pool.query(
					`INSERT INTO users (username, password_hash)
           VALUES ($1, $2)
           RETURNING id, username`,
					[username, hash]
				);
				user = ins.rows[0];
			} catch (err) {
				// 23505 = unique_violation on users_username_key (CITEXT)
				if (err && err.code === "23505") {
					return reply.code(409).send({ error: "username_taken" });
				}
				request.log.error({ err }, "register: insert failed");
				return reply.code(500).send({ error: "internal_error" });
			}

			const session = await createSession(user.id, request);
			reply.setCookie(SESSION_COOKIE_NAME, session.id, sessionCookieOptions());
			return reply.code(201).send({ user: shapeUser(user) });
		}
	);

	// -------------------------------------------------------------------
	// POST /auth/login
	// Body: { username, password }
	//
	// Always runs an argon2 verify (against a dummy hash if the user is
	// missing) so the response time doesn't leak username existence.
	// -------------------------------------------------------------------
	fastify.post(
		"/auth/login",
		{
			config: {
				rateLimit: {
					max: 10,
					timeWindow: "15 minutes",
					keyGenerator: (request) => {
						const u =
							typeof request.body?.username === "string"
								? request.body.username.toLowerCase()
								: "";
						return `${request.ip}|${u}`;
					}
				}
			}
		},
		async (request, reply) => {
			const parsed = credentialsSchema.safeParse(request.body);
			if (!parsed.success) {
				return reply.code(400).send({
					error: "invalid_body",
					detail: parsed.error.flatten()
				});
			}
			const { username, password } = parsed.data;

			const lookup = await pool.query(
				`SELECT id, username, password_hash
           FROM users
          WHERE username = $1
          LIMIT 1`,
				[username]
			);
			const user = lookup.rows[0] ?? null;

			// The system user has the sentinel hash '!!disabled' which never
			// matches anything in argon2.verify; the dummy verify below also
			// fails. Both paths return 401 invalid_credentials.
			const ok = await verifyPassword(
				user ? user.password_hash : DUMMY_PASSWORD_HASH,
				password
			);

			if (!ok || !user) {
				return reply.code(401).send({ error: "invalid_credentials" });
			}

			const session = await createSession(user.id, request);
			reply.setCookie(SESSION_COOKIE_NAME, session.id, sessionCookieOptions());
			return reply.send({ user: shapeUser(user) });
		}
	);

	// -------------------------------------------------------------------
	// POST /auth/logout
	// Deletes the current session row + clears the cookie.
	// Idempotent: returns 204 even with no active session.
	// -------------------------------------------------------------------
	fastify.post(
		"/auth/logout",
		{
			config: {
				// CSRF guard: this route carries no body, so we accept any
				// Content-Type (including a missing header).
				csrfContentType: "any"
			}
		},
		async (request, reply) => {
			if (request.session) {
				await deleteSession(request.session.id);
			}
			reply.setCookie(SESSION_COOKIE_NAME, "", clearSessionCookieOptions());
			return reply.code(204).send();
		}
	);

	// -------------------------------------------------------------------
	// GET /auth/me
	// -------------------------------------------------------------------
	fastify.get("/auth/me", async (request) => {
		if (!request.user) return { user: null };
		return { user: shapeUser(request.user) };
	});

	// -------------------------------------------------------------------
	// GET /auth/sessions
	// -------------------------------------------------------------------
	fastify.get(
		"/auth/sessions",
		{ preHandler: requireSession },
		async (request) => {
			const rows = await listSessionsForUser(request.user.id);
			const currentId = request.session?.id ?? null;
			return { sessions: rows.map((r) => shapeSession(r, currentId)) };
		}
	);

	// -------------------------------------------------------------------
	// DELETE /auth/sessions/:id
	// 404 if not found OR not owned (avoid existence leak across users).
	// -------------------------------------------------------------------
	fastify.delete(
		"/auth/sessions/:id",
		{ preHandler: requireSession },
		async (request, reply) => {
			const id = String(request.params?.id ?? "");
			if (!id) return reply.code(404).send({ error: "session_not_found" });
			const n = await deleteSessionForUser(id, request.user.id);
			if (n === 0) {
				return reply.code(404).send({ error: "session_not_found" });
			}
			// If the user revoked their own current session, clear the cookie too.
			if (request.session?.id === id) {
				reply.setCookie(SESSION_COOKIE_NAME, "", clearSessionCookieOptions());
			}
			return reply.code(204).send();
		}
	);

	// -------------------------------------------------------------------
	// DELETE /auth/sessions
	// "log out everywhere else" — keeps the current session.
	// -------------------------------------------------------------------
	fastify.delete(
		"/auth/sessions",
		{ preHandler: requireSession },
		async (request) => {
			const currentId = request.session?.id ?? "";
			const removed = await deleteOtherSessions(request.user.id, currentId);
			return { removed };
		}
	);

	// -------------------------------------------------------------------
	// GET /auth/rules — exposes username/password constraints to the UI.
	// -------------------------------------------------------------------
	fastify.get("/auth/rules", async () => ({
		username: USERNAME_RULES,
		password: PASSWORD_RULES
	}));
}
