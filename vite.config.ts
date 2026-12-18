import { defineConfig } from "vite";

// Dev server only (npm run dev:ui). The production path serves the built UI
// from the companion's own Node server (see src/server/main.ts).
// Upstream-Proxy für die Stock-Expert-Map im Dev-Modus gleichnamig spiegeln.
export default defineConfig({
  build: { outDir: "dist", emptyOutDir: true },
  server: {
    port: 5173,
    proxy: {
      "/api": "http://127.0.0.1:8080",
      "/expert-map": "http://127.0.0.1:8080",
      "/v1/expert-map": "http://127.0.0.1:8080",
    },
  },
});
