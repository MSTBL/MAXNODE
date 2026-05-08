import { requestJson } from "./api.js";

export function register({ username, password }) {
	return requestJson("/auth/register", {
		method: "POST",
		body: JSON.stringify({ username, password })
	});
}

export function login({ username, password }) {
	return requestJson("/auth/login", {
		method: "POST",
		body: JSON.stringify({ username, password })
	});
}

export function logout() {
	return requestJson("/auth/logout", { method: "POST" });
}

// Returns { user: {id, username} | null }. Never throws on 200 — even an
// unauthenticated browser gets `{user: null}`.
export function getMe() {
	return requestJson("/auth/me", { method: "GET" });
}

export function getAuthRules() {
	return requestJson("/auth/rules", { method: "GET" });
}

export function listSessions() {
	return requestJson("/auth/sessions", { method: "GET" });
}

export function revokeSession(id) {
	return requestJson(`/auth/sessions/${encodeURIComponent(id)}`, {
		method: "DELETE"
	});
}

export function revokeAllOthers() {
	return requestJson("/auth/sessions", { method: "DELETE" });
}
