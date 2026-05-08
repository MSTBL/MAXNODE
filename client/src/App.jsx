import { useEffect, useRef, useState } from "react";
import {
  Alert,
  App as AntdApp,
  Breadcrumb,
  Button,
  Card,
  Col,
  Collapse,
  Descriptions,
  Divider,
  Dropdown,
  Empty,
  Flex,
  Form,
  Input,
  InputNumber,
  Layout,
  List,
  Progress,
  Row,
  Select,
  Space,
  Spin,
  Tag,
  Typography,
  Statistic,
  message
} from "antd";
import {
  BranchesOutlined,
  ClockCircleOutlined,
  EditOutlined,
  LeftOutlined,
  LoginOutlined,
  LogoutOutlined,
  ReloadOutlined,
  RightOutlined,
  SearchOutlined,
  SendOutlined,
  SettingOutlined,
  ThunderboltOutlined,
  UserAddOutlined,
  UserOutlined
} from "@ant-design/icons";
import { createNode, getNodeView, uploadFile, fetchPreview, searchNodes } from "./api.js";
import { logout as apiLogout } from "./auth.js";
import { useCurrentUser } from "./useCurrentUser.jsx";
import { AuthView, AccountView, EditNodeModal } from "./authViews.jsx";
import { Upload } from "antd";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeSanitize from "rehype-sanitize";
import MDEditor from "@uiw/react-md-editor";
import "@uiw/react-md-editor/markdown-editor.css";

const { Header, Content } = Layout;
const { Title, Paragraph, Text } = Typography;

function fmtDate(value) {
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit"
    }).format(new Date(value));
  } catch {
    return String(value);
  }
}

function NodeJumpCard({ node, excerpt = false, onClick, emptyText = "暂无节点" }) {
  if (!node) {
    return <Empty description={emptyText} image={Empty.PRESENTED_IMAGE_SIMPLE} />;
  }

  return (
    <Card
      hoverable
      onClick={() => onClick(node.id)}
      className="node-jump-card"
      role="button"
    >
      <Flex vertical gap={8} style={{ width: "100%" }}>
        <Space wrap>
          <Tag color="blue">#{node.id}</Tag>
          {typeof node.depth === "number" ? <Tag color="gold">深度 {node.depth}</Tag> : null}
          {typeof node.child_count === "number" ? <Tag color="green">子节点 {node.child_count}</Tag> : null}
          <Text type="secondary">
            <ClockCircleOutlined /> {fmtDate(node.created_at)}
          </Text>
        </Space>
        <Title level={5} style={{ margin: 0 }}>
          {node.title || "(无标题)"}
        </Title>
        <Text type="secondary" style={{ fontSize: 12 }}>
          作者 {node.author_name}
        </Text>
        <div className="markdown-render markdown-inline-excerpt">
          <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeSanitize]}>
            {excerpt ? node.content_excerpt : node.content}
          </ReactMarkdown>
        </div>
        <Text className="node-jump-hint">点击进入节点页面</Text>
      </Flex>
    </Card>
  );
}

