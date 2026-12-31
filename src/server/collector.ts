// Keeps the picture of the mesh up to date: finds the Matter server and the border router,
// listens to node events and refreshes the Thread diagnostics on a timer.
//
// Radio traffic is kept low on purpose: the Matter server's cached diagnostics are read every
// minute, a fresh MeshCoP query and the neighbor tables only every `diagRefresh`. Sleepy devices
// are never polled; their neighbor table comes from the last subscription report.

import type { Graph, HealthReport, NetworkInfo, SourceStatus, SpectrumInfo } from "../shared/graph.ts";
import { blindFinding, currentNoteKey, diagnose, healthScore, LIMITS } from "./doctor.ts";
import { quietFor, type History } from "./history.ts";
import { entityMoves, findReplacements, goneDevices, setAsideReplaced } from "./replacements.ts";
import { buildNetwork, decodeDataset, type Dataset } from "./network.ts";
import { MatterClient } from "./matter.ts";
import { NeighborTables } from "./neighbors.ts";
import { otbrActiveDataset, otbrNode, otbrPending, type OtbrNode, type PendingChange } from "./otbr.ts";
import { commissionChecks, meshSnapshot } from "./commissioning.ts";
import { updatesFor, type Firmware } from "./firmware.ts";
import type { RadioFirmware } from "./radio.ts";
import { ATTR_NEIGHBORS, buildGraph, hex, isChildRloc, isSleepy, isThreadNode, trafficRate, type BorderRouter, type DiagNetwork, type MatterNode, type RecentChild, type TopologyInput, type TrafficSample } from "./topology.ts";

export interface CollectorOptions {
  /** Fixed Matter server URL; without it the usual places are tried */
  matterUrl?: string;
  /** Fixed border router REST URL; without it the OpenThread border routers on the network are tried */
  otbrUrl?: string;
  /** How often to refresh diagnostics and neighbor tables over the radio (ms) */
  diagRefresh: number;
  /** How often to read the cached state (ms) */
  poll: number;
  /** Whether management actions are allowed */
  actions: boolean;
  /** Where events and samples are remembered */
  history: History;
  /** Noise per channel from energy scans, if there are any */
  spectrum?: (allowed: number[] | undefined, current: number | undefined) => SpectrumInfo;
  /** Firmware releases from the Matter DCL */
  firmware?: Firmware;
  /** Software and radio firmware of the own OpenThread border router */
  radio?: RadioFirmware;
  /** Names people gave their devices elsewhere (Home Assistant), by Matter node id */
  deviceName?: (matterNodeId: number) => { name: string; area?: string } | undefined;
  /** Home Assistant entity id → Matter node, to recognise swaps; undefined while unknown */
  entityNodes?: () => Map<string, number> | undefined;
  log: (...args: unknown[]) => void;
}

const MATTER_CANDIDATES = [
  "ws://localhost:5580/ws",
  // Home Assistant add-on
  "ws://core-matter-server:5580/ws",
  "ws://matter-server:5580/ws",
  "ws://host.docker.internal:5580/ws",
];
const OTBR_PORT = 8081;
/** Quick second look when the diagnostics look broken */
const RETRY_AFTER = 60_000;

/** Routers (not children) in the diagnostics of all networks */
export const routerCount = (nets: DiagNetwork[]) =>
  nets.reduce((n, net) => n + (net.nodes ?? []).filter((r) => (r.rloc16 & 0x1ff) === 0).length, 0);

/** Up to a tenth of the interval earlier or later, at most five minutes either way */
export const diagJitter = (interval: number, random = Math.random()) => Math.round((random * 2 - 1) * Math.min(interval / 10, 300_000));

/** The same, plus the own border router when the diagnostics leave it out but its REST API says it routes */
export function meshRouters(nets: DiagNetwork[], otbr?: OtbrNode): number {
  const n = routerCount(nets);
  if (!otbr?.rloc16 || !["router", "leader"].includes(otbr.state ?? "")) return n;
  const rloc = parseInt(otbr.rloc16, 16);
  const own = nets.filter((net) => !otbr.extPanId || hex(net.extPanIdHex) === hex(otbr.extPanId));
  return own.some((net) => net.nodes?.some((r) => r.rloc16 === rloc)) ? n : n + 1;
}

