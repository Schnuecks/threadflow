import { test } from "node:test";
import assert from "node:assert/strict";
import { compareVersions, currentNoteKey, diagnose, freeWifi, healthScore, noteKey, singlePoints, wifiOverlap, type DoctorInput } from "../src/server/doctor.ts";
import { Collector } from "../src/server/collector.ts";
import { History, quietFor } from "../src/server/history.ts";
import type { Graph, GraphNode, HealthReport, NetworkInfo } from "../src/shared/graph.ts";

const node = (id: string, extra: Partial<GraphNode> = {}): GraphNode => ({ id, name: id, kind: "thread", role: "router", available: true, counters: {}, ...extra });

// BR ── A ── B ── C   (B is the only way for C; A and D both lead to the border router, but
//  └──── D ─┘           B hangs on A alone)
const graph: Graph = {
  networks: [{ name: "Home", extPanId: "AA", collectedAt: 1_000 }],
  nodes: [
    node("BR", { kind: "border_router" }),
    node("A"),
    node("B"),
    node("C"),
    node("D"),
    node("lamp1", { kind: "matter", matterNodeId: 1, model: "Bulb", vendor: "X", device: { label: "", softwareVersion: "1.2.0", fabrics: 5, supportedFabrics: 5 } }),
    node("lamp2", { kind: "matter", matterNodeId: 2, model: "Bulb", vendor: "X", device: { label: "Kitchen", softwareVersion: "1.10.0" } }),
    node("sensor", { kind: "matter", role: "sleepy_end_device", matterNodeId: 3, device: { label: "Kitchen" } }),
  ],
  links: [
    { source: "BR", target: "A", type: "router", lqIn: 3, lqOut: 3 },
    { source: "A", target: "B", type: "router", lqIn: 3, lqOut: 1 },
    { source: "B", target: "C", type: "router", lqIn: 2, lqOut: 2, rssi: -60, frameErrorRate: 0.3 },
    { source: "BR", target: "D", type: "router", lqIn: 3, lqOut: 3 },
    { source: "A", target: "D", type: "router", lqIn: 3, lqOut: 3 },
    { source: "D", target: "sensor", type: "child", rssi: -91 },
  ],
  builtAt: 0,
};

const input = (over: Partial<DoctorInput> = {}): DoctorInput => ({
  graph,
  restarts: new Map(),
  offlines: new Map(),
  parentChanges: new Map(),
  omrChanges: 0,
  partitionChanges: 0,
  borderRouterApi: true,
  now: 2_000,
  ...over,
});
const codes = (r: ReturnType<typeof diagnose>) => r.findings.map((f) => f.code);

test("Wi-Fi channels overlapping a Thread channel", () => {
  // Wi-Fi channel 11 is 3 MHz from Thread channel 25: not overlapping, but right next to it
  assert.deepEqual(wifiOverlap(25), { overlap: [12, 13], adjacent: [11] });
  assert.deepEqual(wifiOverlap(15), { overlap: [2, 3, 4, 5], adjacent: [1, 6] });
  assert.deepEqual(wifiOverlap(26), { overlap: [13], adjacent: [12] });
  assert.deepEqual(freeWifi(25), [1, 6]);
  assert.deepEqual(freeWifi(15), [11]);
});

test("versions compare numerically", () => {
  assert.ok(compareVersions("1.10.0", "1.9.2") > 0);
  assert.equal(compareVersions("0.0.7.0", "0.0.7"), 0);
  assert.ok(compareVersions("1.2.0", "1.2.1") < 0);
});

test("single point of failure: only routers whose loss cuts other routers off", () => {
  const sp = singlePoints(graph);
  assert.deepEqual([...sp.keys()], ["A", "B"]);
  assert.deepEqual(sp.get("A"), ["B", "C"]);
  assert.deepEqual(sp.get("B"), ["C"]);
});