function App() {
  const { user, loading: authLoading, refresh: refreshUser } = useCurrentUser();
  const [form] = Form.useForm();
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const [currentNodeId, setCurrentNodeId] = useState(1);
  const [current, setCurrent] = useState(null);
  const [parent, setParent] = useState(null);
  const [children, setChildren] = useState([]);
  const [revisions, setRevisions] = useState([]);
  const [editorContent, setEditorContent] = useState("");
  const [linkPreviews, setLinkPreviews] = useState({});
  const previewCacheRef = useRef({});
  const [page, setPage] = useState({ limit: 20, has_more: false, next_cursor: null });
  const [cursor, setCursor] = useState(null);
  const [jumpInput, setJumpInput] = useState(null);
  const [editOpen, setEditOpen] = useState(false);
  const composerRef = useRef(null);

  // search state — keyword + field selector + result page
  const [searchQ, setSearchQ] = useState("");
  const [searchField, setSearchField] = useState("all");
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState([]);
  const [searchPage, setSearchPage] = useState({ limit: 20, offset: 0, has_more: false, next_offset: null });
  const [searchLastQuery, setSearchLastQuery] = useState(null);
  // view: "node" | "search" | "login" | "register" | "account"
  const [view, setView] = useState("node");

  const pageStats = [
    { title: "当前节点", value: current?.id ?? "—", suffix: current ? "号" : "" },
    { title: "当前深度", value: current?.depth ?? "—", suffix: current ? "层" : "" },
    { title: "子节点", value: current?.child_count ?? children.length, suffix: "个" },
    { title: "当前视图", value: page.has_more ? "可继续加载" : "已完整展示", suffix: "" }
  ];

  async function loadNode(nodeId, options = {}) {
    const { pushHistory = true, append = false } = options;
    if (!Number.isInteger(nodeId) || nodeId <= 0) return;

    try {
      setLoading(!append);
      setError("");

      const payload = await getNodeView(nodeId, append ? cursor : null);

      setCurrentNodeId(nodeId);
      setCurrent(payload.self);
      setParent(payload.parent);
      setRevisions(payload.revisions || []);
      setPage(payload.page);
      setCursor(payload.page.next_cursor);

      if (append) {
        setChildren((prev) => [...prev, ...(payload.children || [])]);
      } else {
        setChildren(payload.children || []);
      }

      const nextParentId = payload.self?.id || 1;
      form.setFieldsValue({ parent_id: nextParentId });
      document.title = `Tree Forum · #${nodeId}`;

      if (pushHistory) {
        const url = new URL(window.location.href);
        url.searchParams.set("node", String(nodeId));
        url.searchParams.delete("view");
        url.searchParams.delete("q");
        url.searchParams.delete("field");
        window.history.pushState({}, "", url);
      }
    } catch (err) {
      const text = err?.message || "加载失败";
      setError(text);
      message.error(text);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    function applyUrlState(pushHistory) {
      const params = new URLSearchParams(window.location.search);
      const v = params.get("view");
      if (v === "login" || v === "register" || v === "account") {
        // Auth/account views are full-page; we still want a node loaded in
        // the background so the "back to node" button has a target.
        const nodeId = Number(params.get("node")) || currentNodeId || 1;
        loadNode(nodeId, { pushHistory: false });
        setView(v);
        document.title = `${v === "login" ? "登录" : v === "register" ? "注册" : "账号设置"} · Tree Forum`;
        return;
      }
      if (v === "search") {
        const q = params.get("q") || "";
        const field = params.get("field") || "all";
        if (q) {
          setSearchQ(q);
          setSearchField(field);
          // also load the underlying node so the user can switch back smoothly
          const nodeId = Number(params.get("node")) || currentNodeId || 1;
          loadNode(nodeId, { pushHistory: false });
          performSearch({ q, field, offset: 0, append: false, pushHistory });
          return;
        }
      }
      const initialNodeId = Number(params.get("node")) || 1;
      setView("node");
      loadNode(initialNodeId, { pushHistory: false });
    }

    applyUrlState(false);

    const onPopState = () => {
      applyUrlState(false);
    };

    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!currentNodeId) return;
    form.setFieldsValue({ parent_id: currentNodeId });
  }, [currentNodeId, form]);

  // detect URLs in editor content and fetch previews
  useEffect(() => {
    const urls = new Set();
    const re = /https?:\/\/[^\s)]+/g;
    let m;
    while ((m = re.exec(editorContent || "")) !== null) {
      urls.add(m[0]);
    }

    urls.forEach((u) => {
      if (previewCacheRef.current[u] !== undefined) return;
      previewCacheRef.current[u] = null;
      setLinkPreviews((prev) => ({ ...prev, [u]: null }));
      fetchPreview(u)
        .then((res) => {
          previewCacheRef.current[u] = res;
          setLinkPreviews((prev) => ({ ...prev, [u]: res }));
        })
        .catch(() => {
          const fallback = { url: u };
          previewCacheRef.current[u] = fallback;
          setLinkPreviews((prev) => ({ ...prev, [u]: fallback }));
        });
    });
  }, [editorContent]);

  async function handleCreate(values) {
    setCreating(true);
    try {
      const parent_id = Number(values.parent_id) || currentNodeId || 1;
      const content = (values.content !== undefined ? values.content : editorContent) || "";
      const payload = await createNode({
        parent_id,
        author_name: values.author_name?.trim(),
        title: values.title?.trim(),
        content: content.trim()
      });

      message.success(`已发布节点 #${payload.node.id}`);
      await loadNode(payload.node.id);
      form.resetFields(["author_name", "title"]);
      setEditorContent("");
      form.setFieldsValue({ parent_id: payload.node.id });
    } catch (err) {
      message.error(err?.message || "发布失败");
    } finally {
      setCreating(false);
    }
  }

  async function handleReload() {
    await loadNode(currentNodeId || 1, { pushHistory: false });
  }

  async function handleJump(nodeId) {
    setView("node");
    await loadNode(nodeId);
  }

  async function handleJumpSubmit() {
    const id = Number(jumpInput);
    if (!Number.isInteger(id) || id <= 0) {
      message.warning("请输入大于 0 的节点 id");
      return;
    }
    await handleJump(id);
  }

  // Internal: actually perform a search request and update state.
  // `pushHistory` controls whether the URL is updated (false during popstate
  // / initial load, true on user-initiated search).
  async function performSearch({ q, field, offset = 0, append = false, pushHistory = true }) {
    if (!q) return;
    setSearching(true);
    try {
      const res = await searchNodes({ q, field, limit: 20, offset });
      setSearchResults((prev) => (append ? [...prev, ...res.results] : res.results));
      setSearchPage(res.page);
      setSearchLastQuery({ q: res.query.q, field: res.query.field });
      setView("search");
      document.title = `搜索：${q} · Tree Forum`;

      if (pushHistory && !append) {
        const url = new URL(window.location.href);
        url.searchParams.set("view", "search");
        url.searchParams.set("q", q);
        url.searchParams.set("field", field);
        url.searchParams.delete("node");
        window.history.pushState({}, "", url);
      }
    } catch (err) {
      message.error(err?.message || "搜索失败");
    } finally {
      setSearching(false);
    }
  }

  async function runSearch({ append = false } = {}) {
    const q = searchQ.trim();
    if (!q) {
      message.warning("请输入搜索关键词");
      return;
    }
    const offset = append ? searchPage.next_offset ?? 0 : 0;
    await performSearch({ q, field: searchField, offset, append });
  }

  function handleSearchResultClick(nodeId) {
    handleJump(nodeId);
  }

  function handleBackToNode() {
    setView("node");
    document.title = `Tree Forum · #${currentNodeId || 1}`;
    const url = new URL(window.location.href);
    url.searchParams.delete("view");
    url.searchParams.delete("q");
    url.searchParams.delete("field");
    url.searchParams.set("node", String(currentNodeId || 1));
    window.history.pushState({}, "", url);
  }

  // Switch to one of the auth/account views (login/register/account) and
  // sync the URL so a refresh keeps you on the same screen.
  function gotoAuthView(targetView) {
    setView(targetView);
    document.title = `${targetView === "login" ? "登录" : targetView === "register" ? "注册" : "账号设置"} · Tree Forum`;
    const url = new URL(window.location.href);
    url.searchParams.set("view", targetView);
    url.searchParams.delete("q");
    url.searchParams.delete("field");
    url.searchParams.set("node", String(currentNodeId || 1));
    window.history.pushState({}, "", url);
  }

  async function handleHeaderLogout() {
    try {
      await apiLogout();
      message.success("已退出登录");
    } catch {
      // ignore: cookie may already be invalid
    }
    await refreshUser();
    handleBackToNode();
  }

  function handleEditOpen() {
    if (!current?.can_edit) return;
    setEditOpen(true);
  }

  async function handleEditSaved() {
    setEditOpen(false);
    // Re-fetch the current node so revisions/edited_at are up to date.
    await loadNode(currentNodeId, { pushHistory: false });
  }

  function handleEditorChange(event) {
    setEditorContent(event.target.value);
  }

  async function handleLoadMore() {
    if (!page.has_more || !page.next_cursor) return;
    await loadNode(currentNodeId, { append: true, pushHistory: false });
  }

  return (
    <AntdApp>
      <Layout className="app-shell">
        <Header className="app-header">
          <div>
            <Space align="center" size={14}>
              <span className="brand-badge">
                <ThunderboltOutlined />
              </span>
              <div>
                <Title level={2} style={{ margin: 0, color: "#fff", lineHeight: 1.1, letterSpacing: -0.3 }}>
                  Tree Forum
                </Title>
                <Text style={{ color: "rgba(255,255,255,0.72)", fontSize: 12.5, letterSpacing: 0.2 }}>
                  Ant Design 产品化版本 · 一棵树的讨论空间
                </Text>
              </div>
            </Space>
          </div>
          <Space wrap>
            <Space.Compact>
              <Select
                value={searchField}
                onChange={setSearchField}
                style={{ width: 96 }}
                className="header-search-field"
                options={[
                  { value: "all", label: "全部" },
                  { value: "title", label: "标题" },
                  { value: "content", label: "内容" },
                  { value: "author", label: "用户名" }
                ]}
              />
              <Input
                allowClear
                placeholder="搜索关键词"
                value={searchQ}
                onChange={(e) => setSearchQ(e.target.value)}
                onPressEnter={() => runSearch()}
                className="header-search-input"
                style={{ width: 200 }}
                maxLength={100}
              />
              <Button
                ghost
                icon={<SearchOutlined />}
                loading={searching}
                onClick={() => runSearch()}
              >
                搜索
              </Button>
            </Space.Compact>
            <Space.Compact>
              <InputNumber
                min={1}
                placeholder="跳转到节点 id"
                value={jumpInput}
                onChange={setJumpInput}
                onPressEnter={handleJumpSubmit}
                controls={false}
                className="header-jump-input"
                style={{ width: 140 }}
              />
              <Button
                ghost
                icon={<RightOutlined />}
                onClick={handleJumpSubmit}
              >
                跳转
              </Button>
            </Space.Compact>
            <Button ghost icon={<ReloadOutlined />} onClick={handleReload}>
              刷新当前节点
            </Button>
            <Button
              ghost
              icon={<BranchesOutlined />}
              onClick={() => handleJump(1)}
            >
              回到根节点
            </Button>
            {/* User menu: logged-out → 登录/注册; logged-in → 用户名下拉 */}
            {authLoading ? null : user ? (
              <Dropdown
                menu={{
                  items: [
                    {
                      key: "account",
                      icon: <SettingOutlined />,
                      label: "账号设置",
                      onClick: () => gotoAuthView("account")
                    },
                    { type: "divider" },
                    {
                      key: "logout",
                      icon: <LogoutOutlined />,
                      label: "退出登录",
                      onClick: handleHeaderLogout
                    }
                  ]
                }}
                placement="bottomRight"
              >
                <Button ghost icon={<UserOutlined />}>
                  {user.username}
                </Button>
              </Dropdown>
            ) : (
              <Space.Compact>
                <Button ghost icon={<LoginOutlined />} onClick={() => gotoAuthView("login")}>
                  登录
                </Button>
                <Button ghost icon={<UserAddOutlined />} onClick={() => gotoAuthView("register")}>
                  注册
                </Button>
              </Space.Compact>
            )}
          </Space>
        </Header>

        <Content className="app-content">
          {view === "login" || view === "register" ? (
            <AuthView
              mode={view}
              onSwitchMode={(m) => gotoAuthView(m)}
              onCancel={handleBackToNode}
              onSuccess={async () => {
                await refreshUser();
                handleBackToNode();
              }}
            />
          ) : view === "account" ? (
            user ? (
              <AccountView
                user={user}
                onBack={handleBackToNode}
                onLoggedOut={async () => {
                  await refreshUser();
                  gotoAuthView("login");
                }}
              />
            ) : (
              <AuthView
                mode="login"
                onSwitchMode={(m) => gotoAuthView(m)}
                onCancel={handleBackToNode}
                onSuccess={async () => {
                  await refreshUser();
                  gotoAuthView("account");
                }}
              />
            )
          ) : view === "search" ? (
            <Card
              className="glass-card"
              bordered={false}
              styles={{ body: { padding: 24 } }}
              title={
                <Space size={12} wrap>
                  <SearchOutlined />
                  <span>
                    搜索结果：「{searchLastQuery?.q ?? searchQ}」
                    <Text type="secondary" style={{ marginLeft: 8, fontSize: 13 }}>
                      （
                      {{
                        all: "全部",
                        title: "标题",
                        content: "内容",
                        author: "用户名"
                      }[searchLastQuery?.field ?? searchField] || "全部"}
                      ）
                    </Text>
                  </span>
                </Space>
              }
              extra={
                <Button icon={<LeftOutlined />} onClick={handleBackToNode}>
                  返回节点 #{currentNodeId || 1}
                </Button>
              }
            >
              {searching && searchResults.length === 0 ? (
                <div className="loading-wrap">
                  <Spin size="large" />
                </div>
              ) : searchResults.length === 0 ? (
                <Empty description="没有匹配的节点" />
              ) : (
                <>
                  <Text type="secondary" style={{ display: "block", marginBottom: 12 }}>
                    共找到 {searchResults.length}
                    {searchPage.has_more ? "+" : ""} 条结果
                  </Text>
                  <List
                    itemLayout="vertical"
                    dataSource={searchResults}
                    renderItem={(item) => (
                      <List.Item
                        key={item.id}
                        style={{ cursor: "pointer", padding: "16px 8px" }}
                        onClick={() => handleSearchResultClick(item.id)}
                        className="search-result-item"
                      >
                        <List.Item.Meta
                          title={
                            <Space size={8} wrap>
                              <Tag color="blue">#{item.id}</Tag>
                              <Text strong style={{ fontSize: 16 }}>
                                {item.title || "(无标题)"}
                              </Text>
                            </Space>
                          }
                          description={
                            <Space direction="vertical" size={6} style={{ width: "100%" }}>
                              <Space size={8} wrap>
                                <Tag color="purple">作者 {item.author_name}</Tag>
                                <Tag color="gold">深度 {item.depth}</Tag>
                                <Tag color="green">子节点 {item.child_count}</Tag>
                                <Text type="secondary" style={{ fontSize: 12 }}>
                                  <ClockCircleOutlined /> {fmtDate(item.created_at)}
                                </Text>
                              </Space>
                              <Paragraph
                                style={{ margin: 0, color: "rgba(0,0,0,0.65)" }}
                                ellipsis={{ rows: 3 }}
                              >
                                {item.content_excerpt}
                              </Paragraph>
                            </Space>
                          }
                        />
                      </List.Item>
                    )}
                  />
                  {searchPage.has_more ? (
                    <div className="load-more-wrap">
                      <Button loading={searching} onClick={() => runSearch({ append: true })}>
                        加载更多
                      </Button>
                    </div>
                  ) : null}
                </>
              )}
            </Card>
          ) : (
            <>
              <Row gutter={[16, 16]} className="hero-row">
                <Col xs={24} xl={16}>
                  <Card className="glass-card hero-card" bordered={false}>
                    <Space direction="vertical" size={16} style={{ width: "100%" }}>
                      <Space wrap align="center" size={8}>
                        <Tag color="blue">单树论坛</Tag>
                        <Tag color="gold">节点驱动</Tag>
                        <Tag color="green">Ant Design</Tag>
                      </Space>
                      <Title level={2} style={{ margin: 0 }}>
                        正式产品化的信息流界面
                      </Title>
                      <Paragraph style={{ marginBottom: 0, color: "rgba(0,0,0,0.72)", maxWidth: 760 }}>
                        使用统一的视觉系统和明确的节点层级，把“发布、浏览、跳转、回溯”做成一个完整的树状讨论产品。
                      </Paragraph>
                      <Space wrap>
                        <Button type="primary" icon={<SendOutlined />} onClick={() => composerRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}>
                          直接发帖
                        </Button>
                        <Button icon={<ReloadOutlined />} onClick={handleReload}>
                          刷新当前节点
                        </Button>
                      </Space>
                    </Space>
                  </Card>
                </Col>
                <Col xs={24} xl={8}>
                  <Row gutter={[16, 16]}>
                    <Col xs={24} sm={12}>
                      <Card className="glass-card stat-card" bordered={false}>
                        <Statistic title="当前节点" value={current?.id || 1} suffix="号" />
                      </Card>
                    </Col>
                    <Col xs={24} sm={12}>
                      <Card className="glass-card stat-card" bordered={false}>
                        <Statistic title="当前深度" value={current?.depth ?? 0} suffix="层" />
                      </Card>
                    </Col>
                    <Col xs={24} sm={12}>
                      <Card className="glass-card stat-card" bordered={false}>
                        <Statistic title="子节点" value={current?.child_count ?? children.length} suffix="个" />
                      </Card>
                    </Col>
                    <Col xs={24} sm={12}>
                      <Card className="glass-card stat-card" bordered={false}>
                        <Statistic title="浏览状态" value={page.has_more ? "可续览" : "已完整"} />
                      </Card>
                    </Col>
                  </Row>
                </Col>
              </Row>

              <Row gutter={[16, 16]}>
                <Col xs={24}>
                  <Card ref={composerRef} className="glass-card product-panel" title="发布节点" extra={<Tag color="blue">写入当前树</Tag>}>
                    <Alert
                      type="info"
                      showIcon
                      title="整个论坛只有一个根节点，其他节点都必须有父节点"
                      style={{ marginBottom: 16 }}
                    />

                    {!user ? (
                      <Alert
                        type="warning"
                        showIcon
                        message="请先登录后再发布节点"
                        description="发帖时填的「用户名」是公开显示的名字（可以任意填），与你的账号用户名（私密）无关；但只有登录用户才能发帖与编辑。"
                        action={
                          <Space>
                            <Button type="primary" onClick={() => gotoAuthView("login")} icon={<LoginOutlined />}>
                              去登录
                            </Button>
                            <Button onClick={() => gotoAuthView("register")} icon={<UserAddOutlined />}>
                              注册
                            </Button>
                          </Space>
                        }
                      />
                    ) : (
                      <Form
                        layout="vertical"
                        form={form}
                        onFinish={handleCreate}
                        initialValues={{ parent_id: currentNodeId || 1 }}
                      >
                        <Form.Item
                          label="父节点 ID"
                          name="parent_id"
                          rules={[{ required: true, message: "请输入父节点 ID" }]}
                        >
                          <InputNumber min={1} style={{ width: "100%" }} placeholder="默认回复当前节点" addonAfter="节点" />
                        </Form.Item>

                        <Form.Item
                          label={
                            <Space size={4}>
                              <span>用户名</span>
                              <Text type="secondary" style={{ fontSize: 12 }}>
                                （这是发布时显示的名字，公开；与你的账号用户名无关）
                              </Text>
                            </Space>
                          }
                          name="author_name"
                          rules={[{ required: true, message: "请输入用户名" }]}
                        >
                          <Input placeholder="输入要在帖子里显示的名字" maxLength={64} />
                        </Form.Item>

                        <Form.Item
                          label="标题"
                          name="title"
                          rules={[
                            { required: true, message: "请输入标题" },
                            { max: 200, message: "标题最多 200 字符" }
                          ]}
                        >
                          <Input placeholder="给这个节点一个标题" maxLength={200} showCount />
                        </Form.Item>

                        <Form.Item label="内容" required>
                          <div style={{ marginBottom: 8 }}>
                            <Space wrap>
                              <Upload
                                accept="image/*"
                                showUploadList={false}
                                customRequest={async (options) => {
                                  try {
                                    const file = options.file;
                                    const maxBytes = 8 * 1024 * 1024;
                                    const ext = String(file?.name || "").toLowerCase();
                                    if (file?.size > maxBytes) {
                                      message.error("图片太大，最大支持 8MB");
                                      options.onError?.(new Error("file_too_large"));
                                      return;
                                    }

                                    if (ext && !/\.(png|jpe?g|gif|webp|heic|heif)$/.test(ext)) {
                                      message.error("图片格式不支持，建议使用 PNG/JPG/GIF/WEBP/HEIC");
                                      options.onError?.(new Error("unsupported_file_type"));
                                      return;
                                    }

                                    const res = await uploadFile(file);
                                    // insert markdown image link
                                    const url = res.url;
                                    const insertion = `![](${url})`;
                                    setEditorContent((prev) => (prev ? `${prev}\n\n${insertion}` : insertion));
                                    options.onSuccess?.(res);
                                  } catch (err) {
                                    options.onError?.(err);
                                    message.error(`图片上传失败: ${err?.message || "unknown"}`);
                                  }
                                }}
                              >
                                <Button>上传图片</Button>
                              </Upload>
                            </Space>
                          </div>
                          <div className="composer-editor" data-color-mode="light">
                            <MDEditor
                              value={editorContent}
                              onChange={(value) => setEditorContent(value || "")}
                              preview="edit"
                              height={420}
                            />
                          </div>
                          {Object.values(linkPreviews)
                            .filter(Boolean)
                            .map((p) => (
                              <Card key={p.url} size="small" style={{ marginTop: 12 }} hoverable>
                                <Row gutter={8} align="middle">
                                  <Col flex="auto">
                                    <div style={{ fontWeight: 600 }}>{p.title || p.url}</div>
                                    <div style={{ color: "rgba(0,0,0,0.65)" }}>{p.description}</div>
                                    <div style={{ color: "rgba(0,0,0,0.45)", marginTop: 6 }}>{p.url}</div>
                                  </Col>
                                  {p.image ? (
                                    <Col style={{ width: 120 }}>
                                      <img src={p.image} alt="preview" style={{ maxWidth: 120, maxHeight: 90, objectFit: "cover" }} />
                                    </Col>
                                  ) : null}
                                </Row>
                              </Card>
                            ))}
                        </Form.Item>

                        <Space wrap>
                          <Button type="primary" htmlType="submit" icon={<SendOutlined />} loading={creating}>
                            发布节点
                          </Button>
                          <Button onClick={() => form.setFieldsValue({ parent_id: currentNodeId || 1 })}>
                            回填当前节点
                          </Button>
                        </Space>
                      </Form>
                    )}
                  </Card>
                </Col>

                <Col xs={24}>
                  <Flex vertical gap={16} style={{ width: "100%" }}>
                    <Card
                      className="glass-card product-panel"
                      title="节点页面"
                      extra={
                        <Space size={8} wrap>
                          <Space.Compact size="small">
                            <InputNumber
                              size="small"
                              min={1}
                              placeholder="节点 id"
                              value={jumpInput}
                              onChange={setJumpInput}
                              onPressEnter={handleJumpSubmit}
                              style={{ width: 110 }}
                            />
                            <Button size="small" type="primary" onClick={handleJumpSubmit}>
                              跳转
                            </Button>
                          </Space.Compact>
                          <Tag color="blue">当前节点 #{current?.id ?? "—"}</Tag>
                        </Space>
                      }
                    >
                      {error ? (
                        <Alert type="error" showIcon title={error} style={{ marginBottom: 16 }} />
                      ) : null}

                      {!loading && !current && error === "node_not_found" && currentNodeId === 1 ? (
                        <Empty
                          description={
                            <Space direction="vertical" size={4} style={{ textAlign: "center" }}>
                              <Text strong>论坛还没有根节点</Text>
                              <Text type="secondary">
                                在右侧表单填写 author / 内容并发布，即可创建 #1 根节点。
                              </Text>
                            </Space>
                          }
                          style={{ padding: "32px 0" }}
                        />
                      ) : !loading && !current && error ? (
                        <Empty
                          description={
                            <Space direction="vertical" size={4} style={{ textAlign: "center" }}>
                              <Text strong>找不到节点 #{currentNodeId}</Text>
                              <Text type="secondary">它可能已被清除，或链接里的 id 不存在。</Text>
                              <Button type="link" onClick={() => handleJump(1)}>
                                返回根节点
                              </Button>
                            </Space>
                          }
                          style={{ padding: "32px 0" }}
                        />
                      ) : (
                        <>
                          <Breadcrumb
                            items={[
                              { title: <span className="crumb-link" onClick={() => handleJump(1)}>根节点</span> },
                              current?.parent_id
                                ? { title: <span className="crumb-link" onClick={() => handleJump(current.parent_id)}>父节点 #{current.parent_id}</span> }
                                : { title: "根节点自身" },
                              { title: `当前节点 #${current?.id ?? "—"}${current?.title ? " · " + current.title : ""}` }
                            ]}
                            style={{ marginBottom: 20 }}
                          />

                          {loading && !current ? (
                            <div className="loading-wrap">
                              <Spin size="large" />
                            </div>
                          ) : (
                            <>
                              <Card className="node-path-card" bordered={false} style={{ marginBottom: 20 }}>
                                <Flex justify="space-between" align="center" wrap gap={12}>
                                  <Space direction="vertical" size={8}>
                                    <Text type="secondary">当前位置</Text>
                                    <Title level={4} style={{ margin: 0 }}>
                                      #{current?.id ?? "—"} · {current?.title ?? "—"}
                                    </Title>
                                    <Text type="secondary" style={{ fontSize: 13 }}>
                                      作者 {current?.author_name ?? "—"}
                                    </Text>
                                  </Space>
                                  <Space wrap>
                                    <Tag color="blue">root_id {current?.root_id ?? "—"}</Tag>
                                    <Tag color="gold">depth {current?.depth ?? 0}</Tag>
                                    <Tag color="green">children {current?.child_count ?? 0}</Tag>
                                  </Space>
                                </Flex>
                                <Progress
                                  percent={Math.min(100, ((current?.depth ?? 0) + 1) * 10)}
                                  showInfo={false}
                                  strokeColor={{ from: "#214f7a", to: "#7da1c7" }}
                                  style={{ marginTop: 20 }}
                                />
                              </Card>

                              <Row gutter={[20, 20]}>
                                <Col xs={24}>
                                  {parent ? (
                                    <button
                                      type="button"
                                      className="parent-strip"
                                      onClick={() => handleJump(parent.id)}
                                      title={`返回父节点 #${parent.id}`}
                                    >
                                      <span className="parent-strip-icon">
                                        <LeftOutlined />
                                      </span>
                                      <span className="parent-strip-label">父节点</span>
                                      <span className="parent-strip-id">#{parent.id}</span>
                                      <span className="parent-strip-title">
                                        {parent.title || "(无标题)"}
                                      </span>
                                      <span className="parent-strip-author">
                                        作者 {parent.author_name}
                                      </span>
                                      <span className="parent-strip-cta">点击返回</span>
                                    </button>
                                  ) : (
                                    <div className="parent-strip parent-strip--root" aria-disabled="true">
                                      <span className="parent-strip-icon parent-strip-icon--root">
                                        <BranchesOutlined />
                                      </span>
                                      <span className="parent-strip-label">这是根节点</span>
                                      <span className="parent-strip-author">没有父节点可返回</span>
                                    </div>
                                  )}
                                </Col>

                                <Col xs={24}>
                                  <Card
                                    title="当前节点"
                                    className="node-section-card"
                                    styles={{ body: { paddingTop: 12 } }}
                                    extra={
                                      current?.can_edit ? (
                                        <Button
                                          size="small"
                                          icon={<EditOutlined />}
                                          onClick={handleEditOpen}
                                        >
                                          编辑
                                        </Button>
                                      ) : null
                                    }
                                  >
                                    {current ? (
                                      <Flex vertical gap={12} style={{ width: "100%" }}>
                                        <Title level={4} style={{ margin: 0 }}>
                                          {current.title || "(无标题)"}
                                        </Title>
                                        <Flex wrap gap={8}>
                                          <Tag color="blue">ID #{current.id}</Tag>
                                          <Tag color="gold">深度 {current.depth}</Tag>
                                          <Tag color="green">子节点 {current.child_count}</Tag>
                                          <Tag color="purple">作者 {current.author_name}</Tag>
                                          {current.edited_at ? (
                                            <Tag color="orange">已编辑</Tag>
                                          ) : null}
                                        </Flex>
                                        <Descriptions bordered size="small" column={2}>
                                          <Descriptions.Item label="父节点">
                                            {current.parent_id ? `#${current.parent_id}` : "无"}
                                          </Descriptions.Item>
                                          <Descriptions.Item label="创建时间">
                                            {fmtDate(current.created_at)}
                                          </Descriptions.Item>
                                          {current.edited_at ? (
                                            <Descriptions.Item label="最近编辑" span={2}>
                                              {fmtDate(current.edited_at)}
                                            </Descriptions.Item>
                                          ) : null}
                                        </Descriptions>
                                        <div className="node-content markdown-render">
                                          <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeSanitize]}>
                                            {current.content}
                                          </ReactMarkdown>
                                        </div>
                                        {/* Edit history is collapsed by default — most users
                                            never need it, and keeping it open clutters the page. */}
                                        {revisions.length > 0 ? (
                                          <Collapse
                                            ghost
                                            size="small"
                                            items={[
                                              {
                                                key: "rev",
                                                label: `已编辑 ${revisions.length} 次（点击展开时间）`,
                                                children: (
                                                  <List
                                                    size="small"
                                                    dataSource={revisions}
                                                    renderItem={(r, idx) => (
                                                      <List.Item style={{ padding: "4px 0" }}>
                                                        <Text type="secondary" style={{ fontSize: 12 }}>
                                                          #{revisions.length - idx} {fmtDate(r.edited_at)}
                                                        </Text>
                                                      </List.Item>
                                                    )}
                                                  />
                                                )
                                              }
                                            ]}
                                          />
                                        ) : null}
                                      </Flex>
                                    ) : (
                                      <Empty description="暂无节点" />
                                    )}
                                  </Card>
                                </Col>
                              </Row>

                              <Divider titlePlacement="start">子节点分支</Divider>

                              {children.length ? (
                                <Row gutter={[16, 16]}>
                                  {children.map((item) => (
                                    <Col key={item.id} xs={24} sm={24} md={12} lg={12}>
                                      <NodeJumpCard node={item} excerpt onClick={handleJump} />
                                    </Col>
                                  ))}
                                </Row>
                              ) : (
                                <Empty description="暂无子节点" image={Empty.PRESENTED_IMAGE_SIMPLE} />
                              )}

                              <div className="load-more-wrap">
                                {page.has_more ? (
                                  <Button icon={<RightOutlined />} onClick={handleLoadMore}>
                                    加载更多子节点
                                  </Button>
                                ) : (
                                  <Text type="secondary">已展示全部子节点</Text>
                                )}
                              </div>
                            </>
                          )}
                        </>
                      )}
                    </Card>
                  </Flex>
                </Col>
              </Row>
            </>
          )}
        </Content>
      </Layout>
      <EditNodeModal
        open={editOpen}
        node={current}
        onCancel={() => setEditOpen(false)}
        onSaved={handleEditSaved}
      />
    </AntdApp>
  );
}

export default App;
