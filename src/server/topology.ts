// Builds the mesh graph from what the Matter server knows. Pure function, no I/O, so it can be
// tested with recorded data.
//
// Sources and what they contribute:
// - Thread network diagnostics (MeshCoP, collected by the Matter server): every router of the mesh
//   with its route table (link quality to the other routers) and the number of children
// - Border routers announced via mDNS: names for routers that are border routers
// - Matter nodes: names, availability, the role of end devices and the neighbor table
//   (RSSI and frame errors per neighbor), from the Thread Network Diagnostics cluster (0/53)

import type { Graph, GraphLink, GraphNode, Role, ThreadNetwork } from "../shared/graph.ts";

/** One router from `get_thread_diagnostics` */
export interface DiagRouter {
  extMacAddress: string;
  rloc16: number;
  mode?: { rxOnWhenIdle?: boolean; ftd?: boolean };
  route64?: { entries?: { routerId: number; linkQualityIn: number; linkQualityOut: number; routeCost: number }[] };
  leaderData?: { partitionId?: number; leaderRouterId?: number };
  ipv6Addresses?: string[];
  childTable?: { childId: number; mode?: { rxOnWhenIdle?: boolean } }[];
  macCounters?: { ifInErrors?: number; ifOutErrors?: number; ifInUcastPkts?: number; ifOutUcastPkts?: number };
  mleCounters?: { parentChanges?: number; partitionIdChanges?: number; attachAttempts?: number };
  vendorName?: string;
  vendorModel?: string;
  threadStackVersion?: string;
}

export interface DiagNetwork {
  networkName?: string;
  extPanIdHex?: string;
  collectedAt?: number;
  nodes?: DiagRouter[];
}

export interface BorderRouter {
  extAddressHex?: string;
  hostname?: string;
  vendorName?: string;
  modelName?: string;
  networkName?: string;
  extendedPanIdHex?: string;
  partitionIdHex?: string;
  threadVersion?: string;
  /** How the Matter server learned about it: meshcop and/or trel (mDNS services) */
  sources?: string[];
}

export interface MatterNode {
  node_id: number;
  available: boolean;
  attributes: Record<string, unknown>;
}

/** Packet counters of a router at one point in time */
export interface TrafficSample {
  packets: number;
  at: number;
}

/**
 * Packets per minute from two counter readings. Undefined when the readings are too close together,
 * from the same snapshot, or the counter went backwards (the device restarted).
 */
export function trafficRate(prev: TrafficSample | undefined, cur: TrafficSample): number | undefined {
  if (!prev || cur.at - prev.at < 30_000) return undefined;
  const delta = cur.packets - prev.packets;
  if (delta < 0) return undefined;
  return Math.round((delta / (cur.at - prev.at)) * 60_000 * 10) / 10;
}

/** A child of the mesh that is no Matter device, as it last answered the diagnostics */
export type RecentChild = Pick<GraphNode, "name" | "kind" | "role" | "vendor" | "model" | "threadStack"> & { extAddress: string; rloc16: number; network: string };

export interface TopologyInput {
  diagnostics: DiagNetwork[];
  borderRouters: BorderRouter[];
  nodes: MatterNode[];
  /** IPv6 addresses per Matter node id (any notation) */
  addresses: Map<number, string[]>;
  /** Consecutive failed Matter reads per node id */
  unresponsive?: Map<number, number>;
  /** Routers known from elsewhere, e.g. the OpenThread border router's REST API. The Matter server's
   *  diagnostics sometimes miss the border router it talks through. */
  knownRouters?: { extAddress: string; rloc16: number; network?: string }[];
  /** Extended address of Matter devices seen in earlier diagnostics: they keep it as their id when missing */
  knownIds?: Map<number, string>;
  /** Routers seen answering in earlier diagnostics, so one that falls silent keeps its name and identity */
  recentRouters?: { extAddress: string; rloc16: number; network?: string; name: string; kind: GraphNode["kind"]; matterNodeId?: number }[];
  /** Children without Matter seen answering in earlier diagnostics: some answer only now and then */
  recentChildren?: RecentChild[];
  /** Nodes whose neighbor table was read from the device. Links that rest on the Matter server's copy
   *  alone are marked; without this set every table counts as read. */
  readTables?: ReadonlySet<number>;
  now?: number;
}

