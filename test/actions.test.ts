import { test } from "node:test";
import assert from "node:assert/strict";
import { ActionError, plan } from "../src/server/actions.ts";
import type { MatterNode } from "../src/server/topology.ts";

const lamp: MatterNode = { node_id: 16, available: true, attributes: { "0/53/1": 5, "0/40/5": "Lamp", "1/3/0": 0, "2/3/0": 0 } };
const plug: MatterNode = { node_id: 20, available: true, attributes: { "0/53/1": 5 } };
const gone: MatterNode = { node_id: 21, available: false, attributes: { "0/53/1": 2, "1/3/0": 0 } };

const refused = (fn: () => unknown, status = 400) =>
  assert.throws(fn, (e: unknown) => e instanceof ActionError && e.status === status);

test("identify uses the lowest endpoint with the Identify cluster", () => {
  const p = plan({ action: "identify", nodeId: 16 }, lamp);
  assert.equal(p.command, "device_command");
  assert.deepEqual(p.args, { node_id: 16, endpoint_id: 1, cluster_id: 3, command_name: "Identify", payload: { identifyTime: 10 } });
});

test("identify is refused without Identify cluster, when unreachable or with odd durations", () => {
  refused(() => plan({ action: "identify", nodeId: 20 }, plug));
  refused(() => plan({ action: "identify", nodeId: 21 }, gone));
  refused(() => plan({ action: "identify", nodeId: 16, seconds: 0 }, lamp));
  refused(() => plan({ action: "identify", nodeId: 16, seconds: 600 }, lamp));
});

test("rename writes the trimmed NodeLabel and checks its length in bytes", () => {
  const p = plan({ action: "rename", nodeId: 16, label: "  Küche  " }, lamp);
  assert.deepEqual(p.args, { node_id: 16, attribute_path: "0/40/5", value: "Küche" });
  refused(() => plan({ action: "rename", nodeId: 16, label: "   " }, lamp));
  // 31 characters, but 33 bytes
  refused(() => plan({ action: "rename", nodeId: 16, label: "ä".repeat(2) + "x".repeat(29) }, lamp));
  assert.doesNotThrow(() => plan({ action: "rename", nodeId: 16, label: "x".repeat(32) }, lamp));
});

test("interview and ping", () => {
  assert.equal(plan({ action: "interview", nodeId: 16 }, lamp).command, "interview_node");
  refused(() => plan({ action: "interview", nodeId: 21 }, gone));
  assert.deepEqual(plan({ action: "ping", nodeId: 16 }, lamp).args, { node_id: 16, attempts: 3 });
});

test("unknown nodes and actions are refused", () => {
  refused(() => plan({ action: "ping", nodeId: 99 }, undefined), 404);
  refused(() => plan({ action: "remove" as never, nodeId: 16 }, lamp));
});
