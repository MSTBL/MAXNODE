const apiKey = import.meta.env.VITE_API_KEY;

async function requestJson(url, options = {}) {
  const response = await fetch(url, {
    headers: {
      "Content-Type": "application/json",
      ...(apiKey ? { "x-api-key": apiKey } : {}),
      ...(options.headers || {})
    },
    ...options
  });

  const payload = await response.json().catch(() => ({}));

  if (!response.ok) {
    const detail = payload?.error || payload?.message || `HTTP ${response.status}`;
    throw new Error(detail);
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

export async function uploadFile(file) {
  const data = await fileToBase64(file);
  const res = await fetch("/upload", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(apiKey ? { "x-api-key": apiKey } : {})
    },
    body: JSON.stringify({ filename: file.name, data })
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(payload?.error || `HTTP ${res.status}`);
  return payload;
}

export async function fetchPreview(url) {
  const params = new URLSearchParams({ url });
  return requestJson(`/preview?${params.toString()}`);
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || "");
      resolve(result.includes(",") ? result.split(",")[1] : result);
    };
    reader.onerror = () => reject(reader.error || new Error("file_read_failed"));
    reader.readAsDataURL(file);
  });
}
