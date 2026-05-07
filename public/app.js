const createForm = document.querySelector("#create-form");
const parentIdInput = document.querySelector("#parent-id");
const authorNameInput = document.querySelector("#author-name");
const contentInput = document.querySelector("#content");
const createResult = document.querySelector("#create-result");

const viewForm = document.querySelector("#view-form");
const viewNodeIdInput = document.querySelector("#view-node-id");

const nodeView = document.querySelector("#node-view");
const parentCard = document.querySelector("#parent-card");
const selfCard = document.querySelector("#self-card");
const childrenList = document.querySelector("#children-list");
const loadMoreBtn = document.querySelector("#load-more");

let currentNodeId = null;
let nextCursor = null;

function fmtDate(value) {
  try {
    return new Date(value).toLocaleString();
  } catch {
    return String(value);
  }
}

function escapeHtml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function renderCard(node, withExcerpt = false) {
  if (!node) {
    return "<div class=\"hint\">无</div>";
  }
  const body = withExcerpt ? node.content_excerpt : node.content;
  const meta = `#${node.id} · ${escapeHtml(node.author_name)} · ${fmtDate(node.created_at)}`;
  return `<div class="node-meta">${meta}</div><div>${escapeHtml(body)}</div>`;
}

function renderJumpCard(node, withExcerpt = false) {
  if (!node) return "<div class=\"hint\">无</div>";
  return `
    <a class="node-jump" href="/?node=${node.id}" data-node-id="${node.id}" aria-label="查看节点 #${node.id}">
      ${renderCard(node, withExcerpt)}
      <div class="node-jump-tip">点击进入节点 #${node.id}</div>
    </a>
  `;
}

function appendChildren(children) {
  if (!children.length) {
    if (!childrenList.children.length) {
      childrenList.insertAdjacentHTML("beforeend", "<div class=\"hint\">暂无子节点</div>");
    }
    return;
  }

  const html = children
    .map((c) => `<div class="card">${renderJumpCard(c, true)}</div>`)
    .join("");
  childrenList.insertAdjacentHTML("beforeend", html);
}

async function fetchNodeView(nodeId, cursor = null) {
  const params = new URLSearchParams();
  params.set("limit", "20");
  if (cursor?.cursor_created_at && cursor?.cursor_id) {
    params.set("cursor_created_at", cursor.cursor_created_at);
    params.set("cursor_id", String(cursor.cursor_id));
  }

  const res = await fetch(`/nodes/${nodeId}/view?${params.toString()}`);
  if (!res.ok) {
    throw new Error(`请求失败: ${res.status}`);
  }
  return res.json();
}

function setNodeUrl(nodeId) {
  const url = new URL(window.location.href);
  url.searchParams.set("node", String(nodeId));
  window.history.pushState({}, "", url);
}

async function showNode(nodeId, options = {}) {
  const { pushHistory = true } = options;
  if (!Number.isInteger(nodeId) || nodeId <= 0) return;

  try {
    const data = await fetchNodeView(nodeId);
    currentNodeId = nodeId;
    nextCursor = data.page.next_cursor;
    viewNodeIdInput.value = String(nodeId);

    nodeView.hidden = false;
    parentCard.innerHTML = renderJumpCard(data.parent, true);
    selfCard.innerHTML = renderCard(data.self, false);
    childrenList.innerHTML = "";
    appendChildren(data.children);
    loadMoreBtn.hidden = !data.page.has_more;

    if (pushHistory) {
      setNodeUrl(nodeId);
    }
  } catch (err) {
    nodeView.hidden = false;
    parentCard.innerHTML = "<div class=\"hint\">读取失败</div>";
    selfCard.innerHTML = `<div class=\"hint\">${escapeHtml(err.message)}</div>`;
    childrenList.innerHTML = "";
    loadMoreBtn.hidden = true;
  }
}

createForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  createResult.textContent = "发布中...";

  const rawParent = parentIdInput.value.trim();
  const parent_id = rawParent ? Number(rawParent) : null;

  try {
    const res = await fetch("/nodes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        parent_id,
        author_name: authorNameInput.value.trim(),
        content: contentInput.value
      })
    });

    const data = await res.json();
    if (!res.ok) {
      createResult.textContent = `发布失败: ${JSON.stringify(data)}`;
      return;
    }

    createResult.textContent = `发布成功，节点 ID: ${data.node.id}`;
    await showNode(Number(data.node.id));
  } catch (err) {
    createResult.textContent = `发布失败: ${err.message}`;
  }
});

viewForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const nodeId = Number(viewNodeIdInput.value);
  if (!nodeId) return;

  await showNode(nodeId);
});

loadMoreBtn.addEventListener("click", async () => {
  if (!currentNodeId || !nextCursor) return;
  loadMoreBtn.disabled = true;
  loadMoreBtn.textContent = "加载中...";

  try {
    const data = await fetchNodeView(currentNodeId, nextCursor);
    appendChildren(data.children);
    nextCursor = data.page.next_cursor;
    loadMoreBtn.hidden = !data.page.has_more;
  } finally {
    loadMoreBtn.disabled = false;
    loadMoreBtn.textContent = "加载更多";
  }
});

nodeView.addEventListener("click", async (e) => {
  const target = e.target.closest("[data-node-id]");
  if (!target) return;

  if (target.tagName === "A") {
    e.preventDefault();
  }

  const nodeId = Number(target.getAttribute("data-node-id"));
  if (!Number.isInteger(nodeId) || nodeId <= 0) return;

  await showNode(nodeId);
});

window.addEventListener("popstate", async () => {
  const params = new URLSearchParams(window.location.search);
  const nodeId = Number(params.get("node"));
  if (Number.isInteger(nodeId) && nodeId > 0) {
    await showNode(nodeId, { pushHistory: false });
  }
});

{
  const params = new URLSearchParams(window.location.search);
  const nodeId = Number(params.get("node"));
  if (Number.isInteger(nodeId) && nodeId > 0) {
    showNode(nodeId, { pushHistory: false });
  }
}