test("findings for a mesh with problems", () => {
  const r = diagnose(input({ restarts: new Map([["lamp1", 12]]), offlines: new Map([["sensor", 4]]) }));
  const c = codes(r);
  for (const code of ["single_point", "single_border_router", "interference", "weak_parent", "restarts", "flapping", "asymmetric", "no_label", "duplicate_label", "firmware_mismatch", "fabrics_full"])
    assert.ok(c.includes(code), `missing ${code}`);
  assert.equal(r.findings.find((f) => f.code === "restarts")!.severity, "critical");
  // the older firmware is the one behind
  assert.deepEqual(r.findings.find((f) => f.code === "firmware_mismatch")!.nodes, ["lamp1"]);
  assert.ok(r.passed.includes("partition_split"));
  assert.ok(r.passed.includes("offline"));
  assert.ok(r.score < 100 && r.score >= 0);
  // most severe first
  assert.equal(r.findings[0].severity, "critical");
});

test("network checks: split, prefixes, channel, stale diagnostics", () => {
  const network: NetworkInfo = {
    dataset: { channel: 25 },
    routers: 30,
    maxRouters: 32,
    partitions: [
      { id: "1", routers: 20, borderRouters: [] },
      { id: "2", routers: 10, borderRouters: [] },
    ],
    omrPrefixes: [
      { prefix: "fd00:1::/64", devices: 5 },
      { prefix: "fd00:2::/64", devices: 3 },
    ],
    borderRouters: [],
    otherNetworks: [],
  };
  const r = diagnose(input({ network, now: 1_000 + 30 * 60_000, omrChanges: 2 }));
  const c = codes(r);
  for (const code of ["partition_split", "omr_multiple", "omr_changed", "wifi_overlap", "router_limit", "stale_diagnostics"])
    assert.ok(c.includes(code), `missing ${code}`);
  assert.equal(r.findings[0].code, "partition_split");
});

test("a healthy mesh scores 100", () => {
  const healthy: Graph = {
    networks: [{ name: "Home", extPanId: "AA", collectedAt: 1_000 }],
    nodes: [node("BR", { kind: "border_router" }), node("BR2", { kind: "border_router" }), node("A"), node("B")],
    links: [
      { source: "BR", target: "A", type: "router", lqIn: 3, lqOut: 3 },
      { source: "BR", target: "B", type: "router", lqIn: 3, lqOut: 3 },
      { source: "A", target: "B", type: "router", lqIn: 3, lqOut: 3 },
      { source: "BR2", target: "A", type: "router", lqIn: 3, lqOut: 3 },
      { source: "BR2", target: "B", type: "router", lqIn: 3, lqOut: 3 },
    ],
    builtAt: 0,
  };
  const r = diagnose(input({ graph: healthy }));
  assert.deepEqual(r.findings, []);
  assert.equal(r.score, 100);
});

test("history derives events from changes and survives a restart", () => {
  const h = new History(undefined);
  const g = (over: Partial<GraphNode>[] = [], links = graph.links): Graph => ({
    ...graph,
    nodes: graph.nodes.map((n) => ({ ...n, ...(over.find((o) => o.id === n.id) ?? {}) })),
    links,
  });
  h.record(g([{ id: "lamp1", device: { rebootCount: 5 } }]), undefined, 1_000, true);
  assert.deepEqual(h.events(0), []);
  h.record(
    g([{ id: "lamp1", device: { rebootCount: 7 } }, { id: "sensor", available: false }], [
      ...graph.links.filter((l) => l.target !== "sensor"),
      { source: "A", target: "sensor", type: "child" },
    ]),
    undefined,
    2_000,
  );
  const ev = h.events(0).map((e) => `${e.id}:${e.type}${e.detail ? ":" + e.detail : ""}`).sort();
  assert.deepEqual(ev, ["lamp1:restart:2", "sensor:offline", "sensor:parent:D>A"]);
  assert.equal(h.counts("restart", 0).get("lamp1"), 1);
  assert.equal(h.since(), 1_000);
  h.close();
});

test("channel switch: announced change as a note, the switch itself as an event", () => {
  const network: NetworkInfo = { routers: 2, maxRouters: 32, partitions: [], omrPrefixes: [], borderRouters: [], otherNetworks: [], pending: { channel: 26, at: 2_000 + 4 * 60_000 } };
  const r = diagnose(input({ network }));
  const f = r.findings.find((x) => x.code === "pending_change")!;
  assert.deepEqual(f.params, { channel: 26, minutes: 4 });

  const h = new History(undefined);
  const net = (channel: number) => ({ omrPrefixes: [], partitions: [], dataset: { channel } });
  h.record(graph, net(25), 1_000);
  h.record(graph, net(25), 2_000);
  h.record(graph, net(26), 3_000);
  assert.deepEqual(h.events(0).map((e) => `${e.type}:${e.detail}`), ["channel:25>26"]);
  h.close();
});

