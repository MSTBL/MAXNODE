import { test, expect } from "@playwright/test";

// E2E flow notes
// --------------
// - Use `page.request` (the BrowserContext's request) — NOT the top-level
//   `request` fixture — so that Set-Cookie responses land in the same cookie
//   jar the browser uses for `page.goto()`. The top-level fixture has its
//   own isolated storage state.
// - All API calls go through the Vite dev server (baseURL=http://127.0.0.1:5173),
//   which proxies `/auth/*` and `/nodes/*` to the backend on port 3000. Same
//   origin means the signed `tf_sid` cookie set by /auth/register is stored
//   under 127.0.0.1:5173 and reused by the browser when it loads the SPA.
// - The forum schema enforces a single root node (id=1). We create it lazily:
//   if it already exists from a previous run we just reuse it.

function uniqueUsername() {
	// Lower-case + digits only — matches USERNAME_RE in src/auth/usernames.js
	// (^[a-zA-Z0-9_-]{3,32}$). Keep it short enough to fit the 32-char cap.
	return `e2e${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
}

async function registerE2eUser(request) {
	const username = uniqueUsername();
	const password = "e2e-test-password-1";
	const res = await request.post("/auth/register", {
		data: { username, password }
	});
	if (!res.ok()) {
		throw new Error(
			`/auth/register failed: ${res.status()} ${await res.text()}`
		);
	}
	return { username, password };
}

async function ensureRootNode(request) {
	// Cheap probe — public read.
	const view = await request.get("/nodes/1/view");
	if (view.ok()) return;

	// Root doesn't exist yet; create it. The DB triggers enforce id=1 + depth=0
	// for the very first node, so the body itself is otherwise unconstrained.
	const res = await request.post("/nodes", {
		data: {
			author_name: "root-user",
			title: "root title",
			content: "root content"
		}
	});
	if (!res.ok()) {
		throw new Error(
			`failed to seed root node: ${res.status()} ${await res.text()}`
		);
	}
}

test("creates a child node from the UI", async ({ page }) => {
	// IMPORTANT: use `page.request` (not the top-level `request` fixture).
	// The top-level fixture has its OWN storage state and does NOT share
	// cookies with the browser context, so a cookie set there would never
	// reach `page.goto()`. `page.request` on the other hand IS the
	// BrowserContext's request — its Set-Cookie responses land in the same
	// cookie jar the browser uses to fetch the SPA.
	const ctxRequest = page.request;

	// 1. Register a fresh user. The signed `tf_sid` cookie ends up in the
	//    browser context, so `page.goto()` will load the SPA already
	//    logged in (App.jsx renders the composer only when /auth/me succeeds).
	await registerE2eUser(ctxRequest);

	// 2. Make sure a root node exists for this user (or any prior user) to
	//    reply to. Idempotent — succeeds on a fresh DB or on reused dev DB.
	await ensureRootNode(ctxRequest);

	// 3. Drive the UI as the logged-in user.
	await page.goto("/");

	// The composer form is only rendered for logged-in users (see App.jsx).
	// We wait for the form to appear, then fill the required fields.
	// AntD's Form.Item gives the input id="<formName>_<field>" — target by
	// id-suffix to dodge AntD's internal id scheme and multi-fragment labels.
	await page.waitForSelector('input[id$="author_name"]', { timeout: 15000 });
	await page.locator('input[id$="author_name"]').first().fill("e2e-user");
	// `title` is also required (see App.jsx Form.Item rules); without it
	// AntD's client-side validator blocks the submit before any /nodes POST
	// goes out, and waitForResponse will hang to timeout.
	await page.locator('input[id$="title"]').first().fill("e2e title");
	await page.locator(".w-md-editor-text-input").fill("hello from e2e");

	const [createResponse] = await Promise.all([
		page.waitForResponse(
			(response) =>
				response.url().includes("/nodes") &&
				response.request().method() === "POST" &&
				// Filter out unrelated /nodes/:id/view GETs that React may
				// fire alongside the create.
				response.status() === 201
		),
		page.getByRole("button", { name: "发布节点" }).click()
	]);

	expect(createResponse.ok()).toBe(true);
	const payload = await createResponse.json();

	// The newly-created node renders BOTH a typography line ("作者 xxx") and
	// a Tag with the same text, so a plain getByText would hit strict-mode
	// violation. `.first()` is fine here — we only need to verify *some*
	// element with the author label exists.
	await expect(page.getByText(`作者 ${payload.node.author_name}`).first()).toBeVisible();
	await expect(page.getByText("hello from e2e").first()).toBeVisible();
});
