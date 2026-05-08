// Test helper: drive the auth routes via app.inject() and return the
// signed session cookie that subsequent requests should send back.

let counter = 0;

function uniqueUsername(prefix = "tester") {
	counter += 1;
	return `${prefix}_${Date.now().toString(36)}_${counter}`;
}

// Extracts the `tf_sid` cookie line from a Set-Cookie header (string|array).
function pickCookie(setCookie, name) {
	const list = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
	for (const line of list) {
		const eq = line.indexOf("=");
		if (eq > 0 && line.slice(0, eq) === name) {
			return line.split(";")[0]; // "name=signedValue"
		}
	}
	return null;
}

export async function registerAndLogin(app, opts = {}) {
	const username = opts.username || uniqueUsername(opts.prefix);
	const password = opts.password || "supersecret-test-pw";
	const res = await app.inject({
		method: "POST",
		url: "/auth/register",
		headers: { "content-type": "application/json" },
		payload: JSON.stringify({ username, password })
	});
	if (res.statusCode !== 201) {
		throw new Error(
			`registerAndLogin failed: ${res.statusCode} ${res.payload}`
		);
	}
	const cookieHeader = pickCookie(res.headers["set-cookie"], "tf_sid");
	if (!cookieHeader) {
		throw new Error("registerAndLogin: missing tf_sid cookie in response");
	}
	const user = res.json().user;
	return { user, password, cookieHeader };
}

export async function loginAs(app, { username, password }) {
	const res = await app.inject({
		method: "POST",
		url: "/auth/login",
		headers: { "content-type": "application/json" },
		payload: JSON.stringify({ username, password })
	});
	if (res.statusCode !== 200) {
		throw new Error(`loginAs failed: ${res.statusCode} ${res.payload}`);
	}
	const cookieHeader = pickCookie(res.headers["set-cookie"], "tf_sid");
	if (!cookieHeader) {
		throw new Error("loginAs: missing tf_sid cookie in response");
	}
	return { user: res.json().user, cookieHeader };
}
