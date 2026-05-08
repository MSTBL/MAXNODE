// Cookie name + option builder for the session cookie.
//
// `signed: true` uses fastify-cookie's HMAC signature with COOKIE_SECRET;
// reading the cookie back goes through `request.unsignCookie()` which
// returns `{valid, value}`.

export const SESSION_COOKIE_NAME = "tf_sid";

const ONE_MONTH_SECONDS = 30 * 24 * 60 * 60;

export function sessionCookieOptions() {
	return {
		httpOnly: true,
		sameSite: "lax",
		path: "/",
		maxAge: ONE_MONTH_SECONDS,
		secure: process.env.NODE_ENV === "production",
		signed: true
	};
}

// Used when clearing the cookie on logout. `maxAge: 0` + same path/sameSite
// instructs the browser to drop it.
export function clearSessionCookieOptions() {
	return {
		httpOnly: true,
		sameSite: "lax",
		path: "/",
		maxAge: 0,
		secure: process.env.NODE_ENV === "production",
		signed: true
	};
}
