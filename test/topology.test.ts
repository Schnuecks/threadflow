import { test } from "node:test";
import assert from "node:assert/strict";
import { buildGraph, extFromNumber, ip6, trafficRate, type DiagNetwork, type MatterNode, type RecentChild } from "../src/server/topology.ts";
import { parseLossless } from "../src/server/matter.ts";

// A small made-up mesh:
//   router 0x0400 (border router "Kitchen", leader)
//   router 0x0800 (Matter lamp, node 5)
//   router 0x0c00 (only referenced by the others, e.g. the border router the Matter server talks through)
//   child  0x0401 (Matter plug, node 6, a full Thread device under 0x0400)
//   node 7: sleepy sensor, parent 0x0800, not in the diagnostics
//   node 8: router-eligible device missing from the diagnostics, hears two routers
const EXT_BR = "AAAAAAAAAAAAAA01";
const EXT_LAMP = "AAAAAAAAAAAAAA02";
const EXT_PLUG = "AAAAAAAAAAAAAA03";
const EXT_HIDDEN = "AAAAAAAAAAAAAA04";

const route = (entries: [number, number, number][]) => ({
  entries: entries.map(([routerId, linkQualityIn, linkQualityOut]) => ({ routerId, linkQualityIn, linkQualityOut, routeCost: 1 })),
});

const diagnostics: DiagNetwork[] = [
  {
    networkName: "Home",
    extPanIdHex: "1111222233334444",
    collectedAt: 1_000,
    nodes: [
      {
        extMacAddress: EXT_BR,
        rloc16: 0x0400,
        leaderData: { partitionId: 42, leaderRouterId: 1 },
        route64: route([[2, 3, 2], [3, 1, 1]]),
        childTable: [{ childId: 1 }, { childId: 2 }],
        ipv6Addresses: ["FD000000000000000000000000000001"],
      },
      {
        extMacAddress: EXT_LAMP,
        rloc16: 0x0800,
        leaderData: { partitionId: 42, leaderRouterId: 1 },
        route64: route([[1, 2, 3], [3, 0, 0]]),
        childTable: [{ childId: 1 }],
        ipv6Addresses: ["FD00000000000000000000000000000A"],
      },
      { extMacAddress: EXT_PLUG, rloc16: 0x0401, mode: { ftd: true }, ipv6Addresses: ["FD00000000000000000000000000000B"] },
    ],
  },
];

const neighbor = (ext: bigint, rloc16: number, rssi: number, fer = 0, isChild = false) => ({
  "0": ext, "2": rloc16, "5": 3, "6": rssi, "8": fer, "13": isChild,
});

const nodes: MatterNode[] = [
  { node_id: 5, available: true, attributes: { "0/53/1": 5, "0/40/5": "Lamp", "0/40/1": "IKEA of Sweden", "0/40/3": "KAJPLATS E14", "0/53/7": [neighbor(BigInt("0x" + EXT_BR), 0x0400, -70, 12)] } },
  { node_id: 6, available: true, attributes: { "0/53/1": 4, "0/40/5": "", "0/40/3": "Smart Plug" } },
  { node_id: 7, available: false, attributes: { "0/53/1": 2, "0/40/5": "Sensor", "0/70/0": 1, "0/53/7": [neighbor(BigInt("0x" + EXT_LAMP), 0x0800, -80)] } },
  {
    node_id: 8,
    available: true,
    attributes: { "0/53/1": 5, "0/40/5": "Hidden", "0/53/7": [neighbor(BigInt("0x" + EXT_BR), 0x0400, -60), neighbor(BigInt("0x" + EXT_LAMP), 0x0800, -65)] },
  },
  // Not a Thread device: must not appear
  { node_id: 9, available: true, attributes: { "0/40/5": "Wi-Fi thing" } },
];

const addresses = new Map([
  [5, ["fd00::a"]],
  [6, ["fd00::b"]],
]);

const graph = buildGraph({
  diagnostics,
  borderRouters: [{ extAddressHex: EXT_BR, hostname: "Kitchen.local", vendorName: "Apple", modelName: "BorderRouter" }],
  nodes,
  addresses,
  knownRouters: [{ extAddress: EXT_HIDDEN.toLowerCase(), rloc16: 0x0c00 }],
  now: 5,
});
const node = (id: string) => graph.nodes.find((n) => n.id === id)!;
const link = (a: string, b: string) => graph.links.find((l) => (l.source === a && l.target === b) || (l.source === b && l.target === a));

