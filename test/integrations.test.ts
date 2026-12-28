import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { connectPacket, encodeLength, Mqtt, publishPacket } from "../src/server/mqtt.ts";
import { Notifier, ntfyTitle } from "../src/server/integrations.ts";
import type { Finding, HealthReport } from "../src/shared/graph.ts";

test("MQTT remaining length", () => {
  assert.deepEqual([...encodeLength(0)], [0]);
  assert.deepEqual([...encodeLength(127)], [127]);
  assert.deepEqual([...encodeLength(128)], [0x80, 0x01]);
  assert.deepEqual([...encodeLength(16383)], [0xff, 0x7f]);
});

test("MQTT packets", () => {
  const c = connectPacket({ clientId: "tf", username: "u", password: "p", will: { topic: "s", payload: "offline", retain: true } });
  assert.equal(c[0], 0x10);
  // protocol name, level 4, flags: user, password, will retain, will, clean session
  assert.equal(c.subarray(4, 8).toString(), "MQTT");
  assert.equal(c[8], 4);
  assert.equal(c[9], 0x80 | 0x40 | 0x20 | 0x04 | 0x02);
  const p = publishPacket("a/b", "on", true);
  assert.deepEqual([...p], [0x31, 7, 0, 3, 0x61, 0x2f, 0x62, 0x6f, 0x6e]);
});

test("MQTT client against a tiny broker: connect, publish retained, last will set", async () => {
  const received: Buffer[] = [];
  const server = net.createServer((sock) => {
    sock.on("data", (d: Buffer) => {
      received.push(d);
      if (d[0] === 0x10) sock.write(Buffer.from([0x20, 0x02, 0x00, 0x00])); // CONNACK ok
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as net.AddressInfo).port;
  const m = new Mqtt({ url: `mqtt://127.0.0.1:${port}`, clientId: "t", will: { topic: "threadflow/status", payload: "offline", retain: true }, log: () => {} });
  const connected = new Promise<void>((r) => (m.onConnect = r));
  m.start();
  await connected;
  m.publish("threadflow/state", '{"health":90}');
  await new Promise((r) => setTimeout(r, 100));
  m.stop();
  server.close();
  const all = Buffer.concat(received);
  assert.equal(all[0], 0x10);
  assert.ok(all.includes(Buffer.from("threadflow/status")) && all.includes(Buffer.from("offline")));
  const pub = all.indexOf(0x31);
  assert.ok(pub > 0, "retained publish sent");
  assert.ok(all.includes(Buffer.from('{"health":90}')));
});

const report = (findings: Finding[]): HealthReport => ({ score: 80, findings, passed: [], events: [], persistent: true, builtAt: 0 });
const stuck: Finding = { code: "matter_stuck", severity: "warning", nodes: ["a"], params: { name: "Balkon", how: "offline", count: 0 } };
const old: Finding = { code: "interference", severity: "warning", nodes: ["x", "y"], params: { count: 3, worst: "x ↔ y", fer: 30, rssi: -60 } };
const note: Finding = { code: "no_label", severity: "info", nodes: ["z"], params: { count: 1, names: "z" } };

test("notifications: known at start stays quiet, new ones after settling, resolved after clearing", () => {
  const n = new Notifier([], { lang: "de", settleMs: 60_000, clearMs: 120_000, log: () => {} });
  // start: interference already there, info notes never count
  assert.deepEqual(n.update(report([old, note]), 0), []);
  // a new warning appears: not yet
  assert.deepEqual(n.update(report([old, stuck]), 10_000), []);
  // still there after settling: one message
  assert.deepEqual(n.update(report([old, stuck]), 80_000), [{ title: "Balkon funkt, aber Matter antwortet nicht", severity: "warning" }]);
  assert.deepEqual(n.update(report([old, stuck]), 90_000), []);
  // gone: resolved only after clearing, and only for what was announced
  assert.deepEqual(n.update(report([]), 100_000), []);
  assert.deepEqual(n.update(report([]), 250_000), [{ title: "Behoben: Balkon funkt, aber Matter antwortet nicht", severity: "resolved" }]);
});

test("notifications: a finding that flickers shorter than the settle time is never sent", () => {
  const n = new Notifier([], { settleMs: 60_000, clearMs: 120_000, log: () => {} });
  n.update(report([]), 0);
  assert.deepEqual(n.update(report([stuck]), 1_000), []);
  assert.deepEqual(n.update(report([]), 20_000), []);
  assert.deepEqual(n.update(report([]), 300_000), []);
});

test("notifications: other devices joining or leaving a finding do not make it a new one", () => {
  const n = new Notifier([], { settleMs: 60_000, clearMs: 120_000, log: () => {} });
  const weak = (parent: string): Finding => ({ code: "weak_parent", severity: "warning", nodes: ["sensor", parent], params: { name: "Sensor", parent, rssi: -90 } });
  const noise = (nodes: string[]): Finding => ({ ...old, nodes });
  const point = (lost: string[]): Finding => ({ code: "single_point", severity: "warning", nodes: ["plug", ...lost], params: { name: "Plug", count: lost.length, names: lost.join(", ") } });
  n.update(report([]), 0);
  const sent = [];
  // an hour in which the affected devices change every minute
  for (let i = 1; i <= 60; i++)
    sent.push(...n.update(report([weak(i % 2 ? "p1" : "p2"), noise(i % 2 ? ["x", "y"] : ["y", "z", "x"]), point(i % 3 ? ["a"] : ["a", "b"])]), i * 60_000));
  assert.equal(sent.length, 3);
  // another device with the same problem is news
  const other: Finding = { ...weak("p1"), nodes: ["sensor 2", "p1"] };
  n.update(report([weak("p1"), other]), 61 * 60_000);
  assert.equal(n.update(report([weak("p1"), other]), 63 * 60_000).filter((m) => m.severity === "warning").length, 1);
});

test("notifications: level critical ignores warnings", () => {
  const n = new Notifier([], { level: "critical", settleMs: 0, log: () => {} });
  n.update(report([]), 0);
  assert.deepEqual(n.update(report([stuck]), 1), []);
  assert.deepEqual(n.update(report([stuck]), 2), []);
});

test("notifications: known problems stay quiet", () => {
  const n = new Notifier([], { settleMs: 0, log: () => {} });
  n.update(report([]), 0);
  assert.deepEqual(n.update(report([{ ...stuck, known: true }]), 1), []);
  assert.deepEqual(n.update(report([{ ...stuck, known: true }]), 2), []);
});

test("ntfy titles stay readable for ASCII and use RFC 2047 for non-ASCII", () => {
  assert.equal(ntfyTitle("ThreadFlow: Living 2 is offline"), "ThreadFlow: Living 2 is offline");
  assert.equal(ntfyTitle("Line 1\r\nLine 2"), "Line 1 Line 2");
  const encoded = ntfyTitle("ThreadFlow: Funkstörung auf Küche");
  assert.ok(encoded.startsWith("=?UTF-8?B?") && encoded.endsWith("?="));
  assert.equal(Buffer.from(encoded.slice(10, -2), "base64").toString("utf8"), "ThreadFlow: Funkstörung auf Küche");
});
