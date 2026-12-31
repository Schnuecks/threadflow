// ThreadFlow server: serves the web client and streams the mesh graph to it.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { Collector } from "./collector.ts";
import { History } from "./history.ts";
import { Spectrum } from "./spectrum.ts";
import { channelsFromEnv, HomeAssistant, Notifier } from "./integrations.ts";
import { HaNames } from "./hanames.ts";
import { Firmware } from "./firmware.ts";
import { RadioFirmware } from "./radio.ts";
import type { HealthReport } from "../shared/graph.ts";
import { ActionError, Actions, type ActionRequest } from "./actions.ts";
import { buildNetwork, decodeDataset } from "./network.ts";
import { otbrActiveDataset } from "./otbr.ts";
import { applyAddonOptions, isAddon } from "./addon.ts";
import { allowedHosts, encodingFor, requestUrl, trustedHost } from "./web.ts";

const env = process.env;
const log = (...args: unknown[]) => console.log(new Date().toISOString(), ...args);
// As a Home Assistant add-on, the options from the add-on page fill in the environment
applyAddonOptions(env, log);

const PORT = Number(env.PORT ?? 8080);
// The app in Home Assistant is only reachable through its login, under whatever address that has
const ALLOWED_HOSTS = isAddon(env) ? ["*"] : allowedHosts(env.ALLOWED_HOSTS, env.PUBLIC_URL);
const WEB_DIR = path.resolve(env.WEB_DIR ?? path.join(import.meta.dirname, "../../dist/web"));

// Version, repository and license for "About", straight from package.json
const pkg = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "../../package.json"), "utf8"));
const about = {
  name: "ThreadFlow",
  version: String(pkg.version),
  repository: String(pkg.repository?.url ?? pkg.homepage ?? "").replace(/^git\+/, "").replace(/\.git$/, ""),
  license: String(pkg.license ?? ""),
};

const history = new History(env.DATA_DIR ?? "/data");
// energy scans written by tools/otbr-spectrum.sh (optional)
const spectrum = new Spectrum(history.db, env.SPECTRUM_FILE ?? path.join(env.DATA_DIR ?? "/data", "spectrum.jsonl"));
const ingestSpectrum = () => {
  try {
    spectrum.ingest();
    spectrum.prune(Date.now() - 14 * 24 * 3600_000);
  } catch (e) {
    log(`Spectrum: ${(e as Error).message}`);
  }
};
ingestSpectrum();
const spectrumTimer = setInterval(ingestSpectrum, 60_000);
// Device names and rooms from Home Assistant, optional
const haNames = HaNames.fromEnv(env, log);
// Firmware updates from the Matter DCL (FIRMWARE_CHECK=false turns off online lookups, FIRMWARE_BETA=false the test net)
const firmware = Firmware.fromEnv(env, log);
// Border router software and radio firmware, from tools/otbr-info.sh on the host
const radio = new RadioFirmware(
  env.OTBR_INFO_FILE || path.join(env.DATA_DIR ?? "/data", "otbr-info.json"),
  log,
  env.FIRMWARE_CHECK !== "false",
);
const collector = new Collector({
  matterUrl: env.MATTER_SERVER_URL || undefined,
  otbrUrl: env.OTBR_URL || undefined,
  diagRefresh: Number(env.DIAG_REFRESH_SECONDS ?? 300) * 1000,
  poll: 60_000,
  actions: env.READ_ONLY !== "true",
  history,
  spectrum: (allowed, current) => spectrum.summary(Date.now() - 24 * 3600_000, allowed, current),
  firmware,
  radio,
  deviceName: haNames ? (id) => haNames.get(id, collector.serverInfo?.compressed_fabric_id) : undefined,
  entityNodes: haNames ? () => haNames.entityNodes(collector.serverInfo?.compressed_fabric_id) : undefined,
  log,
});
if (firmware) firmware.onChange = () => collector.rebuild();
if (radio) radio.onChange = () => collector.rebuild();
if (haNames) {
  haNames.onChange = () => collector.rebuild();
  haNames.start();
}
const actions = new Actions(collector, log);

