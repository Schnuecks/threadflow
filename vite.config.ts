import fs from "node:fs";
import path from "node:path";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";
import { defineConfig, type Plugin } from "vite";

/** Compressed copies next to the files, so the server only has to pick one (browsers ask for br over HTTPS only) */
const pack: Plugin = {
  name: "threadflow-pack",
  apply: "build",
  writeBundle({ dir }, bundle) {
    for (const name of Object.keys(bundle)) {
      if (!/\.(js|css|html|svg)$/.test(name)) continue;
      const file = path.join(dir!, name);
      const data = fs.readFileSync(file);
      fs.writeFileSync(`${file}.br`, brotliCompressSync(data, { params: { [constants.BROTLI_PARAM_SIZE_HINT]: data.length } }));
      fs.writeFileSync(`${file}.gz`, gzipSync(data, { level: 9 }));
    }
  },
};

export default defineConfig({
  root: "web",
  // Relative asset paths, so the page also works under a path prefix (Home Assistant ingress)
  base: "./",
  plugins: [pack],
  build: { outDir: "../dist/web", emptyOutDir: true, chunkSizeWarningLimit: 2000 },
  // `npm run dev`: the server runs on :8080, Vite serves the client with hot reload
  server: { proxy: { "/api": "http://localhost:8080" } },
});
