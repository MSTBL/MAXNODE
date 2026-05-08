// Username/password validation. Username has a strict charset + reserved
// names; password only enforces a length range (no composition rules).

const USERNAME_RE = /^[a-zA-Z0-9_-]{3,32}$/;

const RESERVED_USERNAMES = new Set([
	"system",
	"admin",
	"administrator",
	"root",
	"null",
	"undefined"
]);

export const USERNAME_RULES = {
	minLength: 3,
	maxLength: 32,
	pattern: USERNAME_RE.source
};

export const PASSWORD_RULES = {
	minLength: 8,
	maxLength: 200
};

// Returns null on valid, or an error code string on invalid.
export function validateUsername(s) {
	if (typeof s !== "string") return "username_invalid";
	if (s.length < USERNAME_RULES.minLength) return "username_too_short";
	if (s.length > USERNAME_RULES.maxLength) return "username_too_long";
	if (!USERNAME_RE.test(s)) return "username_invalid_chars";
	if (RESERVED_USERNAMES.has(s.toLowerCase())) return "username_reserved";
	return null;
}

export function validatePassword(s) {
	if (typeof s !== "string") return "password_invalid";
	if (s.length < PASSWORD_RULES.minLength) return "password_too_short";
	if (s.length > PASSWORD_RULES.maxLength) return "password_too_long";
	return null;
}