test("history: link series per device, markers and a before/after comparison", () => {
  const h = new History(undefined);
  const withFer = (fer: number): Graph => ({
    ...graph,
    links: graph.links.map((l) => (l.source === "B" && l.target === "C" ? { ...l, frameErrorRate: fer, rssi: -60 } : l)),
  });
  // three snapshots with 30 % errors on B–C, then a change, then three with 5 %
  for (const at of [1_000, 2_000, 3_000]) h.record(withFer(0.3), undefined, at, true);
  const m = h.addMarker("ZBT-2 versetzt", 3_500);
  for (const at of [4_000, 5_000, 6_000]) h.record(withFer(0.05), undefined, at, true);

  const d = h.deviceHistory("C", 0);
  assert.equal(d.series.length, 6);
  assert.deepEqual(d.links.B.map((p) => p.fer), [0.3, 0.3, 0.3, 0.05, 0.05, 0.05]);
  assert.equal(d.series[0].fer, 0.3);

  assert.deepEqual(h.markers().map((x) => x.label), ["ZBT-2 versetzt"]);
  const c = h.compare(m.at, 10_000, 7_000);
  assert.equal(c.mesh.samplesBefore, 3);
  assert.equal(c.mesh.samplesAfter, 3);
  const dc = c.devices.find((x) => x.id === "C")!;
  assert.ok(Math.abs(dc.before - 0.3) < 1e-9 && Math.abs(dc.after - 0.05) < 1e-9);
  // most improved first
  assert.equal(c.devices[0].id === "C" || c.devices[0].id === "B", true);

  assert.equal(h.deleteMarker(m.id), true);
  assert.deepEqual(h.markers(), []);
  h.close();
});

test("history: network-wide events become markers on their own", () => {
  const h = new History(undefined);
  const net = (channel: number) => ({ omrPrefixes: [], partitions: [], dataset: { channel } });
  h.record(graph, net(25), 1_000);
  h.record(graph, net(26), 2_000);
  assert.deepEqual(h.markers().map((x) => [x.label, x.auto]), [["channel:25>26", true]]);
  h.close();
});

test("history: a graph without diagnostics does not report devices as gone and back", () => {
  const h = new History(undefined);
  h.record(graph, undefined, 1_000);
  const partial: Graph = { ...graph, networks: [], nodes: graph.nodes.filter((n) => n.kind === "matter"), links: [] };
  h.record(partial, undefined, 2_000);
  h.record(graph, undefined, 3_000);
  assert.deepEqual(h.events(0).filter((e) => e.type === "left" || e.type === "joined"), []);
  h.close();
});

test("history: a device that answers only now and then does not come and go", () => {
  const minutes = (n: number) => n * 60_000;
  const child = node("C6", { name: "Device 0x0409", role: "reed" });
  const mesh = (...extra: GraphNode[]): Graph => ({ ...graph, nodes: [...graph.nodes, ...extra] });
  const comings = (h: History) => h.events(0, minutes(1_000)).filter((e) => e.type === "left" || e.type === "joined").map((e) => [e.at / 60_000, e.id, e.type]);
  const h = new History(undefined);
  h.record(mesh(child), undefined, minutes(1));
  // missing from the graph, or only shown because it answered lately
  h.record(mesh(), undefined, minutes(6));
  h.record(mesh({ ...child, silent: true }), undefined, minutes(24));
  h.record(mesh(child), undefined, minutes(25));
  assert.deepEqual(comings(h), []);
  // gone for good: reported after an hour, with the time it was missed first
  h.record(mesh({ ...child, silent: true }), undefined, minutes(30));
  h.record(mesh(), undefined, minutes(89));
  assert.deepEqual(comings(h), []);
  h.record(mesh(), undefined, minutes(90));
  assert.deepEqual(comings(h), [[30, "C6", "left"]]);
  h.record(mesh(child), undefined, minutes(120));
  assert.deepEqual(comings(h), [[120, "C6", "joined"], [30, "C6", "left"]]);
  // a Matter device missing from the graph was removed from the Matter server: no waiting
  h.record({ ...mesh(child), nodes: mesh(child).nodes.filter((n) => n.id !== "lamp1") }, undefined, minutes(121));
  assert.deepEqual(comings(h)[0], [121, "lamp1", "left"]);
  h.close();
  // rare queries need more patience
  assert.equal(quietFor(5 * 60_000), 3600_000);
  assert.ok(quietFor(3600_000) > 3 * 3600_000);
});