/**
 * Hardly anything, or much less than usual: more likely a moment of change than the real mesh.
 * `usual` 0 means that the size of the mesh is not known yet.
 */
export const looksIncomplete = (usual: number, now: number) => (now < 2 ? !usual || now < usual : usual >= 4 && now < usual / 2);

/**
 * A result that looked incomplete but stays is the real mesh: a border router with a few sensors has
 * one router. Two queries in a row settle it; when a bigger mesh is down to one router, five.
 */
export const staysSmall = (usual: number, now: number, queries: number) => now > 0 && queries >= (now < 2 && usual >= 4 ? 5 : 2);

type Listener = (type: "graph" | "status" | "action" | "health" | "markers", data: unknown) => void;

export class Collector {
  graph: Graph = { networks: [], nodes: [], links: [], builtAt: 0 };
  network: NetworkInfo | undefined;
  health: HealthReport | undefined;
  private dataset: Dataset | undefined;
  private pending: PendingChange | undefined;
  private lastSnapshot = 0;
  /** The diagnostics look broken (empty or suddenly much smaller): no events and no new findings */
  private incomplete = false;
  /** Routers in the last complete diagnostics (0 = not known yet), and incomplete ones in a row since */
  private usualRouters: number;
  private smallInARow = 0;
  /** Since when the Matter server cannot be reached */
  private matterDownSince: number | undefined;
  private readonly startedAt = Date.now();
  /** Routers that answered the diagnostics lately, by network and RLOC16 */
  private recentRouters = new Map<string, NonNullable<TopologyInput["recentRouters"]>[number] & { at: number }>();
  /** Children without Matter that answered the diagnostics lately, by extended address */
  private recentChildren = new Map<string, RecentChild & { at: number }>();
  status: SourceStatus;

  private matter: MatterClient | undefined;
  private nodes = new Map<number, MatterNode>();
  private tables = new NeighborTables();
  private addresses = new Map<number, string[]>();
  private unresponsive = new Map<number, number>();
  private borderRouters: BorderRouter[] = [];
  private diagnostics: DiagNetwork[] = [];
  private otbr: OtbrNode | undefined;
  /** The border router was looked for once, found or not. Before that a graph would show it as a stranger */
  private otbrAsked = false;
  /** Last two counter readings per router (by extended address) and the rate between them */
  private traffic = new Map<string, { last: TrafficSample; rate?: number }>();
  private lastRadio = 0;
  /** Random shift of the next radio query, so it never falls into a fixed rhythm */
  private jitter = 0;
  private listeners = new Set<Listener>();
  private timer: NodeJS.Timeout | undefined;
  private rebuildTimer: NodeJS.Timeout | undefined;
  private busy = false;

  private opts: CollectorOptions;

  constructor(opts: CollectorOptions) {
    this.opts = opts;
    this.usualRouters = opts.history.lastRouters();
    // notes marked as done by an earlier version, whose keys held more than what makes them the same
    for (const key of opts.history.dismissed()) {
      const now = currentNoteKey(key);
      if (now === key) continue;
      opts.history.setDismissed(key, false);
      opts.history.setDismissed(now, true);
    }
    this.status = { matterServer: { connected: false }, borderRouter: { connected: false }, actions: opts.actions };
  }

  private serverStatus(client: MatterClient): SourceStatus["matterServer"] {
    return {
      url: client.url,
      connected: true,
      version: client.info?.sdk_version,
      bluetooth: Boolean(client.info?.bluetooth_enabled || client.info?.ble_proxy_enabled),
      threadCredentials: client.info?.thread_credentials_set,
    };
  }

  /** The Matter server learned the Thread credentials: show it without reconnecting */
  threadCredentialsSet() {
    if (this.matter?.info) this.matter.info.thread_credentials_set = true;
    if (this.matter?.connected) this.setStatus({ matterServer: this.serverStatus(this.matter) });
  }

  get serverInfo() {
    return this.matter?.connected ? this.matter.info : undefined;
  }

  get borderRouterUrl() {
    return this.status.borderRouter.connected ? this.status.borderRouter.url : undefined;
  }

