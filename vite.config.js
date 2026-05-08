import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  root: "client",
  plugins: [react()],
  server: {
    host: "0.0.0.0",
    port: 5173,
    strictPort: true,
    hmr: {
      host: "127.0.0.1",
      protocol: "ws",
      clientPort: 5173
    },
    proxy: {
      "/nodes": "http://127.0.0.1:3000",
      "/health": "http://127.0.0.1:3000",
      "/upload": "http://127.0.0.1:3000",
      "/preview": "http://127.0.0.1:3000",
      "/uploads": "http://127.0.0.1:3000",
      "/auth": "http://127.0.0.1:3000"
    }
  },
  build: {
    outDir: "../dist",
    emptyOutDir: true
  }
});