test("matter_stuck: radio alive but Matter gone, or listed available but not answering", () => {
  const g: Graph = {
    ...graph,
    nodes: [
      ...graph.nodes.filter((n) => !n.id.startsWith("lamp")),
      node("lamp1", { kind: "matter", matterNodeId: 1, available: false, threadAlive: true, device: { label: "Balkon" } }),
      node("lamp2", { kind: "matter", matterNodeId: 2, available: true, unresponsive: 3, device: { label: "Essen 5" } }),
      node("lamp3", { kind: "matter", matterNodeId: 4, available: false, device: { label: "Weg" } }),
    ],
  };
  const r = diagnose(input({ graph: g }));
  const stuck = r.findings.filter((f) => f.code === "matter_stuck");
  assert.deepEqual(stuck.map((f) => [f.nodes[0], f.params!.how, f.action]), [
    ["lamp1", "offline", { type: "interview", matterNodeId: 1 }],
    ["lamp2", "reads", { type: "interview", matterNodeId: 2 }],
  ]);
  // the one with a live radio is not reported as plainly offline as well
  assert.deepEqual(r.findings.filter((f) => f.code === "offline").map((f) => f.nodes[0]), ["lamp3"]);
});

test("frame errors that follow one device are reported at the device, not as interference", () => {
  // P loses frames with W1, W2, W3; those three talk to each other cleanly. X ↔ Y is plain interference.
  const r = (source: string, target: string, frameErrorRate: number) => ({ source, target, type: "router" as const, lqIn: 3, lqOut: 3, rssi: -65, frameErrorRate });
  const g: Graph = {
    networks: [{ name: "Home", extPanId: "AA", collectedAt: 1_000 }],
    nodes: ["P", "W1", "W2", "W3", "X", "Y"].map((id) => node(id)),
    links: [r("P", "W1", 0.4), r("P", "W2", 0.3), r("P", "W3", 0.25), r("W1", "W2", 0), r("W2", "W3", 0.02), r("W1", "W3", 0.01), r("X", "Y", 0.3)],
    builtAt: 0,
  };
  const res = diagnose(input({ graph: g }));
  const dev = res.findings.find((f) => f.code === "device_errors");
  assert.deepEqual(dev?.nodes, ["P"]);
  assert.deepEqual(dev?.params, { name: "P", count: 3, total: 3, fer: 32, clean: 1 });
  const inter = res.findings.find((f) => f.code === "interference");
  assert.deepEqual(inter?.links, [["X", "Y"]]);

  // when the neighbours are just as bad among themselves, it is the place, not the device
  const noisy: Graph = { ...g, links: g.links.map((l) => (l.source.startsWith("W") ? { ...l, frameErrorRate: 0.2 } : l)) };
  const res2 = diagnose(input({ graph: noisy }));
  assert.ok(!codes(res2).includes("device_errors"));
  assert.equal(res2.findings.find((f) => f.code === "interference")?.params?.count, 7);
});

test("a router that only shows up in route tables is not called lonely", () => {
  const g: Graph = {
    ...graph,
    nodes: [...graph.nodes, node("router:AA:21", { name: "Router 0x5400", counters: undefined })],
  };
  const r = diagnose(input({ graph: g }));
  assert.ok(!r.findings.some((f) => f.code === "lonely_router" && f.nodes.includes("router:AA:21")));
  // a router that answered with no good links is
  const g2: Graph = { ...graph, nodes: [...graph.nodes, node("E")] };
  assert.ok(diagnose(input({ graph: g2 })).findings.some((f) => f.code === "lonely_router" && f.nodes.includes("E")));
});