// Thread Network Diagnostics cluster, endpoint 0
const ATTR_ROLE = "0/53/1";
const ATTR_EXT_PAN_ID = "0/53/4";
export const ATTR_NEIGHBORS = "0/53/7";
// Basic Information cluster
const ATTR_VENDOR = "0/40/1";
const ATTR_PRODUCT = "0/40/3";
const text = (v: unknown) => (v != null && String(v).trim() ? String(v).trim() : undefined);
/** Vendor and product name from the Basic Information cluster */
const matterVendor = (n: MatterNode) => text(n.attributes[ATTR_VENDOR]);
const matterModel = (n: MatterNode) => text(n.attributes[ATTR_PRODUCT]);
const ATTR_LABEL = "0/40/5";
// ICD Management cluster: present on devices that sleep most of the time
const ICD_PREFIX = "0/70/";

const CHILD_MASK = 0x1ff;
export const isChildRloc = (rloc16: number) => (rloc16 & CHILD_MASK) !== 0;
/** Id of a router that is only known from the routes of the others: who it is, nobody says */
const UNNAMED = "router:";
export const isUnnamed = (id: string) => id.startsWith(UNNAMED);
const hexRloc = (rloc16: number) => `0x${rloc16.toString(16).padStart(4, "0")}`;

const MATTER_ROLES: Record<number, Role> = { 2: "sleepy_end_device", 3: "end_device", 4: "reed", 5: "router", 6: "leader" };

export const hex = (s: unknown) => String(s ?? "").replace(/[^0-9a-f]/gi, "").toUpperCase();

/** Extended address from a neighbor table entry: a 64-bit number, BigInt if parsed losslessly */
export function extFromNumber(v: unknown): string | undefined {
  if (typeof v === "bigint") return v.toString(16).padStart(16, "0").toUpperCase();
  if (typeof v === "number" && Number.isSafeInteger(v)) return v.toString(16).padStart(16, "0").toUpperCase();
  if (typeof v === "string" && /^[0-9a-f]{16}$/i.test(v)) return v.toUpperCase();
  return undefined;
}

/** IPv6 address as 32 hex digits; diagnostics deliver them written out, the Matter server shortened with :: */
export function ip6(s: string): string {
  s = s.split("%")[0];
  if (/^[0-9a-f]{32}$/i.test(s)) return s.toUpperCase();
  const double = s.includes("::");
  const [head, tail = ""] = s.split("::");
  const h = head ? head.split(":") : [];
  const t = double && tail ? tail.split(":") : [];
  const groups = double ? [...h, ...Array(8 - h.length - t.length).fill("0"), ...t] : h;
  return groups.map((g) => g.padStart(4, "0")).join("").toUpperCase();
}

export const isThreadNode = (n: MatterNode) => n.attributes[ATTR_ROLE] != null;
export const isSleepy = (n: MatterNode) => Object.keys(n.attributes).some((k) => k.startsWith(ICD_PREFIX));

/** Lowest endpoint that has the Identify cluster (attribute `<ep>/3/0`) */
export function identifyEndpoint(n: MatterNode): number | undefined {
  const eps = Object.keys(n.attributes)
    .map((k) => /^(\d+)\/3\/0$/.exec(k))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => Number(m[1]));
  return eps.length ? Math.min(...eps) : undefined;
}

const num = (v: unknown) => (typeof v === "number" ? v : undefined);
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

export function deviceDetails(n: MatterNode): GraphNode["device"] {
  const a = n.attributes;
  const faults = a["0/53/62"];
  return {
    label: typeof a[ATTR_LABEL] === "string" ? String(a[ATTR_LABEL]) : undefined,
    softwareVersion: str(a["0/40/10"]),
    hardwareVersion: str(a["0/40/8"]),
    rebootCount: num(a["0/51/1"]),
    bootReason: num(a["0/51/4"]),
    channel: num(a["0/53/0"]),
    networkFaults: Array.isArray(faults) && faults.length ? faults.filter((f): f is number => typeof f === "number") : undefined,
    identifyEndpoint: identifyEndpoint(n),
    fabrics: num(a["0/62/3"]),
    supportedFabrics: num(a["0/62/2"]),
  };
}

