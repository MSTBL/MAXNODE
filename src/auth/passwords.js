import { hash, verify, Algorithm } from "@node-rs/argon2";

// OWASP 2023 recommended Argon2id parameters.
// memoryCost is in KiB; 19456 KiB = 19 MiB.
const ARGON2_OPTIONS = {
	algorithm: Algorithm.Argon2id,
	memoryCost: 19456,
	timeCost: 2,
	parallelism: 1
};

// A pre-computed hash that no real password will match. Used by login flow
// to perform a constant-time-ish dummy verify when the username is unknown,
// preventing user-enumeration timing oracles.
export const DUMMY_PASSWORD_HASH =
	"$argon2id$v=19$m=19456,t=2,p=1$ZHVtbXktc2FsdC1ub3Qtcm" +
	"VhbA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

export async function hashPassword(plain) {
	if (typeof plain !== "string" || plain.length === 0) {
		throw new TypeError("password must be a non-empty string");
	}
	return await hash(plain, ARGON2_OPTIONS);
}

// Returns true on match, false otherwise. Never throws on bad-hash format —
// always returns false so the calling code path stays uniform.
export async function verifyPassword(storedHash, plain) {
	if (typeof storedHash !== "string" || storedHash.length === 0) return false;
	if (typeof plain !== "string" || plain.length === 0) return false;
	try {
		return await verify(storedHash, plain);
	} catch {
		return false;
	}
}