test("routers from the diagnostics, named after border router or Matter label", () => {
  assert.equal(node(EXT_BR).name, "Kitchen");
  assert.equal(node(EXT_BR).kind, "border_router");
  assert.equal(node(EXT_BR).role, "leader");
  assert.equal(node(EXT_LAMP).name, "Lamp");
  assert.equal(node(EXT_LAMP).matterNodeId, 5);
  assert.equal(node(EXT_LAMP).role, "router");
  assert.deepEqual(graph.networks, [{ name: "Home", extPanId: "1111222233334444", partitionId: 42, leaderRouterId: 1, collectedAt: 1_000 }]);
});

test("a full Thread child from the diagnostics hangs off its parent router", () => {
  assert.equal(node(EXT_PLUG).role, "reed");
  assert.equal(node(EXT_PLUG).name, "Smart Plug (6)");
  assert.equal(link(EXT_BR, EXT_PLUG)?.type, "child");
});

test("a router only referenced by others is added from the known routers", () => {
  const hidden = node(EXT_HIDDEN);
  assert.equal(hidden.rloc16, 0x0c00);
  assert.equal(hidden.role, "router");
  assert.equal(link(EXT_BR, EXT_HIDDEN)?.lqIn, 1);
  // 0x0800 cannot hear 0x0c00 (link quality 0): no link
  assert.equal(link(EXT_LAMP, EXT_HIDDEN), undefined);
});

test("router links keep link quality from the source's point of view", () => {
  const l = link(EXT_BR, EXT_LAMP)!;
  assert.equal(l.type, "router");
  const fromBr = l.source === EXT_BR;
  assert.equal(fromBr ? l.lqIn : l.lqOut, 3);
  assert.equal(fromBr ? l.lqOut : l.lqIn, 2);
});

test("neighbor tables add RSSI and frame errors to existing links", () => {
  const l = link(EXT_BR, EXT_LAMP)!;
  assert.equal(l.rssi, -70);
  assert.equal(l.frameErrorRate, 0.12);
});

test("sleepy end device links to its only neighbor and lowers the parent's hidden child count", () => {
  const sensor = node("matter:7");
  assert.equal(sensor.role, "sleepy_end_device");
  assert.equal(sensor.available, false);
  const l = link(EXT_LAMP, "matter:7")!;
  assert.equal(l.type, "child");
  assert.equal(l.rssi, -80);
  assert.equal(node(EXT_LAMP).hiddenChildren, 0);
  // the border router had 2 children, one of them is the plug
  assert.equal(node(EXT_BR).hiddenChildren, 1);
});

test("a device with several neighbors and no diagnostics gets no guessed parent", () => {
  assert.equal(node("matter:8").role, "unknown");
  assert.equal(graph.links.filter((l) => l.source === "matter:8" || l.target === "matter:8").length, 0);
});

test("non-Thread Matter devices are left out", () => {
  assert.equal(graph.nodes.some((n) => n.matterNodeId === 9), false);
  assert.equal(graph.nodes.length, 6);
});

test("ip6 normalises both notations", () => {
  assert.equal(ip6("fd00::a"), "FD00000000000000000000000000000A");
  assert.equal(ip6("fd00:0:0:0:0:0:0:a%wpan0"), "FD00000000000000000000000000000A");
  assert.equal(ip6("FD00000000000000000000000000000A"), "FD00000000000000000000000000000A");
});

test("extended addresses survive JSON parsing as BigInt", () => {
  const parsed = parseLossless('{"0": 12297829382473034410}');
  assert.equal(typeof parsed["0"], "bigint");
  assert.equal(extFromNumber(parsed["0"]), "AAAAAAAAAAAAAAAA");
  assert.equal(extFromNumber(1.5), undefined);
});

