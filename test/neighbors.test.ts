import { test } from "node:test";
import assert from "node:assert/strict";
import { Collector } from "../src/server/collector.ts";
import { History } from "../src/server/history.ts";
import { NeighborTables } from "../src/server/neighbors.ts";
import { ATTR_NEIGHBORS, buildGraph, type DiagNetwork, type MatterNode } from "../src/server/topology.ts";

// Two Matter routers and a lamp that is attached as a child and missing from the diagnostics: only
// the routers' neighbor tables tell whose child it is.
const A = "AAAAAAAAAAAAAA01";
const B = "AAAAAAAAAAAAAA02";
const LAMP = "AAAAAAAAAAAAAA03";

const router = (extMacAddress: string, rloc16: number, ip: string) => ({
  extMacAddress,
  rloc16,
  leaderData: { partitionId: 1, leaderRouterId: 1 },
  route64: { entries: [{ routerId: rloc16 === 0x0400 ? 2 : 1, linkQualityIn: 3, linkQualityOut: 3, routeCost: 1 }] },
  ipv6Addresses: [ip],
});
const diagnostics: DiagNetwork[] = [
  { networkName: "Home", extPanIdHex: "1111222233334444", collectedAt: 1_000, nodes: [router(A, 0x0400, "fd00::a"), router(B, 0x0800, "fd00::b")] },
];
const addresses = new Map([[1, ["fd00::a"]], [2, ["fd00::b"]]]);
const child = (ext: string) => ({ "0": BigInt("0x" + ext), "2": 0x0401, "5": 3, "6": -68, "8": 0, "13": true });
const node = (node_id: number, table: unknown[], role = 5): MatterNode => ({ node_id, available: true, attributes: { "0/53/1": role, "0/40/5": `Node ${node_id}`, [ATTR_NEIGHBORS]: table } });
/** The Matter server's copy: the lamp still under A, although it has moved to B */
const copies = () => [node(1, [child(LAMP)]), node(2, []), node(3, [], 4)];

const knownIds = new Map([[3, LAMP]]);
const build = (nodes: MatterNode[], readTables?: ReadonlySet<number>) => buildGraph({ diagnostics, borderRouters: [], nodes, addresses, knownIds, readTables });
const childLinks = (g: ReturnType<typeof build>) => g.links.filter((l) => l.type === "child");

test("a parent known only from the Matter server's copy is no parent change", () => {
  const h = new History(undefined);
  const tables = new NeighborTables();
  const before = [node(1, []), node(2, [child(LAMP)]), node(3, [], 4)];
  h.record(build(before), undefined, 1_000, true);

  // ThreadFlow starts again: the first picture rests on the copies
  const nodes = copies();
  tables.connected(nodes);
  const first = build(nodes, tables.known);
  assert.deepEqual(childLinks(first).map((l) => [l.source, l.target, l.cached]), [[A, LAMP, true]]);
  h.record(first, undefined, 2_000, true);
  assert.deepEqual(Object.keys(h.deviceHistory(LAMP, 0).links), [B]);

  // then the tables are read
  tables.read(nodes[0], []);
  tables.read(nodes[1], [child(LAMP)]);
  const second = build(nodes, tables.known);
  assert.deepEqual(childLinks(second).map((l) => [l.source, l.target, l.cached]), [[B, LAMP, undefined]]);
  h.record(second, undefined, 3_000, true);
  assert.deepEqual(h.events(0), []);

  // a real move still counts
  tables.read(nodes[0], [child(LAMP)]);
  tables.read(nodes[1], []);
  h.record(build(nodes, tables.known), undefined, 4_000, true);
  assert.deepEqual(h.events(0).map((e) => `${e.type}:${e.detail}`), [`parent:${B}>${A}`]);
  h.close();
});

test("the Matter server's copy gives no second parent to a device the diagnostics know", () => {
  const known = structuredClone(diagnostics);
  known[0].nodes!.push({ extMacAddress: LAMP, rloc16: 0x0801, mode: { ftd: true } });
  const g = buildGraph({ diagnostics: known, borderRouters: [], nodes: copies(), addresses, knownIds, readTables: new Set() });
  assert.deepEqual(childLinks(g).map((l) => [l.source, l.target]), [[B, LAMP]]);
});

test("a sleepy device is never asked: its own table counts", () => {
  const sleepy = node(4, [{ "0": BigInt("0x" + A), "2": 0x0400, "5": 3, "6": -70, "8": 0, "13": false }], 2);
  sleepy.attributes["0/70/0"] = 1;
  const g = build([sleepy], new Set());
  assert.deepEqual(childLinks(g).map((l) => [l.source, l.target, l.cached]), [[A, "matter:4", undefined]]);
});

test("a table read from the device outlives the Matter server's copy", () => {
  const tables = new NeighborTables();
  const [a] = copies();
  const stale = a.attributes[ATTR_NEIGHBORS];
  tables.connected([a]);
  assert.equal(tables.known.has(1), false);
  tables.read(a, []);

  // sent again with the same old copy, e.g. because the device's availability changed
  const again = node(1, [child(LAMP)]);
  tables.updated(again);
  assert.deepEqual(again.attributes[ATTR_NEIGHBORS], []);

  // connected anew
  const [anew] = copies();
  tables.connected([anew]);
  assert.deepEqual(anew.attributes[ATTR_NEIGHBORS], []);

  // a copy that differs from the last one is news
  const renewed = node(1, [child(B)]);
  tables.updated(renewed);
  assert.deepEqual(renewed.attributes[ATTR_NEIGHBORS], [child(B)]);
  tables.reported(1, stale);
  const same = node(1, [child(LAMP)]);
  tables.updated(same);
  assert.deepEqual(same.attributes[ATTR_NEIGHBORS], stale);

  tables.removed(1);
  assert.equal(tables.known.has(1), false);
});

test("the collector keeps the table it read when the Matter server sends a node again", async () => {
  const c = new Collector({ diagRefresh: 300_000, poll: 60_000, actions: true, history: new History(undefined), log: () => {} }) as unknown as {
    nodes: Map<number, MatterNode>;
    onEvent(event: string, data: unknown): void;
    readNodes(matter: unknown): Promise<void>;
    scheduleRebuild(): void;
  };
  c.scheduleRebuild = () => {};
  const table = () => c.nodes.get(1)!.attributes[ATTR_NEIGHBORS];
  c.onEvent("node_added", copies()[0]);
  await c.readNodes({
    // the node is sent again while its table is being read
    command: async (command: string) => {
      if (command !== "read_attribute") return ["fd00::a"];
      c.onEvent("node_updated", copies()[0]);
      return { [ATTR_NEIGHBORS]: [] };
    },
  });
  assert.deepEqual(table(), []);
  c.onEvent("node_updated", copies()[0]);
  assert.deepEqual(table(), []);
  c.onEvent("attribute_updated", [1, ATTR_NEIGHBORS, [child(B)]]);
  assert.deepEqual(table(), [child(B)]);
});
