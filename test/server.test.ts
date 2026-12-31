import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { allowedHosts, encodingFor, requestUrl, trustedHost } from "../src/server/web.ts";

const main = path.join(import.meta.dirname, "../src/server/main.ts");

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });

/** Start the real server without a Matter server and run `fn` against it */
export async function withServer(fn: (port: number) => Promise<void>, env: Record<string, string> = {}) {
  const port = await freePort();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tf-server-"));
  const child = spawn(process.execPath, [main], {
    env: { PATH: process.env.PATH, PORT: String(port), DATA_DIR: dir, MATTER_SERVER_URL: "ws://127.0.0.1:1/ws", OTBR_URL: "http://127.0.0.1:1", FIRMWARE_CHECK: "false", ...env },
    stdio: "ignore",
  });
  const gone = new Promise((r) => child.once("exit", r));
  try {
    for (let i = 0; ; i++) {
      const up = await fetch(`http://127.0.0.1:${port}/healthz`).then((r) => r.ok, () => false);
      if (up) break;
      if (i > 100) throw new Error("the server did not start");
      await new Promise((r) => setTimeout(r, 100));
    }
    await fn(port);
  } finally {
    child.kill();
    await gone;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Send a request exactly as written; fetch() would tidy it up */
const raw = (port: number, text: string) =>
  new Promise<string>((resolve, reject) => {
    let out = "";
    const s = net.connect(port, "127.0.0.1", () => s.write(text));
    s.on("data", (d) => (out += d));
    s.on("end", () => resolve(out));
    s.on("error", reject);
  });

test("only real paths are accepted as a request URL", () => {
  assert.equal(requestUrl("/api/graph?x=1")?.pathname, "/api/graph");
  assert.equal(requestUrl(undefined)?.pathname, "/");
  for (const bad of ["//", "//evil.example/api/graph", "/\\evil.example", "http://[", "http://evil.example/"]) assert.equal(requestUrl(bad), undefined, bad);
});

test("an odd request line is refused and the server keeps running", async () => {
  await withServer(async (port) => {
    for (const target of ["//", "/%E0%A4%A", "//evil.example/api/graph"])
      assert.match(await raw(port, `GET ${target} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`), /^HTTP\/1\.1 400 /, target);
    assert.equal((await fetch(`http://127.0.0.1:${port}/healthz`)).status, 200);
  });
});

/** A request with headers that fetch() would not let through */
const ask = (port: number, method: string, url: string, headers: Record<string, string> = {}, body = "") =>
  new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
    const req = http.request({ port, host: "127.0.0.1", method, path: url, headers }, (res) => {
      const parts: Buffer[] = [];
      res.on("data", (d) => parts.push(d));
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(parts) }));
    });
    req.on("error", reject);
    req.end(body);
  });

test("addresses that only exist at home are trusted, and listed ones", () => {
  for (const host of [undefined, "192.168.1.10:8080", "[fd00::1]:8080", "[::1]", "localhost:8080", "threadflow", "Pi.Local", "flow.home.lan", "tf.home.arpa:443", "tf.fritz.box", "threadflow.internal."])
    assert.equal(trustedHost(host), true, String(host));
  for (const host of ["evil.example", "evil.example:8080", "192.168.1.10.evil.example", "lan.evil.example", "evil-lan.example", "notlocal.example"])
    assert.equal(trustedHost(host), false, host);

  const allowed = allowedHosts("Flow.example.com, other.example.com", "https://public.example.com:8443/tf");
  assert.deepEqual(allowed, ["flow.example.com", "other.example.com", "public.example.com"]);
  assert.equal(trustedHost("flow.example.com:443", allowed), true);
  assert.equal(trustedHost("sub.flow.example.com", allowed), false);
  assert.equal(trustedHost("evil.example", allowedHosts("*", undefined)), true);
  assert.deepEqual(allowedHosts(undefined, "no address"), []);
});

test("a foreign name pointing at the server can neither look nor change anything", async () => {
  const post = (port: number, host: string) =>
    ask(port, "POST", "/api/markers", { Host: host, Origin: `http://${host}`, "Content-Type": "application/json" }, JSON.stringify({ label: "x" }));
  await withServer(
    async (port) => {
      const refused = await post(port, "evil.example");
      assert.equal(refused.status, 403);
      assert.equal(JSON.parse(String(refused.body)).reason, "host-not-allowed");
      for (const url of ["/api/graph", "/api/events", "/api/network", "/api/nodes/1/fabrics", "/x/../api/graph"]) {
        const read = await ask(port, "GET", url, { Host: "evil.example" });
        assert.equal(read.status, 403, url);
        assert.equal(JSON.parse(String(read.body)).reason, "host-not-allowed", url);
      }
      // health checks may come under any name
      assert.equal((await ask(port, "GET", "/healthz", { Host: "evil.example" })).status, 200);
      for (const host of ["flow.example.com", `127.0.0.1:${port}`]) {
        assert.equal((await ask(port, "GET", "/api/graph", { Host: host })).status, 200, host);
        assert.equal((await post(port, host)).status, 200, host);
      }
    },
    { ALLOWED_HOSTS: "flow.example.com" },
  );
});

test("an unknown API path is no page", async () => {
  await withServer(async (port) => {
    const res = await ask(port, "GET", "/api/nothing");
    assert.equal(res.status, 404);
    assert.equal(res.headers["content-type"], "application/json");
  });
});

test("the best encoding the browser takes comes first", () => {
  assert.deepEqual(encodingFor("gzip, deflate, br, zstd"), ["br", "gzip"]);
  assert.deepEqual(encodingFor("gzip, deflate"), ["gzip"]);
  assert.deepEqual(encodingFor("br;q=0, gzip ; q=0.5"), ["gzip"]);
  assert.deepEqual(encodingFor(undefined), []);
});

const built = fs.existsSync(path.join(import.meta.dirname, "../dist/web/index.html.gz"));

test("files are sent compressed, and HEAD answers without content", { skip: !built && "needs npm run build" }, async () => {
  await withServer(async (port) => {
    const plain = await ask(port, "GET", "/");
    assert.equal(plain.headers["content-encoding"], undefined);
    const gz = await ask(port, "GET", "/", { "Accept-Encoding": "gzip" });
    assert.equal(gz.headers["content-encoding"], "gzip");
    assert.equal(gz.headers["content-type"], plain.headers["content-type"]);
    assert.equal(gz.headers.vary, "Accept-Encoding");
    assert.deepEqual(gunzipSync(gz.body), plain.body);

    const head = await ask(port, "HEAD", "/");
    assert.equal(head.status, 200);
    assert.equal(head.headers["content-length"], String(plain.body.length));
    assert.equal(head.body.length, 0);
    // must end, although a GET stays open
    assert.equal((await ask(port, "HEAD", "/api/events")).status, 200);
  });
});
