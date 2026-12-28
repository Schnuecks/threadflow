import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { applyAddonOptions } from "../src/server/addon.ts";
import { HaNames } from "../src/server/hanames.ts";

const noLog = () => {};
const dirs: string[] = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const optionsFile = (options: unknown) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tf-addon-"));
  dirs.push(dir);
  const file = path.join(dir, "options.json");
  fs.writeFileSync(file, JSON.stringify(options));
  return file;
};

test("add-on options fill in unset variables", () => {
  const env: Record<string, string | undefined> = { SUPERVISOR_TOKEN: "t" };
  applyAddonOptions(env, noLog, optionsFile({ read_only: true, language: "de", diag_refresh_seconds: 600 }));
  assert.equal(env.READ_ONLY, "true");
  assert.equal(env.THREADFLOW_LANG, "de");
  assert.equal(env.DIAG_REFRESH_SECONDS, "600");
});

test("variables already set win over add-on options", () => {
  const env: Record<string, string | undefined> = { SUPERVISOR_TOKEN: "t", READ_ONLY: "false" };
  applyAddonOptions(env, noLog, optionsFile({ read_only: true }));
  assert.equal(env.READ_ONLY, "false");
});

test("empty and unknown options are skipped", () => {
  const env: Record<string, string | undefined> = { SUPERVISOR_TOKEN: "t" };
  applyAddonOptions(env, noLog, optionsFile({ matter_server_url: "", otbr_url: null, NODE_OPTIONS: "--x", node_options: "--x" }));
  assert.equal(env.MATTER_SERVER_URL, undefined);
  assert.equal(env.OTBR_URL, undefined);
  assert.equal(env.NODE_OPTIONS, undefined);
});

test("without a Supervisor token the options file is ignored", () => {
  const env: Record<string, string | undefined> = {};
  applyAddonOptions(env, noLog, optionsFile({ read_only: true }));
  assert.equal(env.READ_ONLY, undefined);
});

test("a missing options file is logged, not fatal", () => {
  const lines: unknown[] = [];
  const env: Record<string, string | undefined> = { SUPERVISOR_TOKEN: "t" };
  applyAddonOptions(env, (...a) => lines.push(...a), "/nonexistent/options.json");
  assert.equal(lines.length, 1);
});

test("Home Assistant WebSocket address from a base URL", () => {
  assert.equal(HaNames.wsUrl("http://192.168.1.10:8123"), "ws://192.168.1.10:8123/api/websocket");
  assert.equal(HaNames.wsUrl("https://ha.example.org/"), "wss://ha.example.org/api/websocket");
});

test("as an add-on without HA_URL, names come through the Supervisor", () => {
  const names = HaNames.fromEnv({ SUPERVISOR_TOKEN: "t" }, noLog);
  assert.equal((names as unknown as { url: string }).url, "ws://supervisor/core/websocket");
  assert.equal(HaNames.fromEnv({}, noLog), undefined);
});
