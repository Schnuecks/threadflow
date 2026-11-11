import { test } from "node:test";
import assert from "node:assert/strict";
import { entityMoves, findReplacements, goneDevices, setAsideReplaced, type GoneDevice, type PresentDevice } from "../src/server/replacements.ts";
import type { Graph, GraphNode } from "../src/shared/graph.ts";
import { History } from "../src/server/history.ts";

const none = { olds: new Set<string>(), news: new Set<string>() };
const base = (present: PresentDevice[], gone: GoneDevice[], firstSeen: Record<string, number>, moves: [number, number][] = []) => ({
  present,
  gone,
  firstSeen: (id: string) => firstSeen[id],
  moves,
  idOfNode: (node: number) => [...present, ...gone].find((d) => d.matterNodeId === node)?.id,
  taken: none,
  ignored: new Set<string>(),
});

test("entity moves: one node handing its entities to another", () => {
  const before = new Map([["light.essen_2", 82], ["sensor.essen_2_x", 82], ["light.kajplats", 104], ["light.flur", 10]]);
  const now = new Map([["light.essen_2", 104], ["sensor.essen_2_x", 104], ["light.flur", 10]]);
  assert.deepEqual(entityMoves(before, now), [[82, 104]]);
  // spread over two new nodes: no swap
  assert.deepEqual(entityMoves(before, new Map([["light.essen_2", 104], ["sensor.essen_2_x", 105]])), []);
});

test("swap seen in Home Assistant, even when the old device is still listed", () => {
  const r = findReplacements(
    base(
      [
        { id: "OLD", name: "Essen 2", matterNodeId: 82, available: false },
        { id: "NEW", name: "KAJPLATS", matterNodeId: 104, available: true },
      ],
      [{ id: "OLD", name: "Essen 2", matterNodeId: 82 }],
      { NEW: 2000 },
      [[82, 104]],
    ),
  );
  assert.deepEqual(r, [{ oldId: "OLD", oldName: "Essen 2", oldNode: 82, newId: "NEW", newNode: 104, how: "ha" }]);
});

test("swap by name: the old device gone, the new one came later and is the only one of that name", () => {
  const present = [
    { id: "NEW", name: "Essen 2", matterNodeId: 104, available: true },
    { id: "E1", name: "Essen 1", matterNodeId: 49, available: true },
  ];
  const gone = [{ id: "OLD", name: "essen 2 ", matterNodeId: 82, lastAvailable: 1000 }];
  assert.equal(findReplacements(base(present, gone, { NEW: 2000 }))[0]?.how, "name");
  // came before the old one stopped working: two devices, not a swap
  assert.deepEqual(findReplacements(base(present, gone, { NEW: 500 })), []);
  // two devices of that name: unclear
  assert.deepEqual(findReplacements(base([...present, { id: "X", name: "Essen 2", matterNodeId: 7, available: true }], gone, { NEW: 2000, X: 2000 })), []);
  // undone before: not again
  assert.deepEqual(findReplacements({ ...base(present, gone, { NEW: 2000 }), ignored: new Set(["OLD>NEW"]) }), []);
  // a new device takes the place of one old device only, but may itself be replaced later
  assert.deepEqual(findReplacements({ ...base(present, gone, { NEW: 2000 }), taken: { olds: new Set(), news: new Set(["NEW"]) } }), []);
});

test("history: a swap settles the old mark, the history continues, undo restores it", () => {
  const h = new History(undefined);
  h.db.prepare("INSERT INTO samples (at, id, data) VALUES (?, ?, ?)").run(1000, "OLD", JSON.stringify({ a: 1, t: 3 }));
  h.db.prepare("INSERT INTO samples (at, id, data) VALUES (?, ?, ?)").run(3000, "NEW", JSON.stringify({ a: 1, t: 5 }));
  h.setKnown({ id: "OLD", matterNodeId: 82, reason: "wird ersetzt", at: 500 });
  assert.equal(h.lastAvailable("OLD"), 1000);
  assert.equal(h.firstSeen("NEW"), 3000);

  h.addReplacement({ oldId: "OLD", oldName: "Essen 2", oldNode: 82, newId: "NEW", newNode: 104, how: "ha" }, "Essen 2", 2000);
  assert.deepEqual(h.known(2000), []);
  assert.deepEqual(h.predecessors("NEW"), [{ id: "OLD", name: "Essen 2", at: 2000, how: "ha" }]);
  h.db.prepare("INSERT INTO link_samples (at, a, b, fer, rssi, lq) VALUES (?, ?, ?, ?, ?, ?)").run(1000, "OLD", "R", 0.4, -70, 2);
  h.db.prepare("INSERT INTO link_samples (at, a, b, fer, rssi, lq) VALUES (?, ?, ?, ?, ?, ?)").run(3000, "R", "NEW", 0.05, -60, 3);
  const hist = h.deviceHistory("NEW", 0);
  // signal and traffic go on at the same place; errors and availability start with the new device
  assert.deepEqual(hist.series.map((p) => p.traffic), [3, 5]);
  assert.deepEqual(hist.series.map((p) => p.rssi), [-70, -60]);
  assert.deepEqual(hist.series.map((p) => p.fer), [undefined, 0.05]);
  assert.deepEqual(hist.series.map((p) => p.available), [undefined, true]);
  assert.deepEqual(hist.links.R.map((p) => p.fer), [undefined, 0.05]);
  assert.deepEqual(hist.replaced, [{ at: 2000, name: "Essen 2" }]);
  assert.equal(h.events(0).find((e) => e.type === "replaced")?.detail, "Essen 2");

  assert.equal(h.undoReplacement("OLD"), true);
  assert.equal(h.known(2000)[0]?.reason, "wird ersetzt");
  assert.deepEqual(h.predecessors("NEW"), []);
  assert.ok(h.ignoredReplacements().has("OLD>NEW"));
  assert.equal(h.events(0).some((e) => e.type === "replaced"), false);
  h.close();
});

