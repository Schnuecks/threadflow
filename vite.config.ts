import { defineConfig } from "vite";

export default defineConfig({
  root: "web",
  build: { outDir: "../dist/web", emptyOutDir: true, chunkSizeWarningLimit: 1500 },
  // `npm run dev`: the server runs on :8080, Vite serves the client with hot reload
  server: { proxy: { "/api": "http://localhost:8080" } },
});