  /** Raw sources for the network overview */
  get networkSources() {
    return { diagnostics: this.diagnostics, borderRouters: this.borderRouters, otbr: this.otbr };
  }

  /** Query fresh diagnostics over the radio now instead of waiting for the timer */
  async refreshNow() {
    this.lastRadio = 0;
    await this.tick();
  }

  /** A Matter node as the server knows it */
  node(nodeId: number): MatterNode | undefined {
    return this.nodes.get(nodeId);
  }

  /** Send a command to the connected Matter server */
  async command<T = unknown>(command: string, args: Record<string, unknown>, timeout?: number): Promise<T> {
    const matter = await this.connectMatter();
    return matter.command<T>(command, args, timeout);
  }

  subscribe(fn: Listener) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  start() {
    void this.tick();
    this.timer = setInterval(() => void this.tick(), this.opts.poll);
  }

  stop() {
    clearInterval(this.timer);
    this.matter?.close();
  }

  emit(type: "graph" | "status" | "action" | "health" | "markers", data: unknown) {
    for (const fn of this.listeners)
      try {
        fn(type, data);
      } catch (e) {
        this.opts.log(`Event ${type}: ${(e as Error).message}`);
      }
  }

  private setStatus(patch: Partial<SourceStatus>) {
    this.status = { ...this.status, ...patch };
    this.emit("status", this.status);
  }

  /** What to know before adding a device */
  commissionChecks() {
    const info = this.serverInfo;
    return commissionChecks({
      bluetooth: Boolean(info?.bluetooth_enabled || info?.ble_proxy_enabled),
      threadCredentials: Boolean(info?.thread_credentials_set),
      otbrApi: Boolean(this.borderRouterUrl),
      graph: this.graph,
      health: this.health,
    });
  }

  meshSnapshot() {
    return meshSnapshot(this.graph, this.health);
  }

  get history() {
    return this.opts.history;
  }

  /** Mark an info finding as done, or bring it back */
  dismiss(key: string, done: boolean) {
    this.opts.history.setDismissed(key, done);
    this.examine();
  }

  /** Past events no longer count (undefined: they count again); the doctor runs at once */
  acknowledge(at: number | undefined) {
    this.opts.history.acknowledge(at);
    this.examine();
  }

  /** Mark a device as a known problem (reason empty: remove the mark); false if there is no such device */
  markKnown(id: string, reason: string, until?: number): boolean {
    const n = this.graph.nodes.find((x) => x.id === id);
    if (!n) return false;
    const history = this.opts.history;
    for (const k of history.known()) if (k.id === n.id || (k.matterNodeId != null && k.matterNodeId === n.matterNodeId)) history.clearKnown(k.id);
    if (reason) history.setKnown({ id: n.id, matterNodeId: n.matterNodeId, reason, at: Date.now(), until });
    this.scheduleRebuild();
    return true;
  }

  /** Build the graph again from what is known, e.g. after names changed */
  rebuild() {
    this.scheduleRebuild();
  }