test("traffic rate: packets per minute, nothing for restarts or the same snapshot", () => {
  assert.equal(trafficRate({ packets: 100, at: 0 }, { packets: 400, at: 300_000 }), 60);
  assert.equal(trafficRate({ packets: 100, at: 0 }, { packets: 101, at: 120_000 }), 0.5);
  assert.equal(trafficRate({ packets: 500, at: 0 }, { packets: 20, at: 300_000 }), undefined);
  assert.equal(trafficRate({ packets: 100, at: 0 }, { packets: 200, at: 10_000 }), undefined);
  assert.equal(trafficRate(undefined, { packets: 200, at: 10_000 }), undefined);
});

test("diagnostics that shrank to less than half look incomplete", async () => {
  const { looksIncomplete } = await import("../src/server/collector.ts");
  assert.equal(looksIncomplete(0, 1), true); // first start, cache with one router
  assert.equal(looksIncomplete(17, 7), true);
  assert.equal(looksIncomplete(17, 12), false);
  assert.equal(looksIncomplete(3, 2), false);
  // a mesh known to have one router is complete with one, but not with none
  assert.equal(looksIncomplete(1, 1), false);
  assert.equal(looksIncomplete(1, 0), true);
});

test("a small result that stays is taken as the real mesh", async () => {
  const { staysSmall } = await import("../src/server/collector.ts");
  assert.equal(staysSmall(0, 1, 1), false);
  assert.equal(staysSmall(0, 1, 2), true); // border router with a few sensors
  assert.equal(staysSmall(17, 7, 2), true);
  // a big mesh down to one router: wait longer before every device counts as gone
  assert.equal(staysSmall(17, 1, 2), false);
  assert.equal(staysSmall(17, 1, 5), true);
  assert.equal(staysSmall(17, 0, 99), false);
});

test("the own border router counts even when the diagnostics leave it out", async () => {
  const { meshRouters } = await import("../src/server/collector.ts");
  assert.equal(meshRouters(diagnostics, { state: "leader", rloc16: "0xf800" }), 3);
  assert.equal(meshRouters(diagnostics, { state: "router", rloc16: "0x0800" }), 2);
  assert.equal(meshRouters(diagnostics, { state: "child", rloc16: "0x0805" }), 2);
  assert.equal(meshRouters([], { state: "leader", rloc16: "0xf800" }), 1);
});

test("router count for the quick retry ignores children", async () => {
  const { routerCount } = await import("../src/server/collector.ts");
  assert.equal(routerCount(diagnostics), 2);
  assert.equal(routerCount([]), 0);
});

test("the own border router attached as a child hangs off its parent", () => {
  const g = buildGraph({
    diagnostics,
    borderRouters: [{ extAddressHex: "BBBBBBBBBBBBBB01", hostname: "ot1ab188ed8a1a4c32.local", vendorName: "OpenThread", modelName: "BorderRouter" }],
    nodes: [],
    addresses: new Map(),
    knownRouters: [{ extAddress: "bbbbbbbbbbbbbb01", rloc16: 0x0805 }],
  });
  const otbr = g.nodes.find((n) => n.id === "BBBBBBBBBBBBBB01")!;
  assert.equal(otbr.name, "OpenThread BR");
  assert.equal(otbr.kind, "border_router");
  assert.equal(otbr.role, "reed");
  assert.ok(g.links.some((l) => l.source === EXT_LAMP && l.target === otbr.id && l.type === "child"));
});

test("routers matched to a Matter node have a live radio; failed reads are carried over", () => {
  const g = buildGraph({ diagnostics, borderRouters: [], nodes, addresses, unresponsive: new Map([[5, 2]]) });
  const lamp = g.nodes.find((n) => n.matterNodeId === 5)!;
  assert.equal(lamp.threadAlive, true);
  assert.equal(lamp.unresponsive, 2);
  // vendor and model come from the Matter device, also for routers found in the diagnostics
  assert.equal(lamp.vendor, "IKEA of Sweden");
  assert.equal(lamp.model, "KAJPLATS E14");
  assert.equal(g.nodes.find((n) => n.matterNodeId === 7)!.threadAlive, undefined);
});

