import React from "react";
import ReactDOM from "react-dom/client";
import { ConfigProvider, theme } from "antd";
import "antd/dist/reset.css";
import "./styles.css";
import App from "./App.jsx";

ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <ConfigProvider
      theme={{
        algorithm: theme.defaultAlgorithm,
        token: {
          colorPrimary: "#214f7a",
          colorInfo: "#214f7a",
          colorSuccess: "#2f7a4b",
          colorWarning: "#b46b2f",
          colorError: "#b43f2f",
          borderRadius: 12,
          fontFamily:
            'Inter, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
          colorBgLayout: "#f4f1ea",
          colorBgContainer: "rgba(255, 250, 240, 0.94)",
          colorBorderSecondary: "#d9ccb9"
        }
      }}
    >
      <App />
    </ConfigProvider>
  </React.StrictMode>
);
