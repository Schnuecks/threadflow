import { defineConfig } from "vite";

export default defineConfig({
  root: "web",
  // Relative asset paths, so the page also works under a path prefix (Home Assistant ingress)
  base: "./",
  build: { outDir: "../dist/web", emptyOutDir: true, chunkSizeWarningLimit: 2000 },
  // `npm run dev`: the server runs on :8080, Vite serves the client with hot reload
  server: { proxy: { "/api": "http://localhost:8080" } },
});