export function matterName(n: MatterNode): string {
  const label = String(n.attributes[ATTR_LABEL] ?? "").trim();
  if (label) return label;
  const product = String(n.attributes[ATTR_PRODUCT] ?? "").trim();
  return product ? `${product} (${n.node_id})` : `Node ${n.node_id}`;
}

export function borderRouterName(b: BorderRouter): string {
  const host = String(b.hostname ?? "").replace(/\.local\.?$/, "");
  // Host names like ot0123456789abcdef or gw2-0123456789ab are generated, others were chosen by
  // the user (an Apple device's name, for example)
  const generated = !host || /^[a-z]{0,4}\d?-?[0-9a-f]{12,16}$/i.test(host);
  if (!generated) return host;
  if (b.vendorName === "OpenThread") return "OpenThread BR";
  if (b.vendorName && b.modelName) return `${b.vendorName} ${b.modelName}`;
  return host || b.modelName || "Border router";
}

interface NeighborEntry {
  ext?: string;
  rloc16?: number;
  lqi?: number;
  rssi?: number;
  frameErrorRate?: number;
  isChild: boolean;
}

function neighbors(n: MatterNode): NeighborEntry[] {
  const table = n.attributes[ATTR_NEIGHBORS];
  if (!Array.isArray(table)) return [];
  return table.map((x: Record<string, unknown>) => ({
    ext: extFromNumber(x["0"]),
    rloc16: typeof x["2"] === "number" ? x["2"] : undefined,
    lqi: typeof x["5"] === "number" ? x["5"] : undefined,
    rssi: typeof x["6"] === "number" ? x["6"] : undefined,
    // FrameErrorRate is in percent (0–100)
    frameErrorRate: typeof x["8"] === "number" ? x["8"] / 100 : undefined,
    isChild: x["13"] === true,
  }));
}

