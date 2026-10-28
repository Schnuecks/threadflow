// ThreadFlow server: serves the web client and streams the mesh graph to it.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { Collector } from "./collector.ts";

const env = process.env;
const PORT = Number(env.PORT ?? 8080);
const WEB_DIR = path.resolve(env.WEB_DIR ?? path.join(import.meta.dirname, "../../dist/web"));

const log = (...args: unknown[]) => console.log(new Date().toISOString(), ...args);

const collector = new Collector({
  matterUrl: env.MATTER_SERVER_URL || undefined,
  otbrUrl: env.OTBR_URL || undefined,
  diagRefresh: Number(env.DIAG_REFRESH_SECONDS ?? 300) * 1000,
  poll: 60_000,
  log,
});

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
};

function json(res: http.ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(data));
}

function serveStatic(res: http.ServerResponse, urlPath: string) {
  let file = path.join(WEB_DIR, path.normalize(decodeURIComponent(urlPath)).replace(/^(\.\.[/\\])+/, ""));
  if (!file.startsWith(WEB_DIR)) return json(res, 404, { error: "not found" });
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(WEB_DIR, "index.html");
  if (!fs.existsSync(file)) {
    res.writeHead(404, { "Content-Type": "text/plain" });
    return res.end("Web client not built. Run `npm run build`.\n");
  }
  const ext = path.extname(file);
  res.writeHead(200, {
    "Content-Type": TYPES[ext] ?? "application/octet-stream",
    // Vite puts a content hash into asset names
    "Cache-Control": file.includes(`${path.sep}assets${path.sep}`) ? "public, max-age=31536000, immutable" : "no-cache",
  });
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (req.method !== "GET") return json(res, 405, { error: "method not allowed" });
  switch (url.pathname) {
    case "/api/graph":
      return json(res, 200, collector.graph);
    case "/api/status":
      return json(res, 200, collector.status);
    case "/api/events": {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
      const send = (type: string, data: unknown) => res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
      send("status", collector.status);
      send("graph", collector.graph);
      const off = collector.subscribe(send);
      const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
      req.on("close", () => (off(), clearInterval(ping)));
      return;
    }
    case "/healthz":
      return json(res, 200, { ok: true });
    default:
      return serveStatic(res, url.pathname);
  }
});

server.listen(PORT, () => {
  log(`ThreadFlow listening on :${PORT}`);
  collector.start();
});

for (const sig of ["SIGTERM", "SIGINT"] as const)
  process.on(sig, () => {
    collector.stop();
    server.close();
    process.exit(0);
  });