test("a router that falls silent keeps its last known identity and name", () => {
  // the lamp stops answering (e.g. during an update); the border router still routes to it
  const quiet: DiagNetwork[] = [{ ...diagnostics[0], nodes: (diagnostics[0].nodes ?? []).filter((n) => n.extMacAddress !== EXT_LAMP) }];
  const g = buildGraph({
    diagnostics: quiet,
    borderRouters: [],
    nodes,
    addresses,
    recentRouters: [{ extAddress: EXT_LAMP.toLowerCase(), rloc16: 0x0800, name: "Lamp", kind: "matter", matterNodeId: 5 }],
  });
  const lamp = g.nodes.find((n) => n.rloc16 === 0x0800)!;
  assert.equal(lamp.id, EXT_LAMP);
  assert.equal(lamp.silent, true);
  assert.equal(lamp.name, "Lamp");
  assert.equal(lamp.matterNodeId, 5);
  // not a second time as a Matter device
  assert.equal(g.nodes.filter((n) => n.matterNodeId === 5).length, 1);
  // without that knowledge it stays an anonymous router
  const anon = buildGraph({ diagnostics: quiet, borderRouters: [], nodes, addresses }).nodes.find((n) => n.rloc16 === 0x0800)!;
  assert.match(anon.name, /^Router 0x0800$/);
});

test("a child without Matter keeps its place when it does not answer", () => {
  const EXT = "AAAAAAAAAAAAAA0C";
  const net = (over: Partial<NonNullable<DiagNetwork["nodes"]>[number]>[]): DiagNetwork[] => [
    { ...diagnostics[0], nodes: (diagnostics[0].nodes ?? []).map((n) => ({ ...n, ...over.find((o) => o.extMacAddress === n.extMacAddress) })) },
  ];
  const listed = net([{ extMacAddress: EXT_LAMP, childTable: [{ childId: 1 }, { childId: 9 }] }]);
  const answering: DiagNetwork[] = [{ ...listed[0], nodes: [...listed[0].nodes!, { extMacAddress: EXT, rloc16: 0x0809, mode: { ftd: true } }] }];
  const build = (diag: DiagNetwork[], recentChildren?: RecentChild[]) => buildGraph({ diagnostics: diag, borderRouters: [], nodes, addresses, recentChildren, now: 5 });

  // a child is no router
  const seen = build(answering).nodes.find((n) => n.id === EXT)!;
  assert.equal(seen.name, "Device 0x0809");
  assert.equal(seen.role, "reed");
  assert.equal(seen.silent, undefined);

  const recent: RecentChild[] = [{ extAddress: EXT, rloc16: 0x0809, network: seen.network!, name: seen.name, kind: "thread", role: "reed" }];
  const parents = (g: ReturnType<typeof build>) => g.links.filter((l) => l.target === EXT || l.source === EXT).map((l) => [l.source, l.type]);
  // answering: nothing changes
  assert.deepEqual(build(answering, recent), build(answering));
  // silent, but its router still lists it
  const quiet = build(listed, recent);
  const n = quiet.nodes.find((x) => x.id === EXT)!;
  assert.equal(n.silent, true);
  assert.equal(n.name, "Device 0x0809");
  assert.deepEqual(parents(quiet), [[EXT_LAMP, "child"]]);
  assert.equal(quiet.nodes.find((x) => x.id === EXT_LAMP)!.hiddenChildren, build(listed).nodes.find((x) => x.id === EXT_LAMP)!.hiddenChildren! - 1);
  // its router no longer lists it: it moved somewhere
  const moved = build(diagnostics, recent);
  assert.equal(moved.nodes.find((x) => x.id === EXT)!.silent, true);
  assert.deepEqual(parents(moved), []);
  // a border router that is not announced any more either is gone; so is everything without its network
  assert.equal(build(listed, [{ ...recent[0], kind: "border_router" }]).nodes.some((x) => x.id === EXT), false);
  assert.equal(build([], recent).nodes.some((x) => x.id === EXT), false);
});

test("radio queries are shifted by up to a tenth of the interval, at most five minutes", async () => {
  const { diagJitter } = await import("../src/server/collector.ts");
  assert.equal(diagJitter(3_600_000, 1), 300_000);
  assert.equal(diagJitter(3_600_000, 0), -300_000);
  assert.equal(diagJitter(300_000, 1), 30_000);
  assert.equal(diagJitter(300_000, 0.5), 0);
});

