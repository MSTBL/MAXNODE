import {
	findSession,
	touchSessionIfStale
} from "../auth/sessions.js";
import { SESSION_COOKIE_NAME } from "../auth/cookies.js";

// Reads the session cookie and attaches `request.user` and `request.session`
// (or null) to every request.
//
// Failure semantics:
//   - missing / invalid-signature / expired session → leave request.user=null
//     and continue (no error to the client; same as today)
//   - underlying DB error during lookup → 503 session_lookup_unavailable.
//     Do NOT clear the cookie: the cookie may still be valid, and clearing on
//     a transient DB hiccup would force a re-login on recovery.
export async function attachSession(request, reply) {
	request.user = null;
	request.session = null;

	const raw = request.cookies?.[SESSION_COOKIE_NAME];
	if (!raw) return;

	const unsigned = request.unsignCookie(raw);
	if (!unsigned.valid || !unsigned.value) return;

	let session;
	try {
		session = await findSession(unsigned.value);
	} catch (err) {
		request.log.error({ err }, "session lookup failed");
		return reply.code(503).send({ error: "session_lookup_unavailable" });
	}
	if (!session) return;

	request.session = {
		id: session.id,
		user_id: Number(session.user_id),
		created_at: session.created_at,
		last_seen_at: session.last_seen_at,
		expires_at: session.expires_at
	};
	request.user = {
		id: Number(session.user_id),
		username: session.username
	};

	// Lazy refresh of last_seen_at; failure is non-fatal.
	touchSessionIfStale(session.id, session.last_seen_at).catch((err) => {
		request.log.debug({ err }, "touchSessionIfStale failed");
	});
}

// Attach as a preHandler on routes that require a logged-in user.
export async function requireSession(request, reply) {
	if (!request.user) {
		return reply.code(401).send({ error: "unauthorized" });
	}
}