export function buildGraph(input: TopologyInput): Graph {
  const nodes = new Map<string, GraphNode>();
  const links = new Map<string, GraphLink>();
  const networks: ThreadNetwork[] = [];

  const brByExt = new Map(input.borderRouters.filter((b) => b.extAddressHex).map((b) => [hex(b.extAddressHex), b]));
  const threadNodes = input.nodes.filter(isThreadNode);

  // Matter nodes by IPv6 address, to recognise routers from the diagnostics
  const matterByAddr = new Map<string, MatterNode>();
  for (const n of threadNodes) for (const a of input.addresses.get(n.node_id) ?? []) matterByAddr.set(ip6(a), n);
  // One that does not answer has no address to compare; its radio may still be known from before
  const matterByExt = new Map<string, MatterNode>();
  for (const n of threadNodes) {
    const ext = input.knownIds?.get(n.node_id);
    if (ext && !input.addresses.has(n.node_id)) matterByExt.set(hex(ext), n);
  }

  // Which graph node a Matter node ended up as
  const idOfMatter = new Map<number, string>();
  // An RLOC16 is only unique within its Thread network: two networks easily use the same ones
  const idByRloc = new Map<string, string>();
  const rlocKey = (network: string, rloc16: number) => `${network}|${rloc16}`;
  const sameNetwork = (a: string | undefined, network: string) => !a || hex(a) === network;

  /** Child ids each router lists, by its address; missing if it sent no table */
  const childIds = new Map<string, Set<number>>();
  const linkKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

  // 1. Routers from the network diagnostics
  for (const net of input.diagnostics) {
    if (!net.nodes?.length) continue;
    const leader = net.nodes.find((r) => r.leaderData?.leaderRouterId != null)?.leaderData;
    const network = hex(net.extPanIdHex);
    networks.push({
      name: net.networkName ?? net.extPanIdHex ?? "Thread",
      extPanId: network,
      partitionId: leader?.partitionId,
      leaderRouterId: leader?.leaderRouterId,
      collectedAt: net.collectedAt,
    });
    const byRouterId = new Map<number, string>();
    for (const r of net.nodes) {
      const ext = hex(r.extMacAddress);
      const br = brByExt.get(ext);
      const mn = (r.ipv6Addresses ?? []).map((a) => matterByAddr.get(ip6(a))).find(Boolean) ?? matterByExt.get(ext);
      const isLeader = r.leaderData?.leaderRouterId === r.rloc16 >> 10;
      // The lower 9 bits of an RLOC16 are the child id; 0 means the device itself is a router.
      // Full Thread end devices (e.g. mains-powered lamps) answer the diagnostics as well.
      const isChild = isChildRloc(r.rloc16);
      if (r.childTable) childIds.set(ext, new Set(r.childTable.map((c) => c.childId)));
      const node: GraphNode = {
        id: ext,
        name: br ? borderRouterName(br) : mn ? matterName(mn) : `${isChild ? "Device" : "Router"} ${hexRloc(r.rloc16)}`,
        kind: br ? "border_router" : mn ? "matter" : "thread",
        role: isChild ? (r.mode?.ftd ? "reed" : "end_device") : isLeader ? "leader" : "router",
        available: mn ? mn.available : true,
        extAddress: ext,
        rloc16: r.rloc16,
        network,
        vendor: br?.vendorName ?? (mn ? matterVendor(mn) : undefined) ?? r.vendorName,
        model: br?.modelName ?? (mn ? matterModel(mn) : undefined) ?? r.vendorModel,
        matterNodeId: mn?.node_id,
        threadAlive: true,
        threadStack: r.threadStackVersion?.trim() || undefined,
        device: mn ? deviceDetails(mn) : undefined,
        counters: {
          rxErrors: r.macCounters?.ifInErrors,
          txErrors: r.macCounters?.ifOutErrors,
          rxPackets: r.macCounters?.ifInUcastPkts,
          txPackets: r.macCounters?.ifOutUcastPkts,
          parentChanges: r.mleCounters?.parentChanges,
          partitionChanges: r.mleCounters?.partitionIdChanges,
          attachAttempts: r.mleCounters?.attachAttempts,
        },
        hiddenChildren: r.childTable?.length ?? 0,
      };
      nodes.set(ext, node);
      if (mn) idOfMatter.set(mn.node_id, ext);
      idByRloc.set(rlocKey(network, r.rloc16), ext);
      if (!isChild) byRouterId.set(r.rloc16 >> 10, ext);
    }
    // Routers other routers have a route to, but that did not answer the diagnostics themselves
    for (const r of net.nodes)
      for (const e of r.route64?.entries ?? []) {
        if (byRouterId.has(e.routerId)) continue;
        const rloc16 = e.routerId << 10;
        const known = input.knownRouters?.find((k) => k.rloc16 === rloc16 && sameNetwork(k.network, network));
        // a router that answered before under this router id and has gone quiet (e.g. during an update)
        const recent = known ? undefined : input.recentRouters?.find((k) => k.rloc16 === rloc16 && sameNetwork(k.network, network) && !nodes.has(hex(k.extAddress)));
        const ext = known ? hex(known.extAddress) : recent ? hex(recent.extAddress) : `${UNNAMED}${network}:${e.routerId}`;
        const br = brByExt.get(ext);
        const mn = recent?.matterNodeId != null ? threadNodes.find((n) => n.node_id === recent.matterNodeId) : undefined;
        nodes.set(ext, {
          id: ext,
          name: br ? borderRouterName(br) : mn ? matterName(mn) : (recent?.name ?? `Router ${hexRloc(rloc16)}`),
          kind: br ? "border_router" : mn ? "matter" : (recent?.kind ?? "thread"),
          role: leader?.leaderRouterId === e.routerId ? "leader" : "router",
          available: mn ? mn.available : true,
          extAddress: known || recent ? ext : undefined,
          rloc16,
          network,
          vendor: br?.vendorName ?? (mn ? matterVendor(mn) : undefined),
          model: br?.modelName ?? (mn ? matterModel(mn) : undefined),
          matterNodeId: mn?.node_id,
          device: mn ? deviceDetails(mn) : undefined,
          silent: true,
          hiddenChildren: 0,
        });
        if (mn) idOfMatter.set(mn.node_id, ext);
        idByRloc.set(rlocKey(network, rloc16), ext);
        byRouterId.set(e.routerId, ext);
      }
    // Links of the routers that answered. A link to a router that did not answer is only known from
    // the answering side.
    for (const r of net.nodes) {
      const from = hex(r.extMacAddress);
      if (r.rloc16 & CHILD_MASK) {
        // Child: one link to its parent, the router with the same router id
        const parent = byRouterId.get(r.rloc16 >> 10);
        if (parent) {
          links.set(linkKey(parent, from), { source: parent, target: from, type: "child" });
          const p = nodes.get(parent)!;
          if (p.hiddenChildren) p.hiddenChildren--;
        }
        continue;
      }
      // Only pairs that hear each other directly (link quality > 0)
      for (const e of r.route64?.entries ?? []) {
        const to = byRouterId.get(e.routerId);
        if (!to || to === from || !(e.linkQualityIn > 0 || e.linkQualityOut > 0)) continue;
        const key = linkKey(from, to);
        const link = links.get(key) ?? { source: from < to ? from : to, target: from < to ? to : from, type: "router" as const };
        // lqIn/lqOut are stored from the point of view of `source`
        if (link.source === from) {
          link.lqIn = e.linkQualityIn;
          link.lqOut = e.linkQualityOut;
        } else {
          link.lqIn ??= e.linkQualityOut;
          link.lqOut ??= e.linkQualityIn;
        }
        links.set(key, link);
      }
    }
  }

  // Without any other hint a device belongs to the network, if there is just one
  const onlyNetwork = networks.length === 1 ? networks[0].extPanId : undefined;

  // 1b. Known devices attached as a child (the own border router after a restart, when the mesh
  //     already has enough routers): hang them off their parent router
  for (const k of input.knownRouters ?? []) {
    if (!(k.rloc16 & CHILD_MASK)) continue;
    const ext = hex(k.extAddress);
    if (nodes.has(ext)) continue;
    const network = k.network ? hex(k.network) : onlyNetwork;
    const parent = network != null ? idByRloc.get(rlocKey(network, k.rloc16 & ~CHILD_MASK)) : undefined;
    const br = brByExt.get(ext);
    nodes.set(ext, {
      id: ext,
      name: br ? borderRouterName(br) : `Device ${hexRloc(k.rloc16)}`,
      kind: br ? "border_router" : "thread",
      role: "reed",
      available: true,
      extAddress: ext,
      rloc16: k.rloc16,
      network,
      vendor: br?.vendorName,
      model: br?.modelName,
    });
    if (network != null) idByRloc.set(rlocKey(network, k.rloc16), ext);
    if (parent) {
      links.set(linkKey(parent, ext), { source: parent, target: ext, type: "child" });
      const p = nodes.get(parent)!;
      if (p.hiddenChildren) p.hiddenChildren--;
    }
  }

  // 1c. Children without Matter that answered lately but not this time: they stay, under their router
  //     unless that router no longer lists them (they moved, and nobody says where to)
  for (const k of input.recentChildren ?? []) {
    const ext = hex(k.extAddress);
    const network = hex(k.network);
    const br = brByExt.get(ext);
    // a border router that is no longer announced either is gone
    if (nodes.has(ext) || !networks.some((n) => n.extPanId === network) || (k.kind === "border_router" && !br)) continue;
    const { extAddress: _, ...last } = k;
    nodes.set(ext, { ...last, id: ext, extAddress: ext, name: br ? borderRouterName(br) : k.name, network, available: true, silent: true });
    const parent = idByRloc.get(rlocKey(network, k.rloc16 & ~CHILD_MASK));
    if (!parent || idByRloc.has(rlocKey(network, k.rloc16)) || childIds.get(parent)?.has(k.rloc16 & CHILD_MASK) === false) continue;
    idByRloc.set(rlocKey(network, k.rloc16), ext);
    links.set(linkKey(parent, ext), { source: parent, target: ext, type: "child" });
    const p = nodes.get(parent)!;
    if (p.hiddenChildren) p.hiddenChildren--;
  }

  // 2. Matter devices that are not routers in the diagnostics: end devices, or routers missing from
  //    an outdated diagnostics snapshot
  const missing = new Set<number>();
  for (const n of threadNodes) {
    if (idOfMatter.has(n.node_id)) continue;
    // Devices come and go from the diagnostics (a lamp changing between router and REED); the id stays
    const known = input.knownIds?.get(n.node_id);
    const id = known && !nodes.has(known) ? known : `matter:${n.node_id}`;
    missing.add(n.node_id);
    const matterRole = MATTER_ROLES[Number(n.attributes[ATTR_ROLE])];
    const sleepy = isSleepy(n);
    nodes.set(id, {
      id,
      name: matterName(n),
      kind: "matter",
      // The cluster's role attribute lags behind; a router missing from the diagnostics is shown
      // as unknown rather than with a role that may be stale
      role: sleepy ? "sleepy_end_device" : matterRole === "router" || matterRole === "leader" || !matterRole ? "unknown" : matterRole,
      available: n.available,
      matterNodeId: n.node_id,
      extAddress: id === known ? known : undefined,
      device: deviceDetails(n),
      vendor: matterVendor(n),
      model: matterModel(n),
    });
    idOfMatter.set(n.node_id, id);
  }

  // 3. Neighbor tables of the Matter devices: RSSI and frame errors on existing links, parent links
  //    of end devices
  const byExt = (ext?: string) => (ext && nodes.has(ext) ? ext : undefined);
  // Devices whose place the diagnostics know: an old table must not hang them off a second parent
  const placed = new Set([...links.values()].filter((l) => l.type === "child").map((l) => l.target));
  for (const n of nodes.values()) if (n.role === "router" || n.role === "leader") placed.add(n.id);
  for (const n of threadNodes) {
    const me = idOfMatter.get(n.node_id)!;
    const meNode = nodes.get(me)!;
    const isRouter = meNode.role === "router" || meNode.role === "leader";
    const network = meNode.network ?? extFromNumber(n.attributes[ATTR_EXT_PAN_ID]) ?? onlyNetwork;
    const table = neighbors(n);
    // A device that is neither a router nor in the diagnostics only gets a parent link if its
    // neighbor table names exactly one neighbor; REEDs list every router they hear.
    const parentKnown = missing.has(n.node_id) && table.length === 1;
    // Sleepy devices are never asked, their table comes with the subscription
    const cached = input.readTables && !input.readTables.has(n.node_id) && !isSleepy(n) ? { cached: true as const } : {};
    for (const x of table) {
      const other = byExt(x.ext) ?? (x.rloc16 != null && network != null ? idByRloc.get(rlocKey(network, x.rloc16)) : undefined);
      if (!other || other === me) continue;
      const key = linkKey(me, other);
      let link = links.get(key);
      if (!link) {
        if (isRouter && x.isChild) {
          if (cached.cached && placed.has(other)) continue;
          // A router names its own children for certain, also those missing from the diagnostics
          link = { source: me, target: other, type: "child", lqIn: x.lqi, ...cached };
          links.set(key, link);
          if (meNode.hiddenChildren) meNode.hiddenChildren--;
        } else {
          // Routers' links come from the route table, children of routers are counted there
          if (isRouter || x.isChild || !parentKnown) continue;
          link = { source: other, target: me, type: "child", lqIn: x.lqi, ...cached };
          links.set(key, link);
          const parent = nodes.get(other);
          if (parent?.hiddenChildren) parent.hiddenChildren--;
        }
      }
      if (x.rssi != null && x.rssi !== -128 && x.rssi !== 127) link.rssi = link.rssi == null ? x.rssi : Math.min(link.rssi, x.rssi);
      if (x.frameErrorRate != null) link.frameErrorRate = Math.max(link.frameErrorRate ?? 0, x.frameErrorRate);
    }
  }

  for (const n of nodes.values()) {
    const fails = n.matterNodeId != null ? input.unresponsive?.get(n.matterNodeId) : undefined;
    if (fails) n.unresponsive = fails;
  }
  return { networks, nodes: [...nodes.values()], links: [...links.values()], builtAt: input.now ?? Date.now() };
}
