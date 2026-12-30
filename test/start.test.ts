import { test } from "node:test";
import assert from "node:assert/strict";
import { Collector } from "../src/server/collector.ts";
import { History } from "../src/server/history.ts";
import { buildGraph, type DiagNetwork, type MatterNode } from "../src/server/topology.ts";
import type { Graph } from "../src/shared/graph.ts";

// The own border router is missing from the diagnostics (the Matter server talks through it); only
// its REST API tells who the router 0x3c00 is. A lamp is attached to it.
const BR = "AAAAAAAAAAAAAA01";
const ROUTER = "AAAAAAAAAAAAAA02";
const LAMP = "AAAAAAAAAAAAAA03";
const NET = "1111222233334444";
const diagnostics: DiagNetwork[] = [
  {
    networkName: "Home",
    extPanIdHex: NET,
    collectedAt: 1_000,
    nodes: [
      { extMacAddress: ROUTER, rloc16: 0x0400, leaderData: { partitionId: 1, leaderRouterId: 1 }, route64: { entries: [{ routerId: 15, linkQualityIn: 3, linkQualityOut: 3, routeCost: 1 }] }, ipv6Addresses: ["fd00::a"] },
      { extMacAddress: LAMP, rloc16: 0x3c01, mode: { ftd: true }, ipv6Addresses: ["fd00::b"] },
    ],
  },
];
const nodes: MatterNode[] = [{ node_id: 1, available: true, attributes: { "0/53/1": 4, "0/40/5": "Lamp" } }];
const addresses = new Map([[1, ["fd00::b"]]]);
const build = (asked: boolean) =>
  buildGraph({ diagnostics, borderRouters: [], nodes, addresses, knownRouters: asked ? [{ extAddress: BR, rloc16: 0x3c00, network: NET }] : [] });
const parent = (g: Graph) => g.links.find((l) => l.target === LAMP)?.source;

test("a border router nobody can name for a moment is no event", () => {
  const h = new History(undefined);
  h.record(build(true), undefined, 1_000, true);
  const unnamed = build(false);
  assert.equal(parent(unnamed), `router:${NET}:15`);
  h.record(unnamed, undefined, 2_000, true);
  h.record(build(true), undefined, 3_000, true);
  assert.deepEqual(h.events(0), []);
  // two hours without its API: the border router is missing, the stranger in its place never came
  h.record(unnamed, undefined, 4_000, true);
  h.record(unnamed, undefined, 4_000 + 2 * 3600_000, true);
  assert.deepEqual(h.events(0).map((e) => `${e.id}:${e.type}`), [`${BR}:left`]);
  h.close();
});

test("no graph before the border router was asked", async () => {
  // nothing listens there: asked, but not found
  const c = new Collector({ diagRefresh: 300_000, poll: 60_000, actions: true, history: new History(undefined), otbrUrl: "http://127.0.0.1:1", log: () => {} });
  const inner = c as unknown as { nodes: Map<number, MatterNode>; diagnostics: DiagNetwork[]; onEvent(event: string, data: unknown): void; findBorderRouter(): Promise<void> };
  const settle = () => new Promise((r) => setTimeout(r, 400));
  inner.nodes = new Map([[1, structuredClone(nodes[0])]]);
  inner.diagnostics = diagnostics;
  inner.onEvent("attribute_updated", [1, "0/40/5", "Lamp"]);
  c.rebuild();
  await settle();
  assert.equal(c.graph.nodes.length, 0);
  // without a border router API the graph still comes
  await inner.findBorderRouter();
  inner.onEvent("attribute_updated", [1, "0/40/5", "Lamp"]);
  await settle();
  assert.ok(c.graph.nodes.length > 0);
});