  private scheduleRebuild() {
    clearTimeout(this.rebuildTimer);
    // the first tick builds the graph as soon as it has everything
    if (!this.otbrAsked) return;
    this.rebuildTimer = setTimeout(() => {
      this.graph = buildGraph({
        diagnostics: this.diagnostics,
        borderRouters: this.borderRouters,
        nodes: [...this.nodes.values()],
        addresses: this.addresses,
        unresponsive: this.unresponsive,
        // the own border router, also when it is attached as a child and missing from the diagnostics
        knownRouters:
          this.otbr?.extAddress && this.otbr.rloc16 && ["router", "leader", "child"].includes(this.otbr.state ?? "")
            ? [{ extAddress: this.otbr.extAddress, rloc16: parseInt(this.otbr.rloc16, 16), network: this.otbr.extPanId }]
            : [],
        recentRouters: [...this.recentRouters.values()],
        recentChildren: [...this.recentChildren.values()],
        knownIds: this.opts.history.matterIds(),
        readTables: this.tables.known,
      });
      this.opts.history.rememberMatterIds(this.graph);
      this.rememberRouters();
      this.addTraffic();
      this.addFirmware();
      const radio = this.opts.radio?.status();
      const own = this.otbr?.extAddress?.toUpperCase();
      if (radio && own) {
        const n = this.graph.nodes.find((x) => x.extAddress?.toUpperCase() === own);
        if (n) n.radio = radio;
      }
      if (this.opts.deviceName)
        for (const n of this.graph.nodes) {
          const own = n.matterNodeId != null ? this.opts.deviceName(n.matterNodeId) : undefined;
          if (own) Object.assign(n, own.area ? { name: own.name, area: own.area } : { name: own.name });
        }
      // swaps need the final names
      this.settleReplacements();
      const known = this.opts.history.known();
      for (const n of this.graph.nodes) {
        const k = known.find((k) => k.id === n.id || (k.matterNodeId != null && k.matterNodeId === n.matterNodeId));
        if (k) n.known = k.until ? { reason: k.reason, until: k.until } : { reason: k.reason };
        const before = this.opts.history.predecessors(n.id);
        if (before.length) n.replaces = before;
        // the device's own counter runs since the factory; what happened here is told apart
        const since = n.device?.rebootCount != null ? this.opts.history.firstSeen(n.id) : undefined;
        if (n.device && since != null) n.device.restartsSeen = { count: this.opts.history.restartsOf(n.id), since };
      }
      this.graph = setAsideReplaced(this.graph, this.opts.history.replacements());
      // the channel is not part of the diagnostics; the border router's dataset knows it
      for (const net of this.graph.networks)
        if (this.dataset?.channel != null && (!this.dataset.extPanId || this.dataset.extPanId === net.extPanId)) net.channel = this.dataset.channel;
      this.emit("graph", this.graph);
      this.examine();
    }, 300);
  }

  /** The old device of a swap, set aside because it no longer answers */
  replacedNode(matterNodeId: number) {
    return this.graph.replaced?.find((r) => r.matterNodeId === matterNodeId);
  }

  /** Undo a recognised swap; false if there is none for that device */
  undoReplacement(oldId: string): boolean {
    const done = this.opts.history.undoReplacement(oldId);
    if (done) this.scheduleRebuild();
    return done;
  }

  /**
   * Recognise swaps on its own (see replacements.ts), and drop known-problem marks of devices that
   * are gone for good: removed from the Matter server, or not seen for a week.
   */
  private settleReplacements() {
    const history = this.opts.history;
    // half a picture would make present devices look gone
    if (this.incomplete || !this.graph.networks.length || !this.nodes.size) return;
    const now = Date.now();
    try {
      const entities = this.opts.entityNodes?.();
      const before = history.haEntities();
      const moves = entities && before.size ? entityMoves(before, entities) : [];
      const ids = history.matterIds();
      const gone = goneDevices(this.graph.nodes, history.leftSince(now - 14 * 24 * 3600_000), ids, (id) => history.lastAvailable(id));
      const existing = history.replacements();
      const found = findReplacements({
        present: this.graph.nodes,
        gone,
        firstSeen: (id) => history.firstSeen(id),
        moves,
        idOfNode: (node) => this.graph.nodes.find((n) => n.matterNodeId === node)?.id ?? ids.get(node) ?? `matter:${node}`,
        taken: { olds: new Set(existing.map((r) => r.id)), news: new Set(existing.map((r) => r.newId)) },
        ignored: history.ignoredReplacements(),
      });
      for (const r of found) {
        const name = this.graph.nodes.find((n) => n.id === r.newId)?.name ?? r.newId;
        history.addReplacement(r, name, now);
        this.opts.log(`Replacement: ${name} replaces ${r.oldName} (${r.how === "ha" ? "entities moved in Home Assistant" : "same name"})`);
      }
      if (entities) history.setHaEntities(entities);
      for (const k of history.known(now)) {
        if (this.graph.nodes.some((n) => n.id === k.id || (k.matterNodeId != null && n.matterNodeId === k.matterNodeId))) continue;
        const removed = k.matterNodeId != null && !this.nodes.has(k.matterNodeId);
        if (removed || (history.lastSeen(k.id) ?? k.at) < now - 7 * 24 * 3600_000) {
          history.clearKnown(k.id);
          this.opts.log(`Known problem of ${k.id} dropped: the device is gone`);
        }
      }
    } catch (e) {
      this.opts.log(`Replacements: ${(e as Error).message}`);
    }
  }