test("acknowledging the findings is remembered and can be undone", () => {
  const h = new History(undefined);
  assert.equal(h.acknowledgedAt(), undefined);
  h.acknowledge(5_000);
  assert.equal(h.acknowledgedAt(), 5_000);
  h.acknowledge(undefined);
  assert.equal(h.acknowledgedAt(), undefined);
});

test("health score: one device costs at most the cap, known problems nothing", async () => {
  const { healthScore, DEVICE_CAP } = await import("../src/server/doctor.ts");
  const f = (code: string, severity: "critical" | "warning", nodes: string[], known = false) => ({ code, severity, nodes, known });
  // a lamp with a critical and two warnings: capped, not 30
  assert.equal(healthScore([f("restarts", "critical", ["lamp"]), f("parent_changes", "warning", ["lamp"]), f("offline", "warning", ["lamp"])]), 100 - DEVICE_CAP);
  // problems of the whole mesh count in full
  assert.equal(healthScore([f("interference", "warning", ["a", "b"]), f("omr_changed", "warning", [])]), 88);
  // known: free
  assert.equal(healthScore([f("restarts", "critical", ["lamp"], true)]), 100);
});

test("findings of devices marked as known are flagged and sorted last", () => {
  const r = diagnose(input({ restarts: new Map([["lamp1", 12]]), known: new Set(["lamp1"]) }));
  const restart = r.findings.find((f) => f.code === "restarts");
  assert.equal(restart?.known, true);
  assert.equal(r.findings.at(-1)?.known, true);
  const plain = diagnose(input({ restarts: new Map([["lamp1", 12]]) }));
  assert.ok(r.score > plain.score);
});

test("known problems are stored, replaced and expire", () => {
  const h = new History(undefined);
  h.setKnown({ id: "matter:54", matterNodeId: 54, reason: "wird ersetzt", at: 1, until: 10_000 });
  assert.deepEqual(h.known(5_000).map((k) => k.reason), ["wird ersetzt"]);
  h.setKnown({ id: "matter:54", matterNodeId: 54, reason: "Reklamation", at: 2 });
  assert.deepEqual(h.known(20_000).map((k) => [k.reason, k.until]), [["Reklamation", undefined]]);
  h.setKnown({ id: "x", reason: "kurz", at: 1, until: 100 });
  assert.equal(h.known(200).length, 1);
  assert.ok(h.clearKnown("matter:54"));
  assert.equal(h.known().length, 0);
});

test("a leader that loses many frames or falls silent is reported", () => {
  const r = (source: string, target: string, frameErrorRate: number) => ({ source, target, type: "router" as const, lqIn: 3, lqOut: 3, rssi: -65, frameErrorRate });
  const mesh = (silent: boolean, fer: number): Graph => ({
    networks: [{ name: "Home", extPanId: "AA", collectedAt: 1_000 }],
    nodes: [node("L", { role: "leader", name: "Living room TV", silent }), node("A"), node("B"), node("C")],
    links: [r("L", "A", fer), r("L", "B", fer), r("L", "C", fer), r("A", "B", 0), r("B", "C", 0), r("A", "C", 0)],
    builtAt: 0,
  });
  const lossy = diagnose(input({ graph: mesh(false, 0.45) }));
  const f = lossy.findings.find((x) => x.code === "leader_unhealthy");
  assert.equal(f?.severity, "warning");
  assert.deepEqual(f?.params, { name: "Living room TV", silent: 0, fer: 45, count: 3 });
  // the same losses are not reported again as a device problem or interference
  assert.ok(!codes(lossy).includes("device_errors"));
  assert.ok(!codes(lossy).includes("interference"));
  // silent and lossy: critical
  assert.equal(diagnose(input({ graph: mesh(true, 0.45) })).findings.find((x) => x.code === "leader_unhealthy")?.severity, "critical");
  // healthy leader
  assert.ok(diagnose(input({ graph: mesh(false, 0.02) })).passed.includes("leader_unhealthy"));
});