test("history: chains of swaps", () => {
  const h = new History(undefined);
  h.addReplacement({ oldId: "A", oldName: "Lampe", newId: "B", how: "name" }, "Lampe", 1000);
  h.addReplacement({ oldId: "B", oldName: "Lampe", newId: "C", how: "name" }, "Lampe", 2000);
  assert.deepEqual(h.predecessors("C").map((p) => p.id), ["B", "A"]);
  h.close();
});

test("gone devices: Matter only, one per node, not when the node is still there under another id", () => {
  const nodes = [
    { id: "NEW", name: "Essen 2", matterNodeId: 104, available: true },
    { id: "OLD4", name: "Essen 4", matterNodeId: 52, available: false },
    { id: "E1", name: "Essen 1", matterNodeId: 49, available: true },
  ];
  const left = [
    { id: "matter:82", name: "Essen 2" },
    { id: "EAB3", name: "Essen 2" },
    { id: "matter:49", name: "Essen 1" },
    { id: "HOMEPOD", name: "Wohnzimmer" },
  ];
  const last: Record<string, number> = { "matter:82": 100, EAB3: 200 };
  const gone = goneDevices(nodes, left, new Map([[82, "EAB3"]]), (id) => last[id]);
  assert.deepEqual(
    gone.map((g) => [g.id, g.matterNodeId]),
    [["OLD4", 52], ["EAB3", 82]],
  );
});

test("swap by name: of several gone devices with one name, the one that worked last", () => {
  const present = [{ id: "NEW", name: "Essen 2", matterNodeId: 104, available: true }];
  const gone = [
    { id: "OLDER", name: "Essen 2", matterNodeId: 50, lastAvailable: 100 },
    { id: "OLD", name: "Essen 2", matterNodeId: 82, lastAvailable: 1000 },
  ];
  assert.equal(findReplacements(base(present, gone, { NEW: 2000 }))[0]?.oldId, "OLD");
  // other Thread devices change their address now and then: not a swap
  assert.deepEqual(findReplacements(base([{ id: "N", name: "Wohnzimmer", available: true }], [{ id: "O", name: "Wohnzimmer", lastAvailable: 1 }], { N: 2 })), []);
});

test("history: restarts seen, an event standing for several", () => {
  const h = new History(undefined);
  const ins = h.db.prepare("INSERT INTO events (at, id, name, type, detail) VALUES (?, ?, ?, ?, ?)");
  ins.run(1, "A", "A", "restart", "2");
  ins.run(2, "A", "A", "restart", null);
  ins.run(3, "B", "B", "restart", "5");
  assert.equal(h.restartsOf("A"), 3);
  assert.equal(h.restartsOf("C"), 0);
  h.close();
});

test("old devices of a swap are set aside while they do not answer", () => {
  const node = (id: string, matterNodeId: number, available: boolean, name = id): GraphNode => ({ id, name, kind: "matter", role: "router", available, matterNodeId });
  const graph: Graph = {
    networks: [],
    nodes: [node("A1", 104, false, "Essen 5"), node("B1", 126, true, "Essen 5"), node("C1", 50, true, "Flur"), node("D1", 60, true, "Bad")],
    links: [
      { source: "A1", target: "C1", type: "router" },
      { source: "B1", target: "C1", type: "router" },
    ],
    builtAt: 0,
  };
  // the old one is listed under its node id when the swap was recorded before its address was known
  const g = setAsideReplaced(graph, [
    { id: "matter:104", newId: "B1", oldNode: 104, at: 5 },
    // answers again: stays
    { id: "D1", newId: "C1", oldNode: 60, at: 6 },
  ]);
  assert.deepEqual(g.nodes.map((n) => n.id), ["B1", "C1", "D1"]);
  assert.deepEqual(g.links, [{ source: "B1", target: "C1", type: "router" }]);
  assert.deepEqual(g.replaced, [{ id: "A1", name: "Essen 5", matterNodeId: 104, newId: "B1", newName: "Essen 5", at: 5 }]);
  // nothing to set aside: the same graph
  assert.equal(setAsideReplaced(graph, []), graph);
});