  /** Network overview, history and doctor after every rebuild */
  private examine() {
    try {
      this.network = buildNetwork({
        diagnostics: this.diagnostics,
        borderRouters: this.borderRouters,
        dataset: this.dataset,
        otbr: this.otbr,
        pending: this.pending && this.pending.at > Date.now() - 60_000 ? this.pending : undefined,
      });
      const now = Date.now();
      const down = this.matterDownSince != null ? Math.floor((now - this.matterDownSince) / 60_000) : 0;
      const matterDown = down >= LIMITS.matterDownMinutes ? down : undefined;
      // Half a mesh would look like outages, a split network and a lonely border router: keep the
      // last findings until the diagnostics are complete again, but say so when it takes long
      if (this.incomplete || !this.graph.nodes.length) {
        // a mesh known from before that does not show up after a restart is overdue as well
        const blind = blindFinding(matterDown, this.lastSnapshot || (this.usualRouters ? this.startedAt : undefined), now, this.opts.diagRefresh / 60_000);
        if (!this.health && !blind) return;
        const kept = (this.health?.findings ?? []).filter((f) => f.code !== "matter_server_down" && f.code !== "stale_diagnostics");
        const findings = blind ? [blind, ...kept] : kept;
        this.health = {
          events: [],
          observedSince: this.opts.history.since(),
          persistent: this.opts.history.persistent,
          ...this.health,
          score: healthScore(findings),
          findings,
          passed: (this.health?.passed ?? []).filter((c) => c !== blind?.code),
          incomplete: this.incomplete,
          builtAt: now,
        };
        this.emit("health", this.health);
        return;
      }
      const collectedAt = this.graph.networks[0]?.collectedAt ?? 0;
      // samples only for a new diagnostics snapshot; events on every change
      const snapshot = collectedAt > this.lastSnapshot;
      if (snapshot) this.lastSnapshot = collectedAt;
      const history = this.opts.history;
      // without a dataset the mesh-local prefix cannot be told from an OMR prefix: no prefix events then
      history.record(this.graph, this.dataset ? this.network : undefined, Date.now(), snapshot, quietFor(this.opts.diagRefresh));
      // events of the last 24 hours, or since the findings were acknowledged
      const acknowledged = history.acknowledgedAt();
      const since = Math.max(Date.now() - 24 * 3600_000, acknowledged ?? 0);
      const report = diagnose({
        graph: this.graph,
        network: this.network,
        restarts: history.counts("restart", since),
        offlines: history.counts("offline", since),
        parentChanges: history.counts("parent", since),
        omrChanges: [...history.counts("omr", since).values()].reduce((a, b) => a + b, 0),
        partitionChanges: [...history.counts("partition", since).values()].reduce((a, b) => a + b, 0),
        borderRouterApi: this.status.borderRouter.connected,
        matterDown,
        refreshMinutes: this.opts.diagRefresh / 60_000,
        spectrum: this.opts.spectrum?.(this.dataset?.channelMask, this.dataset?.channel),
        dismissed: history.dismissed(),
        known: new Set(this.graph.nodes.filter((n) => n.known && (!n.known.until || n.known.until > Date.now())).map((n) => n.id)),
      });
      this.health = {
        ...report,
        events: history.events(since).slice(0, 200),
        observedSince: history.since(),
        persistent: history.persistent,
        acknowledgedAt: acknowledged != null && acknowledged > Date.now() - 24 * 3600_000 ? acknowledged : undefined,
        pending: this.network.pending,
        builtAt: Date.now(),
      };
      this.emit("health", this.health);
    } catch (e) {
      this.opts.log(`Doctor: ${(e as Error).message}`);
    }
  }

