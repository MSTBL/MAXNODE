import { useEffect, useState } from "react";
import {
	Alert,
	Button,
	Card,
	Form,
	Input,
	List,
	Popconfirm,
	Space,
	Tag,
	Typography,
	message
} from "antd";
import { LoginOutlined, UserAddOutlined, LogoutOutlined } from "@ant-design/icons";
import {
	login as apiLogin,
	register as apiRegister,
	logout as apiLogout,
	listSessions,
	revokeSession,
	revokeAllOthers,
	getAuthRules
} from "./auth.js";

const { Title, Paragraph, Text } = Typography;

function fmt(value) {
	if (!value) return "—";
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

const ERROR_LABELS = {
	invalid_credentials: "用户名或密码错误",
	username_taken: "该用户名已被占用",
	username_invalid: "用户名格式不正确",
	username_invalid_chars: "用户名只能包含字母、数字、下划线、短横线",
	username_too_short: "用户名太短（至少 3 个字符）",
	username_too_long: "用户名太长（最多 32 个字符）",
	username_reserved: "该用户名为系统保留，不可使用",
	password_too_short: "密码太短（至少 8 个字符）",
	password_too_long: "密码太长",
	unauthorized: "请先登录"
};

function describeError(err) {
	const code = err?.message;
	return ERROR_LABELS[code] || code || "操作失败";
}

// =====================================================================
// LoginView — used for both view=login and view=register (mode prop)
// =====================================================================
export function AuthView({ mode, onSwitchMode, onSuccess, onCancel }) {
	const isRegister = mode === "register";
	const [form] = Form.useForm();
	const [submitting, setSubmitting] = useState(false);
	const [rules, setRules] = useState({ username: { minLength: 3 }, password: { minLength: 8 } });

	useEffect(() => {
		getAuthRules().then(setRules).catch(() => { });
	}, []);

	async function onFinish(values) {
		setSubmitting(true);
		try {
			const payload = isRegister
				? await apiRegister({ username: values.username.trim(), password: values.password })
				: await apiLogin({ username: values.username.trim(), password: values.password });
			message.success(isRegister ? "注册成功" : "登录成功");
			onSuccess?.(payload.user);
		} catch (err) {
			message.error(describeError(err));
		} finally {
			setSubmitting(false);
		}
	}

	return (
		<Card
			className="glass-card"
			title={isRegister ? "注册账号" : "登录"}
			extra={
				onCancel ? (
					<Button onClick={onCancel}>返回</Button>
				) : null
			}
			style={{ maxWidth: 480, margin: "32px auto" }}
		>
			<Paragraph type="secondary">
				账号用户名仅用于登录与编辑校验，<b>不会公开显示</b>。
				发帖时显示的名字（也叫「用户名」）是另一个字段，每次发布时自填即可。
			</Paragraph>
			<Form
				layout="vertical"
				form={form}
				onFinish={onFinish}
				autoComplete="on"
			>
				<Form.Item
					label="账号用户名"
					name="username"
					rules={[
						{ required: true, message: "请输入用户名" },
						{ min: rules.username?.minLength ?? 3, message: `至少 ${rules.username?.minLength ?? 3} 个字符` },
						{ max: rules.username?.maxLength ?? 32, message: `最多 ${rules.username?.maxLength ?? 32} 个字符` }
					]}
				>
					<Input placeholder="字母/数字/下划线/短横线" autoComplete="username" maxLength={64} />
				</Form.Item>
				<Form.Item
					label="密码"
					name="password"
					rules={[
						{ required: true, message: "请输入密码" },
						{ min: rules.password?.minLength ?? 8, message: `密码至少 ${rules.password?.minLength ?? 8} 个字符` }
					]}
					extra={isRegister ? `密码长度至少 ${rules.password?.minLength ?? 8} 个字符。请使用密码管理器随机生成。` : null}
				>
					<Input.Password
						placeholder="••••••••"
						autoComplete={isRegister ? "new-password" : "current-password"}
						maxLength={200}
					/>
				</Form.Item>
				<Space>
					<Button
						type="primary"
						htmlType="submit"
						icon={isRegister ? <UserAddOutlined /> : <LoginOutlined />}
						loading={submitting}
					>
						{isRegister ? "注册并登录" : "登录"}
					</Button>
					<Button type="link" onClick={() => onSwitchMode?.(isRegister ? "login" : "register")}>
						{isRegister ? "已有账号？去登录" : "还没账号？去注册"}
					</Button>
				</Space>
			</Form>
		</Card>
	);
}

// =====================================================================
// AccountView — current user info + active session list
// =====================================================================
export function AccountView({ user, onLoggedOut, onBack }) {
	const [sessions, setSessions] = useState([]);
	const [loading, setLoading] = useState(true);
	const [busy, setBusy] = useState(false);

	async function refresh() {
		setLoading(true);
		try {
			const data = await listSessions();
			setSessions(data.sessions || []);
		} catch (err) {
			message.error(describeError(err));
		} finally {
			setLoading(false);
		}
	}

	useEffect(() => {
		refresh();
	}, []);

	async function handleRevoke(id, isCurrent) {
		setBusy(true);
		try {
			await revokeSession(id);
			message.success("已撤销该会话");
			if (isCurrent) {
				// Server cleared our cookie; bubble up so the app refreshes auth state.
				onLoggedOut?.();
			} else {
				refresh();
			}
		} catch (err) {
			message.error(describeError(err));
		} finally {
			setBusy(false);
		}
	}

	async function handleRevokeOthers() {
		setBusy(true);
		try {
			const res = await revokeAllOthers();
			message.success(`已踢下其他 ${res?.removed ?? 0} 个会话`);
			refresh();
		} catch (err) {
			message.error(describeError(err));
		} finally {
			setBusy(false);
		}
	}

	async function handleLogout() {
		setBusy(true);
		try {
			await apiLogout();
			message.success("已退出登录");
			onLoggedOut?.();
		} catch (err) {
			message.error(describeError(err));
		} finally {
			setBusy(false);
		}
	}

	return (
		<Card
			className="glass-card"
			title="账号设置"
			extra={onBack ? <Button onClick={onBack}>返回</Button> : null}
			style={{ maxWidth: 720, margin: "24px auto" }}
		>
			<Title level={4} style={{ marginTop: 0 }}>当前账号</Title>
			<Paragraph>
				<Text strong>{user?.username}</Text>
				<Text type="secondary" style={{ marginLeft: 8 }}>（id #{user?.id}）</Text>
			</Paragraph>
			<Alert
				type="info"
				showIcon
				message="账号用户名是私密的，仅用于登录和编辑校验。发帖时填写的名字（公开）与此无关。"
				style={{ marginBottom: 16 }}
			/>

			<Title level={4}>登录中的设备</Title>
			<Space style={{ marginBottom: 12 }} wrap>
				<Popconfirm title="撤销其他所有会话？" onConfirm={handleRevokeOthers} disabled={busy}>
					<Button>踢下其他设备</Button>
				</Popconfirm>
				<Button danger icon={<LogoutOutlined />} onClick={handleLogout} loading={busy}>
					退出当前登录
				</Button>
			</Space>
			<List
				loading={loading}
				bordered
				dataSource={sessions}
				renderItem={(s) => (
					<List.Item
						actions={[
							<Popconfirm
								key="revoke"
								title={s.is_current ? "撤销当前会话会立即登出。继续？" : "撤销该会话？"}
								onConfirm={() => handleRevoke(s.id, s.is_current)}
								disabled={busy}
							>
								<Button size="small" danger>撤销</Button>
							</Popconfirm>
						]}
					>
						<List.Item.Meta
							title={
								<Space wrap>
									{s.is_current ? <Tag color="green">当前会话</Tag> : null}
									<Text>{s.user_agent || "未知设备"}</Text>
								</Space>
							}
							description={
								<Space direction="vertical" size={2} style={{ width: "100%" }}>
									<Text type="secondary" style={{ fontSize: 12 }}>
										IP {s.ip || "—"} · 创建于 {fmt(s.created_at)} · 最近活动 {fmt(s.last_seen_at)}
									</Text>
									<Text type="secondary" style={{ fontSize: 12 }}>
										到期 {fmt(s.expires_at)}
									</Text>
								</Space>
							}
						/>
					</List.Item>
				)}
				locale={{ emptyText: "没有任何活跃会话" }}
			/>
		</Card>
	);
}

// =====================================================================
// EditNodeModal — pre-fills title/content, calls PATCH /nodes/:id
// =====================================================================
import { Modal } from "antd";
import { patchNode } from "./api.js";
import MDEditor from "@uiw/react-md-editor";

export function EditNodeModal({ open, node, onCancel, onSaved }) {
	const [title, setTitle] = useState("");
	const [content, setContent] = useState("");
	const [saving, setSaving] = useState(false);

	useEffect(() => {
		if (open && node) {
			setTitle(node.title || "");
			setContent(node.content || "");
		}
	}, [open, node]);

	async function handleSave() {
		if (!title.trim()) {
			message.warning("标题不能为空");
			return;
		}
		if (!content.trim()) {
			message.warning("内容不能为空");
			return;
		}
		setSaving(true);
		try {
			const payload = {};
			if (title !== node.title) payload.title = title.trim();
			if (content !== node.content) payload.content = content;
			if (Object.keys(payload).length === 0) {
				message.info("没有改动");
				onCancel?.();
				return;
			}
			const res = await patchNode(node.id, payload);
			if (res?.changed === false) {
				message.info("内容没有变化");
			} else {
				message.success("已保存修改");
			}
			onSaved?.(res?.node ?? null);
		} catch (err) {
			const code = err?.message;
			if (code === "forbidden") message.error("你不是这个节点的作者");
			else if (code === "unauthorized") message.error("登录已失效，请重新登录");
			else message.error(describeError(err));
		} finally {
			setSaving(false);
		}
	}

	return (
		<Modal
			open={open}
			onCancel={onCancel}
			onOk={handleSave}
			okText="保存修改"
			cancelText="取消"
			confirmLoading={saving}
			width={760}
			title={`编辑节点 #${node?.id ?? ""}`}
			destroyOnHidden
		>
			<Form layout="vertical">
				<Form.Item label="标题" required>
					<Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} showCount />
				</Form.Item>
				<Form.Item label="内容" required>
					<div data-color-mode="light">
						<MDEditor value={content} onChange={(v) => setContent(v || "")} preview="edit" height={360} />
					</div>
				</Form.Item>
			</Form>
		</Modal>
	);
}
