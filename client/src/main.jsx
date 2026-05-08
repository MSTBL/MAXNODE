import React from "react";
import ReactDOM from "react-dom/client";
import { ConfigProvider, theme } from "antd";
import "antd/dist/reset.css";
import "./styles.css";
import App from "./App.jsx";
import { CurrentUserProvider } from "./useCurrentUser.jsx";

// 设计令牌：所有 antd 组件读这里；自定义 CSS 在 styles.css 里读对应的 --tf-* 变量。
// 改色只需要改这两个地方，其余组件会跟着走。
const PRIMARY = "#214f7a";
const PRIMARY_DEEP = "#163959";

ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <ConfigProvider
      theme={{
        algorithm: theme.defaultAlgorithm,
        token: {
          colorPrimary: PRIMARY,
          colorInfo: PRIMARY,
          colorSuccess: "#2f7a4b",
          colorWarning: "#b46b2f",
          colorError: "#b43f2f",
          colorLink: PRIMARY_DEEP,
          colorLinkHover: PRIMARY,
          borderRadius: 14,
          borderRadiusLG: 18,
          borderRadiusSM: 8,
          fontFamily:
            'Inter, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif',
          fontSize: 14,
          colorBgLayout: "#f4f1ea",
          colorBgContainer: "rgba(255, 251, 243, 0.96)",
          colorBgElevated: "rgba(255, 252, 246, 0.98)",
          colorBorderSecondary: "#e3d8c4",
          // 阴影更柔，统一所有 antd 浮层观感
          boxShadow:
            "0 6px 18px rgba(31, 58, 90, 0.08), 0 2px 6px rgba(31, 58, 90, 0.05)",
          boxShadowSecondary:
            "0 12px 32px rgba(31, 58, 90, 0.10), 0 4px 12px rgba(31, 58, 90, 0.06)",
          controlHeight: 34,
          wireframe: false
        },
        components: {
          Layout: {
            headerBg: "transparent",
            bodyBg: "transparent"
          },
          Card: {
            // 让 Card 默认更轻盈，重的视觉留给 .glass-card
            borderRadiusLG: 18,
            paddingLG: 24
          },
          Tag: {
            borderRadiusSM: 999
          },
          Button: {
            borderRadius: 10,
            controlHeight: 34,
            fontWeight: 500
          },
          Statistic: {
            titleFontSize: 13,
            contentFontSize: 22
          },
          Breadcrumb: {
            itemColor: "rgba(29, 27, 22, 0.55)",
            linkColor: PRIMARY,
            linkHoverColor: PRIMARY_DEEP,
            lastItemColor: "#1d1b16",
            separatorColor: "rgba(29, 27, 22, 0.35)"
          }
        }
      }}
    >
      <CurrentUserProvider>
        <App />
      </CurrentUserProvider>
    </ConfigProvider>
  </React.StrictMode>
);
