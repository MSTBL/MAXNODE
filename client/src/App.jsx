import { useEffect, useRef, useState } from "react";
import {
  Alert,
  App as AntdApp,
  Breadcrumb,
  Button,
  Card,
  Col,
  Descriptions,
  Divider,
  Empty,
  Flex,
  Form,
  Input,
  InputNumber,
  Layout,
  Progress,
  Row,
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
  LeftOutlined,
  ReloadOutlined,
  RightOutlined,
  SendOutlined,
  ThunderboltOutlined
} from "@ant-design/icons";
import { createNode, getNodeView, uploadFile, fetchPreview } from "./api.js";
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
          <Tag color="gold">深度 {node.depth}</Tag>
          <Tag color="green">子节点 {node.child_count}</Tag>
          <Text type="secondary">
            <ClockCircleOutlined /> {fmtDate(node.created_at)}
          </Text>
        </Space>
        <Title level={5} style={{ margin: 0 }}>
          {node.author_name}
        </Title>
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
  const [form] = Form.useForm();
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const [currentNodeId, setCurrentNodeId] = useState(1);
  const [current, setCurrent] = useState(null);
  const [parent, setParent] = useState(null);
  const [children, setChildren] = useState([]);
  const [editorContent, setEditorContent] = useState("");
  const [linkPreviews, setLinkPreviews] = useState({});
  const previewCacheRef = useRef({});
  const [page, setPage] = useState({ limit: 20, has_more: false, next_cursor: null });
  const [cursor, setCursor] = useState(null);
  const composerRef = useRef(null);

  const pageStats = [
    { title: "当前节点", value: current?.id || 1, suffix: "号" },
    { title: "当前深度", value: current?.depth ?? 0, suffix: "层" },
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
    const params = new URLSearchParams(window.location.search);
    const initialNodeId = Number(params.get("node")) || 1;
    loadNode(initialNodeId, { pushHistory: false });

    const onPopState = () => {
      const popParams = new URLSearchParams(window.location.search);
      const popNodeId = Number(popParams.get("node")) || 1;
      loadNode(popNodeId, { pushHistory: false });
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
        content: content.trim()
      });

      message.success(`已发布节点 #${payload.node.id}`);
      await loadNode(payload.node.id);
      form.resetFields(["author_name"]);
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
    await loadNode(nodeId);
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
              <Space align="center" size={12}>
                <ThunderboltOutlined style={{ fontSize: 22 }} />
                <div>
                  <Title level={2} style={{ margin: 0, color: "#fff" }}>
                    Tree Forum
                  </Title>
                  <Text style={{ color: "rgba(255,255,255,0.78)" }}>
                    Ant Design 产品化版本 · 一棵树的讨论空间
                  </Text>
                </div>
              </Space>
            </div>
            <Space wrap>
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
            </Space>
          </Header>

          <Content className="app-content">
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
                      label="用户名"
                      name="author_name"
                      rules={[{ required: true, message: "请输入用户名" }]}
                    >
                      <Input placeholder="输入用户名" maxLength={64} />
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
                </Card>
              </Col>

              <Col xs={24}>
                <Flex vertical gap={16} style={{ width: "100%" }}>
                  <Card className="glass-card product-panel" title="节点页面" extra={<Tag color="blue">当前节点 #{current?.id || 1}</Tag>}>
                    {error ? (
                      <Alert type="error" showIcon title={error} style={{ marginBottom: 16 }} />
                    ) : null}

                    <Breadcrumb
                      items={[
                        { title: <span className="crumb-link" onClick={() => handleJump(1)}>根节点</span> },
                        current?.parent_id
                          ? { title: <span className="crumb-link" onClick={() => handleJump(current.parent_id)}>父节点 #{current.parent_id}</span> }
                          : { title: "根节点自身" },
                        { title: `当前节点 #${current?.id || 1}` }
                      ]}
                      style={{ marginBottom: 16 }}
                    />

                    {loading && !current ? (
                      <div className="loading-wrap">
                        <Spin size="large" />
                      </div>
                    ) : (
                      <>
                        <Card className="node-path-card" bordered={false}>
                          <Flex justify="space-between" align="center" wrap gap={12}>
                            <Space direction="vertical" size={2}>
                              <Text type="secondary">当前位置</Text>
                              <Title level={4} style={{ margin: 0 }}>
                                #{current?.id || 1} · {current?.author_name || "root-author"}
                              </Title>
                            </Space>
                            <Space wrap>
                              <Tag color="blue">root_id {current?.root_id || 1}</Tag>
                              <Tag color="gold">depth {current?.depth ?? 0}</Tag>
                              <Tag color="green">children {current?.child_count ?? 0}</Tag>
                            </Space>
                          </Flex>
                          <Progress
                            percent={Math.min(100, ((current?.depth ?? 0) + 1) * 10)}
                            showInfo={false}
                            strokeColor={{ from: "#214f7a", to: "#7da1c7" }}
                            style={{ marginTop: 16 }}
                          />
                        </Card>

                        <Row gutter={[16, 16]}>
                          <Col xs={24} lg={10}>
                            <Card
                              title={<Space><LeftOutlined /> 父节点</Space>}
                              className="node-section-card"
                              styles={{ body: { paddingTop: 12 } }}
                            >
                              <NodeJumpCard
                                node={parent}
                                excerpt
                                onClick={handleJump}
                                emptyText="这是根节点，没有父节点"
                              />
                            </Card>
                          </Col>

                          <Col xs={24} lg={14}>
                            <Card title="当前节点" className="node-section-card" styles={{ body: { paddingTop: 12 } }}>
                              {current ? (
                                <Flex vertical gap={12} style={{ width: "100%" }}>
                                  <Flex wrap gap={8}>
                                    <Tag color="blue">ID #{current.id}</Tag>
                                    <Tag color="gold">深度 {current.depth}</Tag>
                                    <Tag color="green">子节点 {current.child_count}</Tag>
                                    <Tag color="purple">作者 {current.author_name}</Tag>
                                  </Flex>
                                  <Descriptions bordered size="small" column={2}>
                                    <Descriptions.Item label="父节点">
                                      {current.parent_id ? `#${current.parent_id}` : "无"}
                                    </Descriptions.Item>
                                    <Descriptions.Item label="创建时间">
                                      {fmtDate(current.created_at)}
                                    </Descriptions.Item>
                                  </Descriptions>
                                  <div className="node-content markdown-render">
                                    <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeSanitize]}>
                                      {current.content}
                                    </ReactMarkdown>
                                  </div>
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
                  </Card>
                </Flex>
              </Col>
            </Row>
          </Content>
        </Layout>
    </AntdApp>
  );
}

export default App;