  /** Available firmware updates per device; unknown products are looked up in the background */
  private addFirmware() {
    const fw = this.opts.firmware;
    if (!fw) return;
    const products: { vid: number; pid: number; current: number }[] = [];
    for (const n of this.graph.nodes) {
      const a = n.matterNodeId != null ? this.nodes.get(n.matterNodeId)?.attributes : undefined;
      const vid = Number(a?.["0/40/2"]);
      const pid = Number(a?.["0/40/4"]);
      const current = Number(a?.["0/40/9"]);
      if (!a || !Number.isFinite(vid) || !Number.isFinite(pid) || !Number.isFinite(current) || !n.device) continue;
      products.push({ vid, pid, current });
      const { update, beta } = updatesFor(current, fw.releases(vid, pid));
      n.device.firmwareListed = fw.listed(vid, pid);
      if (update) n.device.update = update;
      if (beta) n.device.betaUpdate = beta;
    }
    fw.refresh(products);
  }

  /** Keep routers and children that answered for a while, so one that goes quiet is still recognised */
  private rememberRouters() {
    const now = Date.now();
    const quiet = quietFor(this.opts.diagRefresh);
    for (const n of this.graph.nodes)
      if (!n.silent && n.counters && n.extAddress && n.rloc16 != null && (n.role === "router" || n.role === "leader"))
        this.recentRouters.set(`${n.network}|${n.rloc16}`, { extAddress: n.extAddress, rloc16: n.rloc16, network: n.network, name: n.name, kind: n.kind, matterNodeId: n.matterNodeId, at: now });
    for (const [k, v] of this.recentRouters) if (now - v.at > quiet) this.recentRouters.delete(k);
    for (const n of this.graph.nodes) {
      if (n.silent || !n.counters || !n.extAddress || n.rloc16 == null || !n.network || n.matterNodeId != null) continue;
      if (isChildRloc(n.rloc16))
        this.recentChildren.set(n.extAddress, { extAddress: n.extAddress, rloc16: n.rloc16, network: n.network, name: n.name, kind: n.kind, role: n.role, vendor: n.vendor, model: n.model, threadStack: n.threadStack, at: now });
      else this.recentChildren.delete(n.extAddress);
    }
    for (const [k, v] of this.recentChildren) if (now - v.at > quiet) this.recentChildren.delete(k);
  }

  /** Packets per minute for every router, from the counters of consecutive diagnostics */
  private addTraffic() {
    const collectedAt = new Map(this.graph.networks.map((n) => [n.extPanId, n.collectedAt]));
    const at = [...collectedAt.values()].find((v) => v != null);
    if (at == null) return;
    for (const n of this.graph.nodes) {
      const c = n.counters;
      if (!n.extAddress || c?.rxPackets == null || c.txPackets == null) continue;
      const cur = { packets: c.rxPackets + c.txPackets, at };
      const entry = this.traffic.get(n.extAddress);
      // the same snapshot read again keeps the rate from before
      if (entry && entry.last.at !== at) {
        entry.rate = trafficRate(entry.last, cur) ?? entry.rate;
        entry.last = cur;
      } else if (!entry) {
        this.traffic.set(n.extAddress, { last: cur });
      }
      n.traffic = this.traffic.get(n.extAddress)?.rate;
    }
  }

  /** Connect to the first Matter server that answers and start listening for node events */
  private async connectMatter(): Promise<MatterClient> {
    if (this.matter?.connected) return this.matter;
    const candidates = this.opts.matterUrl ? [this.opts.matterUrl] : MATTER_CANDIDATES;
    let lastError = "";
    for (const url of candidates) {
      const client = new MatterClient(
        url,
        (event, data) => this.onEvent(event, data),
        () => {
          this.opts.log(`Matter server ${url}: connection lost`);
          this.matterDownSince ??= Date.now();
          this.setStatus({ matterServer: { url, connected: false, error: "connection lost" } });
        },
      );
      try {
        await client.connect(candidates.length > 1 ? 3_000 : 10_000);
        const nodes = await client.command<MatterNode[]>("start_listening");
        this.nodes = new Map(nodes.map((n) => [n.node_id, n]));
        this.tables.connected(nodes);
        this.matter = client;
        this.opts.log(`Matter server ${url}: ${client.info?.sdk_version ?? "connected"}, ${nodes.length} nodes`);
        this.setStatus({ matterServer: this.serverStatus(client) });
        return client;
      } catch (e) {
        client.close();
        lastError = (e as Error).message;
      }
    }
    throw new Error(this.opts.matterUrl ? lastError : `no Matter server found (tried ${candidates.join(", ")})`);
  }