test("a Matter device missing from the diagnostics keeps the id it had there", () => {
  const known = "AAAAAAAAAAAAAA07";
  const g = buildGraph({ diagnostics, borderRouters: [], nodes, addresses, knownIds: new Map([[7, known]]) });
  const sensor = g.nodes.find((n) => n.matterNodeId === 7)!;
  assert.equal(sensor.id, known);
  assert.equal(sensor.extAddress, known);
  // still treated as missing from the diagnostics: its one neighbour is its parent
  assert.ok(g.links.some((l) => l.type === "child" && l.target === known));
  // unknown devices stay as they were
  assert.equal(g.nodes.find((n) => n.matterNodeId === 8)!.id, "matter:8");
});

test("a router's neighbour table names its children, also those missing from the diagnostics", () => {
  const child = "AAAAAAAAAAAAAA08";
  const withChild = nodes.map((n) =>
    n.node_id === 5 ? { ...n, attributes: { ...n.attributes, "0/53/7": [...(n.attributes["0/53/7"] as unknown[]), neighbor(BigInt("0x" + child), 0x0802, -50, 0, true)] } } : n,
  );
  const g = buildGraph({ diagnostics, borderRouters: [], nodes: withChild, addresses, knownIds: new Map([[8, child]]) });
  const l = g.links.find((x) => x.target === child);
  assert.equal(l?.type, "child");
  assert.equal(l?.source, EXT_LAMP);
  // the weaker of what both sides report
  assert.equal(l?.rssi, -65);
});

test("two Thread networks using the same RLOC16 stay apart", () => {
  const net = (extPanIdHex: string, ext: string): DiagNetwork => ({
    networkName: extPanIdHex,
    extPanIdHex,
    collectedAt: 1,
    nodes: [{ extMacAddress: ext, rloc16: 0x0400, leaderData: { partitionId: 1, leaderRouterId: 1 }, route64: route([[2, 3, 3]]) }],
  });
  const A = "1111222233334444";
  const B = "5555666677778888";
  // a sensor that only knows its parent by RLOC16; it says which network it is in
  const sensor = (node_id: number, pan: string): MatterNode => ({
    node_id,
    available: true,
    attributes: { "0/53/1": 2, "0/53/4": BigInt(`0x${pan}`), "0/40/5": `Sensor ${node_id}`, "0/53/7": [neighbor(0x99n, 0x0400, -70)] },
  });
  const g = buildGraph({
    diagnostics: [net(A, "AAAAAAAAAAAAAA01"), net(B, "BBBBBBBBBBBBBB01")],
    borderRouters: [],
    nodes: [sensor(1, A), sensor(2, B)],
    addresses: new Map(),
    // the own border router did not answer; it is router 2 in network A, not in B
    knownRouters: [{ extAddress: "AAAAAAAAAAAAAA02", rloc16: 0x0800, network: A.toLowerCase() }],
  });
  const parent = (matterNodeId: number) => {
    const id = g.nodes.find((n) => n.matterNodeId === matterNodeId)!.id;
    return g.links.filter((l) => l.source === id || l.target === id).map((l) => (l.source === id ? l.target : l.source));
  };
  assert.deepEqual(parent(1), ["AAAAAAAAAAAAAA01"]);
  assert.deepEqual(parent(2), ["BBBBBBBBBBBBBB01"]);
  assert.equal(g.nodes.find((n) => n.id === "AAAAAAAAAAAAAA02")?.network, A);
  assert.ok(g.nodes.some((n) => n.id === `router:${B}:2`));
});

test("a hung device without a known address is recognised by its radio", () => {
  const lamp = nodes.map((n) => (n.node_id === 5 ? { ...n, available: false } : n));
  const build = (knownIds?: Map<number, string>) => buildGraph({ diagnostics, borderRouters: [], nodes: lamp, addresses: new Map([[6, ["fd00::b"]]]), knownIds });
  const found = build(new Map([[5, EXT_LAMP]])).nodes.filter((n) => n.matterNodeId === 5);
  assert.deepEqual(found.map((n) => [n.id, n.available, n.threadAlive]), [[EXT_LAMP, false, true]]);
  // never seen before: stays on its own
  assert.equal(build().nodes.find((n) => n.matterNodeId === 5)?.id, "matter:5");
});
