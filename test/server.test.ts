import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { requestUrl } from "../src/server/web.ts";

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