// Home Assistant via MQTT discovery and notifications, both optional
const homeAssistant = HomeAssistant.fromEnv(env, about.version, log);
homeAssistant?.start();
const notifier = new Notifier(channelsFromEnv(env), { level: env.NOTIFY_LEVEL, lang: env.THREADFLOW_LANG, log });
if (notifier.active) log(`Notifications for ${env.NOTIFY_LEVEL === "critical" ? "critical" : "warning and critical"} findings`);
collector.subscribe((type, data) => {
  if (type !== "health") return;
  homeAssistant?.update(collector.graph, data as HealthReport);
  if (notifier.active) notifier.update(data as HealthReport);
});

// AUTO_REVIVE=true: re-interview devices the doctor finds hanging, at most once an hour each
const AUTO_REVIVE = env.AUTO_REVIVE === "true";
const revived = new Map<number, number>();
collector.subscribe((type, data) => {
  if (type !== "health" || !AUTO_REVIVE || !collector.status.actions) return;
  for (const f of (data as { findings: { code: string; action?: { type: string; matterNodeId: number } }[] }).findings) {
    if (f.code !== "matter_stuck" || f.action?.type !== "interview") continue;
    const id = f.action.matterNodeId;
    if (Date.now() - (revived.get(id) ?? 0) < 3600_000) continue;
    revived.set(id, Date.now());
    log(`Auto revive: re-interviewing node ${id}`);
    void actions.run({ action: "interview", nodeId: id }).catch((e) => log(`Auto revive of node ${id}: ${(e as Error).message}`));
  }
});

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
};

/** Compressed copies made by the build (vite.config.ts) */
const PACKED = { br: ".br", gzip: ".gz" };