test("available firmware updates are listed, betas separately", () => {
  const g: Graph = {
    ...graph,
    nodes: [
      ...graph.nodes,
      node("M", { name: "Motion", device: { update: { version: "1.1.4", beta: false } } }),
      node("T", { name: "Climate", device: { betaUpdate: { version: "1.2.2", beta: true } } }),
    ],
  };
  const f = diagnose(input({ graph: g })).findings.find((x) => x.code === "updates_available");
  assert.equal(f?.severity, "info");
  assert.deepEqual(f?.params, { count: 1, names: "Motion → 1.1.4", beta: 1, betaNames: "Climate → 1.2.2" });
});

test("a border router radio on beta firmware is noted", () => {
  const g: Graph = {
    ...graph,
    nodes: graph.nodes.map((n) =>
      n.id === "BR"
        ? { ...n, radio: { otbr: "OPENTHREAD/x", rcp: "SL-OPENTHREAD/3.1.1.0_GitHub-x; EFR32", stick: "ZBT-2", channel: "beta" as const, stable: { version: "2.7.2.0", url: "u" }, at: 0 } }
        : n,
    ),
  };
  const f = diagnose(input({ graph: g })).findings.find((x) => x.code === "radio_firmware");
  assert.deepEqual(f?.params, { name: "BR", stick: "ZBT-2", installed: "3.1.1.0", channel: "beta", stable: "2.7.2.0" });
  assert.ok(diagnose(input()).passed.includes("radio_firmware"));
});

test("a device changing its id is the same device: no joined or left, restarts still counted", () => {
  const h = new History(undefined);
  const mesh = (id: string, rebootCount: number): Graph => ({
    networks: [{ name: "Home", extPanId: "AA", collectedAt: 1 }],
    nodes: [node("R"), node(id, { kind: "matter", matterNodeId: 5, name: "Lamp", device: { rebootCount } })],
    links: [],
    builtAt: 0,
  });
  h.record(mesh("matter:5", 3), undefined, 1_000);
  assert.deepEqual(h.record(mesh("AAAA", 3), undefined, 2_000), []);
  const back = h.record(mesh("matter:5", 4), undefined, 3_000);
  assert.deepEqual(back.map((e) => [e.type, e.detail]), [["restart", "1"]]);
});

test("extended addresses of Matter devices are remembered", () => {
  const h = new History(undefined);
  h.rememberMatterIds({ networks: [], nodes: [node("AAAA", { matterNodeId: 5, extAddress: "AAAA" }), node("matter:6", { matterNodeId: 6 })], links: [], builtAt: 0 });
  assert.deepEqual([...h.matterIds()], [[5, "AAAA"]]);
});

test("an info finding marked as done stays away until its content changes", () => {
  const net = (channel: number) => ({ dataset: { channel }, partitions: [], omrPrefixes: [], borderRouters: [] }) as unknown as NetworkInfo;
  const first = diagnose(input({ network: net(25) })).findings.find((f) => f.code === "wifi_overlap")!;
  assert.ok(first.key && !first.known);
  const done = diagnose(input({ network: net(25), dismissed: new Set([first.key!]) }));
  const f = done.findings.find((x) => x.code === "wifi_overlap")!;
  assert.equal(f.known, true);
  assert.equal(f.dismissed, true);
  // another channel is another note
  assert.equal(diagnose(input({ network: net(15), dismissed: new Set([first.key!]) })).findings.find((x) => x.code === "wifi_overlap")?.known, undefined);
  // warnings cannot be marked as done
  const r = diagnose(input({ restarts: new Map([["lamp1", 4]]) }));
  assert.equal(r.findings.find((x) => x.code === "restarts")?.key, undefined);
});

test("notes marked as done are remembered and can be undone", () => {
  const h = new History(undefined);
  h.setDismissed("a|{}", true);
  assert.deepEqual([...h.dismissed()], ["a|{}"]);
  h.setDismissed("a|{}", false);
  assert.equal(h.dismissed().size, 0);
});

test("an old device left on the Matter server after a swap can be removed from its finding", () => {
  const replaced = [{ id: "old", name: "Essen 5", matterNodeId: 104, newId: "lamp1", newName: "Essen 5", at: 0 }];
  const f = diagnose(input({ graph: { ...graph, replaced } })).findings.find((x) => x.code === "replaced_leftover");
  assert.equal(f?.severity, "info");
  assert.deepEqual(f?.nodes, ["lamp1"]);
  assert.deepEqual(f?.action, { type: "remove_node", matterNodeId: 104 });
});

