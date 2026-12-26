import path from "path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

// https://vite.dev/config/
export default defineConfig({
  base: "/",
  plugins: [react(), tailwindcss()],
  build: {
    outDir: path.resolve(__dirname, "../../dist/frontend"),
    assetsDir: "dashboard-assets",
    emptyOutDir: true,
  },
  server: {
    host: "0.0.0.0",
    port: 5173,
    proxy: {
      "/__console": {
        target: "http://127.0.0.1:3300",
        changeOrigin: true,
      },
      "/__debug": {
        target: "http://127.0.0.1:3300",
        changeOrigin: true,
      },
      "/api/v1": {
        target: "http://127.0.0.1:3300",
        changeOrigin: true,
      },
      "/openapi.json": {
        target: "http://127.0.0.1:3300",
        changeOrigin: true,
      },
      "/llms.txt": {
        target: "http://127.0.0.1:3300",
        changeOrigin: true,
      },
      "/mcp": {
        target: "http://127.0.0.1:3300",
        changeOrigin: true,
      },
    },
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
})
