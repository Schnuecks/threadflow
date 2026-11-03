import { test } from "node:test";
import assert from "node:assert/strict";
import { commissionChecks, meshSnapshot, withRetry } from "../src/server/commissioning.ts";
import { History } from "../src/server/history.ts";
import type { Finding, Graph, GraphNode, HealthReport } from "../src/shared/graph.ts";

const node = (id: string, extra: Partial<GraphNode> = {}): GraphNode => ({ id, name: id, kind: "thread", role: "router", available: true, ...extra });
const graph: Graph = { networks: [{ name: "Home", extPanId: "AA", collectedAt: 1 }], nodes: [node("BR", { kind: "border_router" }), node("L", { role: "leader" })], links: [], builtAt: 0 };
const health = (findings: Partial<Finding>[], incomplete = false) => ({ score: 90, findings, passed: [], events: [], persistent: true, builtAt: 0, incomplete }) as unknown as HealthReport;
const codes = (o: Partial<Parameters<typeof commissionChecks>[0]>) =>
  commissionChecks({ bluetooth: true, threadCredentials: true, otbrApi: true, graph, health: health([]), ...o }).map((c) => c.code);

test("a healthy setup only gets the note about Bluetooth range", () => {
  assert.deepEqual(codes({}), ["bluetooth_range"]);
});

test("what is missing is named, nothing blocks", () => {
  assert.deepEqual(codes({ bluetooth: false }), ["no_bluetooth"]);
  // missing network data can still be fetched from a border router
  assert.deepEqual(codes({ threadCredentials: false }), ["bluetooth_range"]);
  assert.deepEqual(codes({ threadCredentials: false, otbrApi: false }), ["no_credentials", "bluetooth_range"]);
  assert.ok(codes({ graph: { ...graph, nodes: [node("L", { role: "leader" })] } }).includes("no_border_router"));
  // before the first diagnostics nothing can be said about border routers
  assert.ok(!codes({ graph: { networks: [], nodes: [], links: [], builtAt: 0 } }).includes("no_border_router"));
});

test("an unsettled mesh is pointed out", () => {
  assert.ok(codes({ health: health([{ code: "leader_unhealthy" }]) }).includes("mesh_unsettled"));
  assert.ok(codes({ health: health([], true) }).includes("mesh_unsettled"));
  assert.ok(!codes({ health: health([{ code: "interference" }]) }).includes("mesh_unsettled"));
});

test("the mesh during an attempt is summed up", () => {
  assert.deepEqual(meshSnapshot(graph, health([{ code: "partition_split" }])), { routers: 2, borderRouters: 1, leader: "L", unsettled: true });
});

test("a closed channel is retried, other errors are not", async () => {
  let n = 0;
  const flaky = async () => {
    if (++n < 2) throw new Error("Channel is closed");
    return "ok";
  };
  assert.equal(await withRetry(flaky, async () => false, 3, 0), "ok");
  assert.equal(n, 2);
  n = 0;
  const refused = async () => {
    n++;
    throw new Error("the device refused");
  };
  await assert.rejects(withRetry(refused, async () => false, 3, 0), /refused/);
  assert.equal(n, 1);
});

test("if the answer got lost but it worked, it is not sent again; retries end", async () => {
  let n = 0;
  const lost = async () => {
    n++;
    throw new Error("Peer did not acknowledge our message");
  };
  assert.equal(await withRetry(lost, async () => true, 3, 0), undefined);
  assert.equal(n, 1);
  n = 0;
  await assert.rejects(withRetry(lost, async () => false, 3, 0), /acknowledge/);
  assert.equal(n, 3);
});

test("attempts are kept, newest first", () => {
  const h = new History(undefined);
  const mesh = { routers: 16, borderRouters: 5, unsettled: false };
  h.addCommissionAttempt({ at: 1, ok: false, reason: "joined-unreachable", ms: 83_000, mesh });
  h.addCommissionAttempt({ at: 2, ok: true, name: "Flur 2", matterNodeId: 98, ms: 26_000, mesh });
  assert.deepEqual(h.commissionAttempts().map((a) => a.at), [2, 1]);
  assert.ok(!JSON.stringify(h.commissionAttempts()).includes("code"));
});