function json(res: http.ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  // Fabric and node ids can exceed 2^53 and arrive as BigInt
  res.end(JSON.stringify(data, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
}

function safeDecode(s: string): string | undefined {
  try {
    return decodeURIComponent(s);
  } catch {
    return undefined;
  }
}

function serveStatic(req: http.IncomingMessage, res: http.ServerResponse, urlPath: string): void {
  const decoded = safeDecode(urlPath);
  if (decoded === undefined) return json(res, 400, { error: "invalid URL encoding" });
  let file = path.join(WEB_DIR, path.normalize(decoded).replace(/^(\.\.[/\\])+/, ""));
  if (file !== WEB_DIR && !file.startsWith(WEB_DIR + path.sep)) return json(res, 404, { error: "not found" });
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(WEB_DIR, "index.html");
  if (!fs.existsSync(file)) {
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Web client not built. Run `npm run build`.\n");
    return;
  }
  const ext = path.extname(file);
  const encoding = encodingFor(req.headers["accept-encoding"]).find((e) => fs.existsSync(file + PACKED[e]));
  if (encoding) file += PACKED[encoding];
  res.writeHead(200, {
    "Content-Type": TYPES[ext] ?? "application/octet-stream",
    "Content-Length": fs.statSync(file).size,
    Vary: "Accept-Encoding",
    ...(encoding ? { "Content-Encoding": encoding } : {}),
    // Vite puts a content hash into asset names
    "Cache-Control": file.includes(`${path.sep}assets${path.sep}`) ? "public, max-age=31536000, immutable" : "no-cache",
  });
  if (req.method === "HEAD") return void res.end();
  // the headers are out already: all that is left is to end the response
  fs.createReadStream(file)
    .on("error", () => res.destroy())
    .pipe(res);
}

const refusedHosts = new Set<string>();

/** The API only answers under a name that is really this server's, see trustedHost(). Answers the
 *  request if it is refused. */
function underOwnName(req: http.IncomingMessage, res: http.ServerResponse): boolean {
  if (trustedHost(req.headers.host, ALLOWED_HOSTS)) return true;
  const host = JSON.stringify(req.headers.host);
  // an open page keeps trying: one line per name is enough
  if (!refusedHosts.has(host) && refusedHosts.size < 100) {
    refusedHosts.add(host);
    log(`Refused requests under the name ${host}: not in ALLOWED_HOSTS`);
  }
  json(res, 403, { error: "ThreadFlow does not answer under this address; add its host name to ALLOWED_HOSTS", reason: "host-not-allowed" });
  return false;
}

/** Only same-origin JSON requests may change something: a foreign page can neither send the
 *  content type without a preflight nor fake the Origin header. Answers the request if it is refused. */
function fromOwnPage(req: http.IncomingMessage, res: http.ServerResponse): boolean {
  if (sameOrigin(req)) return true;
  json(res, 403, { error: "cross-origin request refused" });
  return false;
}

function sameOrigin(req: http.IncomingMessage) {
  if (!String(req.headers["content-type"] ?? "").startsWith("application/json")) return false;
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

function canWrite(req: http.IncomingMessage, res: http.ServerResponse): boolean {
  if (!collector.status.actions) {
    json(res, 403, { error: "actions are disabled (READ_ONLY)" });
    return false;
  }
  return fromOwnPage(req, res);
}

function readJson(req: http.IncomingMessage, limit = 4096): Promise<any> {
  return new Promise((resolve, reject) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => {
      body += chunk;
      if (body.length > limit) {
        reject(new ActionError("request too large", 413));
        req.destroy();
      }
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(body || "{}"));
      } catch {
        reject(new ActionError("invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

async function postAction(req: http.IncomingMessage, res: http.ServerResponse) {
  if (!canWrite(req, res)) return;
  try {
    const body = await readJson(req);
    const request: ActionRequest = {
      action: body.action,
      nodeId: Number(body.nodeId),
      label: body.label,
      seconds: body.seconds,
      fabricIndex: body.fabricIndex,
      confirm: body.confirm,
      code: body.code,
    };
    const { record, data } = await actions.run(request);
    json(res, record.ok ? 200 : 502, data ? { ...record, window: data } : record);
  } catch (e) {
    json(res, e instanceof ActionError ? e.status : 500, { error: (e as Error).message, reason: (e as ActionError).reason });
  }
}

async function getNetwork(res: http.ServerResponse) {
  if (collector.network?.dataset) return json(res, 200, collector.network);
  const sources = collector.networkSources;
  let dataset;
  const otbr = collector.borderRouterUrl;
  if (otbr) {
    try {
      dataset = decodeDataset(await otbrActiveDataset(otbr));
    } catch {
      // the overview works without it
    }
  }
  json(res, 200, buildNetwork({ ...sources, dataset }));
}

let lastRefresh = 0;
async function postRefresh(req: http.IncomingMessage, res: http.ServerResponse) {
  if (!canWrite(req, res)) return;
  // A fresh query sends diagnostics requests to every router; once a minute is plenty
  if (Date.now() - lastRefresh < 60_000) return json(res, 429, { error: "refreshed less than a minute ago" });
  lastRefresh = Date.now();
  await collector.refreshNow();
  json(res, 200, { ok: true });
}

async function postDismiss(req: http.IncomingMessage, res: http.ServerResponse) {
  if (!canWrite(req, res)) return;
  try {
    const key = String((await readJson(req)).key ?? "");
    if (!key) return json(res, 400, { error: "which finding?" });
    collector.dismiss(key, req.method === "POST");
    json(res, 200, { ok: true });
  } catch (e) {
    json(res, 400, { error: (e as Error).message });
  }
}

async function postKnown(req: http.IncomingMessage, res: http.ServerResponse, id: string) {
  if (!canWrite(req, res)) return;
  try {
    const body = req.method === "POST" ? await readJson(req) : {};
    const reason = String(body.reason ?? "").trim();
    if (req.method === "POST" && !reason) return json(res, 400, { error: "a known problem needs a reason" });
    const days = Number(body.days);
    const until = days > 0 ? Date.now() + Math.min(days, 365) * 24 * HOUR : undefined;
    if (!collector.markKnown(id, reason, until)) return json(res, 404, { error: "no such device" });
    json(res, 200, { ok: true });
  } catch (e) {
    json(res, 400, { error: (e as Error).message });
  }
}

async function postParseCode(req: http.IncomingMessage, res: http.ServerResponse) {
  if (!fromOwnPage(req, res)) return;
  try {
    const body = await readJson(req);
    json(res, 200, await actions.parseCode(body.code));
  } catch (e) {
    json(res, e instanceof ActionError ? e.status : 500, { error: (e as Error).message, reason: (e as ActionError).reason });
  }
}

const HOUR = 3600_000;
const clampHours = (v: string | null, def: number) => Math.min(14 * 24, Math.max(1, Number(v) || def));

async function postMarker(req: http.IncomingMessage, res: http.ServerResponse) {
  if (!canWrite(req, res)) return;
  try {
    const body = await readJson(req);
    const label = String(body.label ?? "").trim();
    if (!label) return json(res, 400, { error: "the marker needs a label" });
    const at = Number(body.at) || Date.now();
    if (at > Date.now() + 60_000) return json(res, 400, { error: "markers cannot lie in the future" });
    const m = history.addMarker(label, at);
    collector.emit("markers", history.markers(Date.now() - 14 * 24 * HOUR));
    json(res, 200, m);
  } catch (e) {
    json(res, e instanceof ActionError ? e.status : 500, { error: (e as Error).message });
  }
}

async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const url = requestUrl(req.url);
  if (!url) return json(res, 400, { error: "invalid URL" });
  const api = url.pathname.startsWith("/api/");
  // the page itself still loads and says what to do
  if (api && !underOwnName(req, res)) return;
  if (url.pathname === "/api/markers" && req.method === "POST") return postMarker(req, res);
  const delMarker = /^\/api\/markers\/(\d+)$/.exec(url.pathname);
  if (delMarker && req.method === "DELETE") {
    if (!canWrite(req, res)) return;
    const ok = history.deleteMarker(Number(delMarker[1]));
    collector.emit("markers", history.markers(Date.now() - 14 * 24 * HOUR));
    return json(res, ok ? 200 : 404, { ok });
  }
  if (url.pathname === "/api/actions" && req.method === "POST") return postAction(req, res);
  if (url.pathname === "/api/parse-code" && req.method === "POST") return postParseCode(req, res);
  if (url.pathname === "/api/commission/check") return json(res, 200, collector.commissionChecks());
  if (url.pathname === "/api/commission/attempts") return json(res, 200, history.commissionAttempts());
  if (url.pathname === "/api/refresh" && req.method === "POST") return postRefresh(req, res);
  if (url.pathname === "/api/dismiss" && (req.method === "POST" || req.method === "DELETE")) return postDismiss(req, res);
  const replacement = /^\/api\/replacements\/([^/]+)$/.exec(url.pathname);
  if (replacement && req.method === "DELETE") {
    if (!canWrite(req, res)) return;
    const id = safeDecode(replacement[1]);
    if (id === undefined) return json(res, 400, { error: "invalid URL encoding" });
    if (!collector.undoReplacement(id)) return json(res, 404, { error: "no such replacement" });
    return json(res, 200, { ok: true });
  }
  const known = /^\/api\/known\/([^/]+)$/.exec(url.pathname);
  if (known && (req.method === "POST" || req.method === "DELETE")) {
    const id = safeDecode(known[1]);
    if (id === undefined) return json(res, 400, { error: "invalid URL encoding" });
    return postKnown(req, res, id);
  }
  if (url.pathname === "/api/health/acknowledge" && (req.method === "POST" || req.method === "DELETE")) {
    if (!canWrite(req, res)) return;
    const at = req.method === "POST" ? Date.now() : undefined;
    collector.acknowledge(at);
    // a marker, so the state before and after can be compared later
    if (at) collector.emit("markers", (history.addMarker(env.THREADFLOW_LANG === "de" ? "Diagnose bestätigt" : "Findings acknowledged", at, true), history.markers(Date.now() - 14 * 24 * HOUR)));
    return json(res, 200, { acknowledgedAt: at ?? null });
  }
  // HEAD gets the same answer, without the content
  if (req.method !== "GET" && req.method !== "HEAD") return json(res, 405, { error: "method not allowed" });
  const deviceHistory = /^\/api\/history\/device\/([^/]+)$/.exec(url.pathname);
  if (deviceHistory) {
    const id = safeDecode(deviceHistory[1]);
    if (id === undefined) return json(res, 400, { error: "invalid URL encoding" });
    const hours = clampHours(url.searchParams.get("hours"), 24);
    return json(res, 200, history.deviceHistory(id, Date.now() - hours * HOUR));
  }
  const compare = /^\/api\/compare\/(\d+)$/.exec(url.pathname);
  if (compare) {
    const m = history.markers().find((x) => x.id === Number(compare[1]));
    if (!m) return json(res, 404, { error: "unknown marker" });
    return json(res, 200, { marker: m, ...history.compare(m.at, clampHours(url.searchParams.get("hours"), 3) * HOUR) });
  }
  const fabrics = /^\/api\/nodes\/(\d+)\/fabrics$/.exec(url.pathname);
  if (fabrics)
    return actions.fabrics(Number(fabrics[1])).then(
      (list) => json(res, 200, list),
      (e) => json(res, e instanceof ActionError ? e.status : 502, { error: (e as Error).message }),
    );
  switch (url.pathname) {
    case "/api/graph":
      return json(res, 200, collector.graph);
    case "/api/status":
      return json(res, 200, collector.status);
    case "/api/about":
      return json(res, 200, about);
    case "/api/actions":
      return json(res, 200, actions.log);
    case "/api/spectrum": {
      const ds = collector.network?.dataset;
      return json(res, 200, { ...spectrum.summary(Date.now() - clampHours(url.searchParams.get("hours"), 24) * HOUR, ds?.channelMask, ds?.channel), available: spectrum.available });
    }
    case "/api/markers":
      return json(res, 200, history.markers(Date.now() - clampHours(url.searchParams.get("hours"), 14 * 24) * HOUR));
    case "/api/health":
      return json(res, 200, collector.health ?? null);
    case "/api/network":
      return getNetwork(res);
    case "/api/events": {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
      if (req.method === "HEAD") return void res.end();
      const send = (type: string, data: unknown) => res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
      send("status", collector.status);
      send("graph", collector.graph);
      send("actions", actions.log);
      if (collector.health) send("health", collector.health);
      send("markers", history.markers(Date.now() - 14 * 24 * HOUR));
      const off = collector.subscribe(send);
      // an event rather than a comment: the page notices when it stops coming
      const ping = setInterval(() => send("ping", {}), 25_000);
      req.on("close", () => (off(), clearInterval(ping)));
      return;
    }
    case "/healthz":
      return json(res, 200, { ok: true });
    default:
      if (api) return json(res, 404, { error: "not found" });
      return serveStatic(req, res, url.pathname);
  }
}

// One request that fails must not take the server down with it
const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    log(`${req.method} ${req.url}: ${(e as Error).message}`);
    if (res.headersSent) res.destroy();
    else json(res, 500, { error: "internal error" });
  });
});

server.listen(PORT, () => {
  log(`ThreadFlow listening on :${PORT}`);
  collector.start();
});

for (const sig of ["SIGTERM", "SIGINT"] as const)
  process.on(sig, () => {
    clearInterval(spectrumTimer);
    collector.stop();
    homeAssistant?.stop();
    history.close();
    server.close();
    process.exit(0);
  });
