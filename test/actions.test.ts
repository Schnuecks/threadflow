import { test } from "node:test";
import assert from "node:assert/strict";
import { ActionError, parseFabrics, plan } from "../src/server/actions.ts";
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

// Device with three controllers; the Matter server is fabric 3
const shared: MatterNode = { node_id: 30, available: true, attributes: { "0/53/1": 5, "0/40/5": "Plug", "0/62/5": 3 } };

test("remove_fabric needs the typed name and never touches the server's own fabric", () => {
  const p = plan({ action: "remove_fabric", nodeId: 30, fabricIndex: 1, confirm: "Plug" }, shared);
  assert.deepEqual(p.args, { node_id: 30, endpoint_id: 0, cluster_id: 62, command_name: "RemoveFabric", payload: { fabricIndex: 1 } });
  refused(() => plan({ action: "remove_fabric", nodeId: 30, fabricIndex: 3, confirm: "Plug" }, shared));
  refused(() => plan({ action: "remove_fabric", nodeId: 30, fabricIndex: 1, confirm: "plug" }, shared));
  refused(() => plan({ action: "remove_fabric", nodeId: 30, fabricIndex: 0, confirm: "Plug" }, shared));
  // own fabric unknown: refuse rather than guess
  refused(() => plan({ action: "remove_fabric", nodeId: 16, fabricIndex: 1, confirm: "Lamp" }, lamp));
});

test("open_window keeps the window between 3 and 15 minutes", () => {
  assert.deepEqual(plan({ action: "open_window", nodeId: 30 }, shared).args, { node_id: 30, timeout: 300 });
  refused(() => plan({ action: "open_window", nodeId: 30, seconds: 60 }, shared));
  refused(() => plan({ action: "open_window", nodeId: 21 }, gone));
});

test("fabric list: vendor names, own fabric marked, sorted by index", () => {
  const list = parseFabrics(
    [
      { "1": "key", "2": 0x1349, "3": 7n, "4": 12345678901234567890n, "5": "Mein Zuhause", "254": 4 },
      { "1": "key", "2": 65521, "3": 1, "4": 30, "5": "Home", "254": 3 },
      { "2": 0x9999, "254": 1 },
    ],
    3,
  );
  assert.deepEqual(
    list.map((f) => [f.index, f.vendorName, f.label, f.own]),
    [
      [1, undefined, "", false],
      [3, "Test vendor (Matter server)", "Home", true],
      [4, "Apple Home", "Mein Zuhause", false],
    ],
  );
  assert.equal(list[2].nodeId, "12345678901234567890");
  assert.deepEqual(parseFabrics(undefined, 3), []);
});
