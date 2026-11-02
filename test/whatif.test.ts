import { test } from "node:test";
import assert from "node:assert/strict";
import { criticalRouters, simulateOutage } from "../src/shared/whatif.ts";
import type { Graph, GraphNode } from "../src/shared/graph.ts";

const node = (id: string, extra: Partial<GraphNode> = {}): GraphNode => ({ id, name: id, kind: "thread", role: "router", available: true, ...extra });
const r = (source: string, target: string) => ({ source, target, type: "router" as const, lqIn: 3, lqOut: 3 });

// BR ── A ── B ── C      B carries C; D also leads from A to the border router's side
//  └──── D ──┘           sensor s1 hangs on A, s2 on C
const graph: Graph = {
  networks: [],
  nodes: [
    node("BR", { kind: "border_router" }),
    node("A", { role: "leader" }),
    node("B"),
    node("C"),
    node("D"),
    node("s1", { role: "sleepy_end_device", kind: "matter" }),
    node("s2", { role: "sleepy_end_device", kind: "matter" }),
  ],
  links: [r("BR", "A"), r("A", "B"), r("B", "C"), r("BR", "D"), r("D", "B"), { source: "A", target: "s1", type: "child" }, { source: "C", target: "s2", type: "child" }],
  builtAt: 0,
};

test("the mesh heals around a router that has another way", () => {
  const o = simulateOutage(graph, ["D"]);
  assert.deepEqual(o.cutOff, []);
  assert.deepEqual(o.orphans, []);
  assert.equal(o.leaderLost, false);
});

test("a router without another way takes its part of the mesh with it", () => {
  const o = simulateOutage(graph, ["B"]);
  assert.deepEqual(o.cutOff, ["C"]);
  assert.deepEqual(o.strandedChildren, ["s2"]);
});

test("end devices of a failed router look for a new one; the leader is noted", () => {
  const o = simulateOutage(graph, ["A"]);
  assert.deepEqual(o.orphans, ["s1"]);
  assert.equal(o.leaderLost, true);
  assert.deepEqual(o.cutOff, []);
});

test("several devices at once", () => {
  const o = simulateOutage(graph, ["A", "D"]);
  assert.deepEqual(o.cutOff.sort(), ["B", "C"]);
  assert.deepEqual(o.orphans, ["s1"]);
  assert.deepEqual(o.strandedChildren, ["s2"]);
});

test("without any border router everything is cut off", () => {
  const o = simulateOutage(graph, ["BR"]);
  assert.equal(o.noBorderRouter, true);
  assert.deepEqual(o.cutOff.sort(), ["A", "B", "C", "D"]);
});

test("routers that were cut off before are not blamed on the outage", () => {
  const g: Graph = { ...graph, nodes: [...graph.nodes, node("X"), node("Y")], links: [...graph.links, r("X", "Y")] };
  assert.deepEqual(simulateOutage(g, ["D"]).cutOff, []);
});

test("the routers that matter most come first", () => {
  assert.deepEqual(criticalRouters(graph), [
    // the only border router: everything hangs on it
    { id: "BR", cutOff: 6, orphans: 0 },
    { id: "B", cutOff: 2, orphans: 0 },
    { id: "A", cutOff: 0, orphans: 1 },
    { id: "C", cutOff: 0, orphans: 1 },
  ]);
});