  private onEvent(event: string, data: any) {
    switch (event) {
      case "node_added":
      case "node_updated":
        this.nodes.set(data.node_id, data);
        this.tables.updated(data);
        break;
      case "node_removed":
        this.nodes.delete(data);
        this.tables.removed(data);
        break;
      case "attribute_updated": {
        const [nodeId, path, value] = data as [number, string, unknown];
        const node = this.nodes.get(nodeId);
        if (!node) return;
        node.attributes[path] = value;
        if (path === ATTR_NEIGHBORS) this.tables.reported(nodeId, value);
        // Only changes that affect the graph trigger a rebuild
        if (!path.startsWith("0/53/") && !path.startsWith("0/40/")) return;
        break;
      }
      default:
        return;
    }
    this.scheduleRebuild();
  }

  private async findBorderRouter() {
    try {
      await this.askBorderRouter();
    } finally {
      this.otbrAsked = true;
    }
  }

  private async askBorderRouter() {
    const tried = new Set<string>();
    const candidates = this.opts.otbrUrl
      ? [this.opts.otbrUrl]
      : [
          ...this.borderRouters
            .filter((b: any) => b.vendorName === "OpenThread")
            .flatMap((b: any) => (b.addresses ?? []).filter((a: string) => /^\d+\.\d+\.\d+\.\d+$/.test(a)))
            .map((a: string) => `http://${a}:${OTBR_PORT}`),
          `http://localhost:${OTBR_PORT}`,
          // Home Assistant add-ons (OpenThread border router, Silicon Labs multiprotocol)
          `http://core-openthread-border-router:${OTBR_PORT}`,
          `http://core-silabs-multiprotocol:${OTBR_PORT}`,
          `http://host.docker.internal:${OTBR_PORT}`,
        ];
    for (const url of candidates) {
      if (tried.has(url)) continue;
      tried.add(url);
      try {
        const node = await otbrNode(url, 3_000);
        this.otbr = node;
        try {
          this.dataset = decodeDataset(await otbrActiveDataset(url, 3_000));
        } catch {
          // keep the last one
        }
        try {
          const pending = await otbrPending(url, 3_000);
          // the server counts the delay down; keep the first deadline instead of moving it every poll
          this.pending = pending && this.pending?.channel === pending.channel ? this.pending : pending;
        } catch {
          this.pending = undefined;
        }
        if (this.status.borderRouter.url !== url || !this.status.borderRouter.connected)
          this.opts.log(`Border router ${url}: ${node.networkName ?? "?"}, ${node.state ?? "?"}`);
        this.setStatus({ borderRouter: { url, connected: true } });
        return;
      } catch (e) {
        if (this.opts.otbrUrl) {
          this.setStatus({ borderRouter: { url, connected: false, error: (e as Error).message } });
          return;
        }
      }
    }
    this.otbr = undefined;
    this.setStatus({ borderRouter: { connected: false, error: "no OpenThread border router REST API found" } });
  }