test("without the Matter server the diagnosis says so instead of calling the data old", () => {
  const old = 40 * 60_000;
  const stale = diagnose(input({ now: old }));
  assert.ok(codes(stale).includes("stale_diagnostics"));
  assert.ok(stale.passed.includes("matter_server_down"));
  const down = diagnose(input({ now: old, matterDown: 40 }));
  assert.equal(down.findings[0].code, "matter_server_down");
  assert.equal(down.findings[0].severity, "critical");
  assert.ok(!codes(down).includes("stale_diagnostics"));
  assert.ok(!down.passed.includes("stale_diagnostics"));
  // with one query an hour, 40 minutes are normal
  assert.ok(!codes(diagnose(input({ now: old, refreshMinutes: 60 }))).includes("stale_diagnostics"));
});

test("the collector reports a lost Matter server, also while the diagnostics are incomplete", () => {
  const make = () => {
    const c = new Collector({ diagRefresh: 300_000, poll: 60_000, actions: true, history: new History(undefined), log: () => {} });
    // the parts a test cannot reach from outside
    return c as unknown as { graph: Graph; health?: HealthReport; incomplete: boolean; matterDownSince?: number; examine(): void };
  };
  const found = (c: ReturnType<typeof make>) => c.health?.findings.map((f) => f.code) ?? [];
  const minutes = (n: number) => Date.now() - n * 60_000;

  // never connected: nothing to say at first, then only this
  const fresh = make();
  fresh.matterDownSince = minutes(1);
  fresh.examine();
  assert.equal(fresh.health, undefined);
  fresh.matterDownSince = minutes(5);
  fresh.examine();
  assert.deepEqual(found(fresh), ["matter_server_down"]);

  // lost while running, first with a complete and then with half a picture
  const c = make();
  c.graph = { ...graph, networks: [{ ...graph.networks[0], collectedAt: Date.now() }] };
  c.examine();
  const before = found(c);
  const score = c.health!.score;
  assert.ok(before.length && !before.includes("matter_server_down"));
  c.matterDownSince = minutes(5);
  c.examine();
  assert.equal(found(c)[0], "matter_server_down");
  assert.ok(c.health!.score < score);
  c.incomplete = true;
  c.examine();
  c.examine();
  assert.deepEqual(found(c).filter((x) => x === "matter_server_down").length, 1);
  c.matterDownSince = undefined;
  c.examine();
  assert.deepEqual(found(c), before);
  assert.equal(c.health!.score, score);
});

test("a note stays done when only its measured values move", () => {
  assert.equal(noteKey("quieter_channel", { current: 15, currentP90: -60, best: 25, bestP90: -90, gain: 30 }), noteKey("quieter_channel", { current: 15, currentP90: -64, best: 20, bestP90: -88, gain: 24 }));
  assert.notEqual(noteKey("quieter_channel", { current: 15 }), noteKey("quieter_channel", { current: 20 }));
  assert.equal(noteKey("asymmetric", { count: 2 }), noteKey("asymmetric", { count: 5 }));
  // anything else still makes it another note
  assert.notEqual(noteKey("low_battery", { percent: 10 }), noteKey("low_battery", { percent: 5 }));
});

test("notes marked as done by an earlier version stay done", () => {
  const h = new History(undefined);
  h.setDismissed('asymmetric|{"count":3}', true);
  h.setDismissed('wifi_overlap|{"channel":15}', true);
  new Collector({ diagRefresh: 300_000, poll: 60_000, actions: true, history: h, log: () => {} });
  assert.deepEqual([...h.dismissed()].sort(), ["asymmetric|{}", 'wifi_overlap|{"channel":15}']);
  assert.equal(currentNoteKey("no key at all"), "no key at all");
});

test("the Wi-Fi hint only comes up when a usual Wi-Fi channel is affected, and costs nothing", () => {
  const wifi = (channel: number) =>
    diagnose(input({ network: { dataset: { channel }, partitions: [], omrPrefixes: [], borderRouters: [] } as unknown as NetworkInfo })).findings.find((f) => f.code === "wifi_overlap");
  assert.equal(wifi(26), undefined);
  assert.ok(wifi(15));
  assert.equal(healthScore([wifi(15)!]), 100);
});
