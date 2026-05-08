// All requests use `credentials: 'include'` so the signed session cookie
// (set by the auth routes) is automatically attached.

async function requestJson(url, options = {}) {
  const response = await fetch(url, {
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {})
    },
    ...options
  });

  // 204 = no content (e.g. logout, revoke session) — don't try to parse JSON.
  if (response.status === 204) {
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    return null;
  }

  const payload = await response.json().catch(() => ({}));

  if (!response.ok) {
    const detail = payload?.error || payload?.message || `HTTP ${response.status}`;
    const err = new Error(detail);
    err.status = response.status;
    err.payload = payload;
    throw err;
  }

  return payload;
}

export function getNodeView(nodeId, cursor = null) {
  const params = new URLSearchParams();
  params.set("limit", "20");

  if (cursor?.cursor_created_at && cursor?.cursor_id) {
    params.set("cursor_created_at", cursor.cursor_created_at);
    params.set("cursor_id", String(cursor.cursor_id));
  }

  return requestJson(`/nodes/${nodeId}/view?${params.toString()}`);
}

export function createNode(payload) {
  return requestJson("/nodes", {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

// PATCH /nodes/:id — owner-only. Body may include {title?, content?}.
export function patchNode(nodeId, payload) {
  return requestJson(`/nodes/${nodeId}`, {
    method: "PATCH",
    body: JSON.stringify(payload)
  });
}

export async function uploadFile(file) {
  const form = new FormData();
  form.append("file", file, file.name);
  const res = await fetch("/upload", {
    method: "POST",
    credentials: "include",
    body: form
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(payload?.error || `HTTP ${res.status}`);
    err.status = res.status;
    err.payload = payload;
    throw err;
  }
  return payload;
}

export async function fetchPreview(url) {
  const params = new URLSearchParams({ url });
  return requestJson(`/preview?${params.toString()}`);
}

export function searchNodes({ q, field = "all", limit = 20, offset = 0 }) {
  const params = new URLSearchParams();
  params.set("q", q);
  params.set("field", field);
  params.set("limit", String(limit));
  if (offset) params.set("offset", String(offset));
  return requestJson(`/nodes/search?${params.toString()}`);
}

// Re-export the requestJson helper for the auth module (single fetch wrapper).
export { requestJson };