  private async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      const matter = await this.connectMatter();
      this.matterDownSince = undefined;
      if (!this.status.matterServer.connected) this.setStatus({ matterServer: this.serverStatus(matter) });
      this.borderRouters = await matter.command<BorderRouter[]>("get_thread_border_routers").catch(() => this.borderRouters);
      const radio = Date.now() - this.lastRadio >= this.opts.diagRefresh + this.jitter;
      // First start: show what the Matter server has cached right away; the fresh query over the
      // radio takes a minute or more
      if (radio && !this.diagnostics.length) {
        this.diagnostics = await this.readDiagnostics(matter, false);
        this.incomplete = looksIncomplete(this.usualRouters, routerCount(this.diagnostics));
        // without the addresses Matter routers cannot be matched to their entry in the diagnostics,
        // they would show up as anonymous routers plus separate devices for a minute
        await this.readAddresses(matter);
        await this.findBorderRouter();
        this.scheduleRebuild();
      }
      this.diagnostics = await this.readDiagnostics(matter, radio);
      if (radio) {
        await this.readNodes(matter);
        this.lastRadio = Date.now();
        this.jitter = diagJitter(this.opts.diagRefresh);
        // An empty or suddenly much smaller mesh is often a moment of change (border router
        // restarting, channel switch, partition merge): ask again in a minute instead of showing
        // the gap until the next regular refresh
        const routers = meshRouters(this.diagnostics, this.otbr);
        this.incomplete = looksIncomplete(this.usualRouters, routers) && !staysSmall(this.usualRouters, routers, ++this.smallInARow);
        if (this.incomplete) {
          this.opts.log(`Diagnostics show ${routers} router(s) (usually ${this.usualRouters || "unknown"}), asking again in a minute`);
          this.lastRadio = Date.now() - this.opts.diagRefresh + RETRY_AFTER;
          this.jitter = 0;
        } else {
          this.usualRouters = routers;
          this.smallInARow = 0;
        }
      }
      await this.findBorderRouter();
      this.scheduleRebuild();
    } catch (e) {
      const error = (e as Error).message;
      if (this.status.matterServer.error !== error) this.opts.log(error);
      this.matterDownSince ??= Date.now();
      this.setStatus({ matterServer: { ...this.status.matterServer, connected: false, error } });
      // nothing new to draw, but the diagnosis has to say that it is blind
      this.examine();
    } finally {
      this.busy = false;
    }
  }

  private async readDiagnostics(matter: MatterClient, fresh: boolean): Promise<DiagNetwork[]> {
    const cached = await matter.command<DiagNetwork | DiagNetwork[]>("get_thread_diagnostics").catch(() => undefined);
    // no answer is not an empty mesh; the findings say when the data gets old
    if (!cached) return this.diagnostics;
    const nets = (Array.isArray(cached) ? cached : [cached]).filter((n) => n?.extPanIdHex);
    if (!fresh) return nets.length ? nets : this.diagnostics;
    const out: DiagNetwork[] = [];
    for (const net of nets) {
      try {
        const r = await matter.command<DiagNetwork | DiagNetwork[]>(
          "get_thread_diagnostics",
          { ext_pan_id: net.extPanIdHex!.toLowerCase(), force: true },
          120_000,
        );
        out.push(...(Array.isArray(r) ? r : [r]).filter((x) => x?.nodes));
      } catch (e) {
        this.opts.log(`Diagnostics for ${net.networkName ?? net.extPanIdHex} not refreshed: ${(e as Error).message}`);
        out.push(net);
      }
    }
    return out;
  }

  /** IPv6 addresses of all Thread devices from the Matter server's cache: no radio traffic */
  private async readAddresses(matter: MatterClient) {
    await Promise.all(
      [...this.nodes.values()]
        .filter((n) => isThreadNode(n) && n.available)
        .map(async (n) => {
          try {
            const ips = await matter.command<string[]>("get_node_ip_addresses", { node_id: n.node_id, prefer_cache: true }, 10_000);
            if (Array.isArray(ips)) this.addresses.set(n.node_id, ips);
          } catch {
            // the full read later retries
          }
        }),
    );
  }

  /** Neighbor tables and addresses of the Thread devices that are awake */
  private async readNodes(matter: MatterClient) {
    for (const n of this.nodes.values()) {
      if (!isThreadNode(n) || !n.available) continue;
      const sleepy = isSleepy(n);
      try {
        if (!sleepy) {
          try {
            const r = await matter.command<Record<string, unknown>>("read_attribute", { node_id: n.node_id, attribute_path: ATTR_NEIGHBORS }, 30_000);
            const table = r?.[ATTR_NEIGHBORS];
            // the node may have been sent again in the meantime
            if (Array.isArray(table)) this.tables.read(this.nodes.get(n.node_id) ?? n, table);
            this.unresponsive.delete(n.node_id);
          } catch (e) {
            // listed as available but does not answer: the Matter session may hang
            this.unresponsive.set(n.node_id, (this.unresponsive.get(n.node_id) ?? 0) + 1);
            throw e;
          }
        }
        const ips = await matter.command<string[]>("get_node_ip_addresses", { node_id: n.node_id, prefer_cache: true });
        if (Array.isArray(ips)) this.addresses.set(n.node_id, ips);
      } catch (e) {
        this.opts.log(`Node ${n.node_id}: ${(e as Error).message}`);
      }
    }
  }
}
