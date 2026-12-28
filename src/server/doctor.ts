// The doctor: looks at the mesh as a whole and over time and turns what it sees into findings with a
// cause the user can act on. Pure function; the client holds the texts (explanation and steps) per code.

import type { Finding, Graph, GraphLink, GraphNode, NetworkInfo, Severity, SpectrumInfo } from "../shared/graph.ts";
import { quieterChannel } from "./spectrum.ts";

export interface DoctorInput {
  graph: Graph;
  network?: NetworkInfo;
  /** Events per device in the last 24 hours */
  restarts: Map<string, number>;
  offlines: Map<string, number>;
  parentChanges: Map<string, number>;
  /** Network-wide events in the last 24 hours */
  omrChanges: number;
  partitionChanges: number;
  /** Whether the border router REST API is reachable */
  borderRouterApi: boolean;
  /** Noise per channel, when energy scans are collected */
  spectrum?: SpectrumInfo;
  /** Graph node ids marked as a known problem */
  known?: Set<string>;
  /** Minutes without the Matter server, once it is more than a restart */
  matterDown?: number;
  /** Minutes between two queries of the diagnostics */
  refreshMinutes?: number;
  /** Info findings marked as done, by their key */
  dismissed?: Set<string>;
  now?: number;
}

// Thresholds, named so the tests and the texts agree
export const LIMITS = {
  restarts: 3,
  restartsCritical: 10,
  offlines: 3,
  parentChanges: 3,
  weakRssi: -85,
  /** a good signal with this many lost frames points to interference, not distance */
  interferenceRssi: -75,
  interferenceFer: 0.15,
  /** a device with at least this many disturbed links, most of its links, while its neighbours are fine among themselves */
  deviceErrorLinks: 3,
  deviceErrorShare: 0.5,
  /** what counts as "fine among themselves": average frame errors of the neighbours' other links */
  deviceErrorClean: 0.08,
  /** the leader coordinates the whole mesh: lost frames on its links hurt everyone */
  leaderFer: 0.25,
  leaderLinks: 3,
  routerWarn: 28,
  routerMax: 32,
  staleMinutes: 20,
  /** a restart or an update of the Matter server takes less */
  matterDownMinutes: 3,
  /** failed reads in a row before a device counts as hanging */
  unresponsive: 2,
};

const disturbed = (l: GraphLink) => l.rssi != null && l.rssi >= LIMITS.interferenceRssi && (l.frameErrorRate ?? 0) >= LIMITS.interferenceFer;

/**
 * Devices at which frame errors pile up: most of their links lose many frames despite a good signal,
 * while the same neighbours talk to each other almost without errors. Interference in a room hits
 * every link there; errors that follow one device point to the device itself (busy or weak radio).
 */
export function errorProneDevices(graph: Graph): { id: string; bad: GraphLink[]; measured: number; fer: number; clean: number }[] {
  const measured = graph.links.filter((l) => l.type !== "child" && l.frameErrorRate != null && l.rssi != null && l.rssi >= LIMITS.interferenceRssi);
  const linksOf = (id: string) => measured.filter((l) => l.source === id || l.target === id);
  const candidates = graph.nodes
    .map((n) => ({ id: n.id, all: linksOf(n.id) }))
    .map((c) => ({ ...c, bad: c.all.filter(disturbed) }))
    .filter((c) => c.bad.length >= LIMITS.deviceErrorLinks && c.bad.length / c.all.length >= LIMITS.deviceErrorShare);
  const suspects = new Set(candidates.map((c) => c.id));
  const out = [];
  for (const c of candidates) {
    const neighbours = new Set(c.bad.map((l) => (l.source === c.id ? l.target : l.source)));
    // links among those neighbours that do not touch any suspect
    const others = measured.filter(
      (l) => neighbours.has(l.source) && neighbours.has(l.target) && !suspects.has(l.source) && !suspects.has(l.target),
    );
    if (others.length < 2) continue;
    const clean = others.reduce((a, l) => a + l.frameErrorRate!, 0) / others.length;
    if (clean >= LIMITS.deviceErrorClean) continue;
    const fer = c.bad.reduce((a, l) => a + l.frameErrorRate!, 0) / c.bad.length;
    out.push({ id: c.id, bad: c.bad, measured: c.all.length, fer, clean });
  }
  return out.sort((a, b) => b.bad.length - a.bad.length);
}

const WEIGHT: Record<Severity, number> = { critical: 18, warning: 6, info: 1 };
/** One device costs at most this much, however many findings it has; mesh-wide problems count in full */
export const DEVICE_CAP = 18;

/** General hints about things ThreadFlow cannot see: worth knowing, but nothing is wrong with the mesh */
const HINTS = new Set(["wifi_overlap"]);

/** Health score: known problems are free, findings about a single device are capped per device */
export function healthScore(findings: Finding[]): number {
  const perDevice = new Map<string, number>();
  let mesh = 0;
  for (const f of findings) {
    if (f.known || HINTS.has(f.code)) continue;
    if (f.nodes.length === 1) perDevice.set(f.nodes[0], (perDevice.get(f.nodes[0]) ?? 0) + WEIGHT[f.severity]);
    else mesh += WEIGHT[f.severity];
  }
  const devices = [...perDevice.values()].reduce((a, w) => a + Math.min(w, DEVICE_CAP), 0);
  return Math.max(0, Math.round(100 - mesh - devices));
}

/**
 * What changes in a note without making it another one: measured values and counts that go up and
 * down. Marked as done, it stays done until the rest changes.
 */
const VOLATILE: Record<string, string[]> = {
  asymmetric: ["count"],
  pending_change: ["minutes"],
  router_limit: ["routers"],
  // the answer was "I stay on this channel"
  quieter_channel: ["currentP90", "best", "bestP90", "gain", "leader", "leaderVendor"],
};

/** Identifies the content of a note, to mark it as done */
export function noteKey(code: string, params: Finding["params"] = {}): string {
  return `${code}|${JSON.stringify(Object.fromEntries(Object.entries(params).filter(([k]) => !VOLATILE[code]?.includes(k))))}`;
}

/** The same for a key stored earlier, which may still hold values that no longer belong in it */
export function currentNoteKey(key: string): string {
  const at = key.indexOf("|");
  try {
    return noteKey(key.slice(0, at), JSON.parse(key.slice(at + 1)));
  } catch {
    return key;
  }
}

const isRouter = (n: GraphNode) => n.role === "router" || n.role === "leader";
const quality = (l: GraphLink) => {
  const q = [l.lqIn, l.lqOut].filter((x): x is number => x != null && x > 0);
  return q.length ? Math.min(...q) : undefined;
};

/**
 * Thread channel (11–26) → Wi-Fi channels (1–13) that overlap it, and those right next to it. A
 * 20 MHz Wi-Fi channel is about 22 MHz wide, but its side lobes still reach a few MHz further:
 * Wi-Fi channel 11 is only 3 MHz away from Thread channel 25 and disturbs it noticeably.
 */
export function wifiOverlap(threadChannel: number): { overlap: number[]; adjacent: number[] } {
  const f = 2405 + 5 * (threadChannel - 11);
  const overlap: number[] = [];
  const adjacent: number[] = [];
  for (let w = 1; w <= 13; w++) {
    const d = Math.abs(f - (2412 + 5 * (w - 1)));
    if (d < 12) overlap.push(w);
    else if (d < 17) adjacent.push(w);
  }
  return { overlap, adjacent };
}

/** The usual Wi-Fi channels on 2.4 GHz: they do not overlap each other */
const USUAL_WIFI = [1, 6, 11];

/** Of the usual Wi-Fi channels, those that stay clear of a Thread channel */
export function freeWifi(threadChannel: number): number[] {
  const { overlap, adjacent } = wifiOverlap(threadChannel);
  return USUAL_WIFI.filter((w) => !overlap.includes(w) && !adjacent.includes(w));
}

/** Compare version strings numerically part by part (1.10.0 > 1.9.2) */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[^0-9]+/).filter(Boolean).map(Number);
  const pb = b.split(/[^0-9]+/).filter(Boolean).map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/**
 * Routers whose failure would cut other routers off from every border router. Only router links
 * count: end devices find a new parent on their own if another router is in range.
 */
export function singlePoints(graph: Graph): Map<string, string[]> {
  const routers = new Map(graph.nodes.filter((n) => isRouter(n) || n.kind === "border_router").map((n) => [n.id, n]));
  const adj = new Map<string, string[]>();
  for (const l of graph.links) {
    if (l.type !== "router" || !routers.has(l.source) || !routers.has(l.target) || !((quality(l) ?? 0) >= 1)) continue;
    adj.set(l.source, [...(adj.get(l.source) ?? []), l.target]);
    adj.set(l.target, [...(adj.get(l.target) ?? []), l.source]);
  }
  const roots = [...routers.values()].filter((n) => n.kind === "border_router" && n.available).map((n) => n.id);
  const reach = (without?: string) => {
    const seen = new Set(roots.filter((r) => r !== without));
    const queue = [...seen];
    while (queue.length) for (const m of adj.get(queue.pop()!) ?? []) if (m !== without && !seen.has(m)) (seen.add(m), queue.push(m));
    return seen;
  };
  const base = reach();
  const out = new Map<string, string[]>();
  for (const [id, n] of routers) {
    // border routers are the roots; a single one is its own finding
    if (!base.has(id) || n.kind === "border_router") continue;
    const after = reach(id);
    const lost = [...base].filter((x) => x !== id && !after.has(x));
    if (lost.length) out.set(id, lost);
  }
  return out;
}

/** ThreadFlow gets no data: everything else it shows is from before */
export function blindFinding(matterDown: number | undefined, dataAt: number | undefined, now: number, refreshMinutes = 0): Finding | undefined {
  if (matterDown != null) return { code: "matter_server_down", severity: "critical", nodes: [], params: { minutes: matterDown } };
  const minutes = dataAt ? Math.round((now - dataAt) / 60_000) : 0;
  // rare queries are a setting, not a problem: only missing two of them in a row is
  return minutes > Math.max(LIMITS.staleMinutes, refreshMinutes * 2.5) ? { code: "stale_diagnostics", severity: "warning", nodes: [], params: { minutes } } : undefined;
}

export function diagnose(input: DoctorInput): { score: number; findings: Finding[]; passed: string[] } {
  const { graph, network } = input;
  const now = input.now ?? Date.now();
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const findings: Finding[] = [];
  const passed: string[] = [];
  /** Run a check; it reports its findings, or none and counts as passed */
  const check = (code: string, fn: () => Finding[] | Finding | undefined) => {
    const r = fn();
    const list = Array.isArray(r) ? r : r ? [r] : [];
    if (list.length) findings.push(...list);
    else passed.push(code);
  };

  // --- Network as a whole ---
  check("pending_change", () =>
    network?.pending
      ? {
          code: "pending_change",
          severity: "info",
          nodes: [],
          params: { channel: network.pending.channel ?? "?", minutes: Math.max(0, Math.round((network.pending.at - now) / 60_000)) },
        }
      : undefined,
  );

  // The leader assigns router ids and spreads the network data; if it goes quiet or loses many
  // frames (busy with an update, a hung radio), the whole mesh gets slow or unstable
  const leaderNode = graph.nodes.find((n) => n.role === "leader");
  const leaderLinks = leaderNode
    ? graph.links.filter((l) => l.type === "router" && (l.source === leaderNode.id || l.target === leaderNode.id) && l.frameErrorRate != null)
    : [];
  const leaderFer = leaderLinks.length ? leaderLinks.reduce((a, l) => a + l.frameErrorRate!, 0) / leaderLinks.length : 0;
  const leaderLossy = leaderLinks.length >= LIMITS.leaderLinks && leaderFer >= LIMITS.leaderFer;
  check("leader_unhealthy", () =>
    leaderNode && (leaderNode.silent || leaderLossy)
      ? {
          code: "leader_unhealthy",
          severity: leaderNode.silent && leaderLossy ? "critical" : "warning",
          nodes: [leaderNode.id],
          links: leaderLossy ? leaderLinks.map((l) => [l.source, l.target] as [string, string]) : undefined,
          params: { name: leaderNode.name, silent: leaderNode.silent ? 1 : 0, fer: Math.round(leaderFer * 100), count: leaderLinks.length },
        }
      : undefined,
  );

  check("partition_split", () =>
    network && network.partitions.length > 1
      ? { code: "partition_split", severity: "critical", nodes: [], params: { count: network.partitions.length } }
      : undefined,
  );

  const blind = blindFinding(input.matterDown, graph.networks[0]?.collectedAt, now, input.refreshMinutes);
  check("matter_server_down", () => (blind?.code === "matter_server_down" ? blind : undefined));
  // without the Matter server the diagnostics are old as well: one finding is enough
  if (input.matterDown == null) check("stale_diagnostics", () => blind);

  check("router_limit", () => {
    const routers = network?.routers ?? graph.nodes.filter(isRouter).length;
    return routers >= LIMITS.routerWarn
      ? { code: "router_limit", severity: routers >= LIMITS.routerMax - 1 ? "warning" : "info", nodes: [], params: { routers, max: LIMITS.routerMax } }
      : undefined;
  });

  check("omr_multiple", () =>
    network && network.omrPrefixes.length > 1
      ? { code: "omr_multiple", severity: "warning", nodes: [], params: { count: network.omrPrefixes.length, prefixes: network.omrPrefixes.map((p) => p.prefix).join(", ") } }
      : undefined,
  );

  check("omr_changed", () =>
    input.omrChanges > 0 ? { code: "omr_changed", severity: "warning", nodes: [], params: { count: input.omrChanges } } : undefined,
  );

  check("partition_changed", () =>
    input.partitionChanges > 0
      ? { code: "partition_changed", severity: "warning", nodes: [], params: { count: input.partitionChanges } }
      : undefined,
  );

  check("wifi_overlap", () => {
    const ch = network?.dataset?.channel;
    if (ch == null) return undefined;
    const { overlap, adjacent } = wifiOverlap(ch);
    const all = [...overlap, ...adjacent].sort((a, b) => a - b);
    // Wi-Fi is mostly found on 1, 6 and 11. On a channel clear of all three there is nothing to say.
    return freeWifi(ch).length < USUAL_WIFI.length
      ? { code: "wifi_overlap", severity: "info", nodes: [], params: { channel: ch, wifi: all.join(", "), free: freeWifi(ch).join(", ") } }
      : undefined;
  });

  check("quieter_channel", () => {
    if (!input.spectrum) return undefined;
    const q = quieterChannel(input.spectrum);
    if (!q) return undefined;
    // who leads the mesh decides whether a channel change can be started from the own border router
    const leader = graph.nodes.find((n) => n.role === "leader");
    return {
      code: "quieter_channel",
      severity: "info",
      nodes: [],
      params: { current: q.current, currentP90: q.currentP90, best: q.best, bestP90: q.bestP90, gain: q.gain, leader: leader?.name ?? "?", leaderVendor: leader?.vendor ?? "" },
    };
  });

  check("border_router_partition", () => {
    const main = network?.partitions[0]?.id;
    const odd = (network?.borderRouters ?? []).filter((b) => b.partitionId && main && b.partitionId !== main);
    return odd.length
      ? { code: "border_router_partition", severity: "info", nodes: [], params: { names: odd.map((b) => b.name).join(", ") } }
      : undefined;
  });

  check("border_router_api", () =>
    input.borderRouterApi ? undefined : { code: "border_router_api", severity: "info", nodes: [] },
  );

  check("single_border_router", () => {
    const brs = graph.nodes.filter((n) => n.kind === "border_router" && n.available);
    return brs.length === 1
      ? { code: "single_border_router", severity: "warning", nodes: [brs[0].id], params: { name: brs[0].name } }
      : undefined;
  });

  // --- Single points of failure ---
  check("single_point", () =>
    [...singlePoints(graph)].map(([id, lost]) => ({
      code: "single_point",
      severity: "warning" as const,
      nodes: [id, ...lost],
      params: { name: byId.get(id)?.name ?? id, count: lost.length, names: lost.map((x) => byId.get(x)?.name ?? x).join(", ") },
    })),
  );

  // --- Devices ---
  check("offline", () =>
    graph.nodes
      .filter((n) => !n.available && !(n.matterNodeId != null && n.threadAlive))
      .map((n) => ({
        code: "offline",
        severity: (isRouter(n) ? "critical" : "warning") as Severity,
        nodes: [n.id],
        params: { name: n.name },
      })),
  );

  // An old device the Matter server still keeps after a swap; removing it is up to the user
  check("replaced_leftover", () =>
    (graph.replaced ?? []).map((r) => ({
      code: "replaced_leftover",
      severity: "info" as const,
      nodes: [r.newId],
      params: { name: r.name, newName: r.newName, node: r.matterNodeId },
      action: { type: "remove_node" as const, matterNodeId: r.matterNodeId },
    })),
  );

  // Thread says the radio is alive, Matter says the device does not answer: a hung session
  check("matter_stuck", () =>
    graph.nodes
      .filter((n) => n.matterNodeId != null && ((!n.available && n.threadAlive) || (n.available && (n.unresponsive ?? 0) >= LIMITS.unresponsive)))
      .map((n) => ({
        code: "matter_stuck",
        severity: "warning" as const,
        nodes: [n.id],
        params: { name: n.name, how: n.available ? "reads" : "offline", count: n.unresponsive ?? 0 },
        action: { type: "interview" as const, matterNodeId: n.matterNodeId! },
      })),
  );

  check("restarts", () =>
    [...input.restarts]
      .filter(([id, count]) => count >= LIMITS.restarts && byId.has(id))
      .map(([id, count]) => {
        const n = byId.get(id)!;
        return {
          code: "restarts",
          severity: (count >= LIMITS.restartsCritical ? "critical" : "warning") as Severity,
          nodes: [id],
          params: { name: n.name, count, bootReason: n.device?.bootReason ?? 0 },
        };
      }),
  );

  check("flapping", () =>
    [...input.offlines]
      .filter(([id, count]) => count >= LIMITS.offlines && byId.has(id))
      .map(([id, count]) => ({ code: "flapping", severity: "warning" as const, nodes: [id], params: { name: byId.get(id)!.name, count } })),
  );

  check("parent_changes", () =>
    [...input.parentChanges]
      .filter(([id, count]) => count >= LIMITS.parentChanges && byId.has(id))
      .map(([id, count]) => ({ code: "parent_changes", severity: "warning" as const, nodes: [id], params: { name: byId.get(id)!.name, count } })),
  );

  check("network_faults", () =>
    graph.nodes
      .filter((n) => n.device?.networkFaults?.length)
      .map((n) => ({ code: "network_faults", severity: "warning" as const, nodes: [n.id], params: { name: n.name, faults: n.device!.networkFaults!.join(",") } })),
  );

  // --- Links ---
  // Errors that follow a device are reported there; interference covers the rest
  // a lossy leader is already reported above
  const prone = errorProneDevices(graph).filter((p) => !(leaderLossy && p.id === leaderNode?.id));
  const explained = new Set(prone.map((p) => p.id));
  if (leaderLossy && leaderNode) explained.add(leaderNode.id);
  check("device_errors", () =>
    prone.map((p) => ({
      code: "device_errors",
      severity: "warning" as const,
      nodes: [p.id],
      links: p.bad.map((l) => [l.source, l.target] as [string, string]),
      params: {
        name: byId.get(p.id)?.name ?? p.id,
        count: p.bad.length,
        total: p.measured,
        fer: Math.round(p.fer * 100),
        clean: Math.round(p.clean * 100),
      },
    })),
  );

  check("interference", () => {
    const bad = graph.links.filter((l) => disturbed(l) && !explained.has(l.source) && !explained.has(l.target));
    if (!bad.length) return undefined;
    bad.sort((a, b) => (b.frameErrorRate ?? 0) - (a.frameErrorRate ?? 0));
    const worst = bad[0];
    return {
      code: "interference",
      severity: "warning",
      nodes: [...new Set(bad.flatMap((l) => [l.source, l.target]))],
      links: bad.map((l) => [l.source, l.target] as [string, string]),
      params: {
        count: bad.length,
        worst: `${byId.get(worst.source)?.name ?? worst.source} ↔ ${byId.get(worst.target)?.name ?? worst.target}`,
        fer: Math.round((worst.frameErrorRate ?? 0) * 100),
        rssi: worst.rssi!,
      },
    };
  });

  check("weak_parent", () =>
    graph.links
      .filter((l) => l.type === "child" && ((l.rssi != null && l.rssi <= LIMITS.weakRssi) || (l.lqIn != null && l.lqIn <= 1)))
      .map((l) => ({
        code: "weak_parent",
        severity: "warning" as const,
        nodes: [l.target, l.source],
        links: [[l.source, l.target] as [string, string]],
        params: { name: byId.get(l.target)?.name ?? l.target, parent: byId.get(l.source)?.name ?? l.source, rssi: l.rssi ?? "–" },
      })),
  );

  check("lonely_router", () =>
    graph.nodes
      // a router that did not answer the diagnostics is only known from others' route tables (often a
      // device that just left): its own links are unknown, so it cannot be judged
      .filter((n) => isRouter(n) && n.kind !== "border_router" && n.available && n.counters)
      .map((n) => {
        const good = graph.links.filter(
          (l) => l.type === "router" && (l.source === n.id || l.target === n.id) && (quality(l) ?? 0) >= 2,
        ).length;
        return { n, good };
      })
      .filter((x) => x.good < 2)
      .map(({ n, good }) => ({ code: "lonely_router", severity: "warning" as const, nodes: [n.id], params: { name: n.name, count: good } })),
  );

  check("asymmetric", () => {
    const odd = graph.links.filter((l) => l.type === "router" && l.lqIn != null && l.lqOut != null && Math.abs(l.lqIn - l.lqOut) >= 2);
    return odd.length
      ? {
          code: "asymmetric",
          severity: "info",
          nodes: [...new Set(odd.flatMap((l) => [l.source, l.target]))],
          links: odd.map((l) => [l.source, l.target] as [string, string]),
          params: { count: odd.length },
        }
      : undefined;
  });

  // --- Housekeeping ---
  check("no_label", () => {
    const unnamed = graph.nodes.filter((n) => n.matterNodeId != null && n.device && !n.device.label?.trim());
    return unnamed.length
      ? { code: "no_label", severity: "info", nodes: unnamed.map((n) => n.id), params: { count: unnamed.length, names: unnamed.map((n) => n.name).join(", ") } }
      : undefined;
  });

  check("duplicate_label", () => {
    const byLabel = new Map<string, GraphNode[]>();
    for (const n of graph.nodes) {
      const label = n.device?.label?.trim();
      if (label) byLabel.set(label, [...(byLabel.get(label) ?? []), n]);
    }
    return [...byLabel]
      .filter(([, list]) => list.length > 1)
      .map(([label, list]) => ({ code: "duplicate_label", severity: "info" as const, nodes: list.map((n) => n.id), params: { label, count: list.length } }));
  });

  check("radio_firmware", () => {
    const br = graph.nodes.find((n) => n.radio?.channel === "beta" || n.radio?.channel === "older");
    const r = br?.radio;
    if (!br || !r) return undefined;
    return {
      code: "radio_firmware",
      severity: "info",
      nodes: [br.id],
      params: {
        name: br.name,
        stick: r.stick ?? "radio",
        installed: (r.rcp ?? "").replace(/^.*?\/(\d+(?:\.\d+)+).*$/, "$1"),
        channel: r.channel!,
        stable: r.stable?.version ?? "",
      },
    };
  });

  check("updates_available", () => {
    const official = graph.nodes.filter((n) => n.device?.update);
    const beta = graph.nodes.filter((n) => !n.device?.update && n.device?.betaUpdate);
    if (!official.length && !beta.length) return undefined;
    const list = (ns: GraphNode[], key: "update" | "betaUpdate") => ns.map((n) => `${n.name} → ${n.device![key]!.version}`).join(", ");
    return {
      code: "updates_available",
      severity: "info",
      nodes: [...official, ...beta].map((n) => n.id),
      params: { count: official.length, names: list(official, "update"), beta: beta.length, betaNames: list(beta, "betaUpdate") },
    };
  });

  check("firmware_mismatch", () => {
    const byModel = new Map<string, GraphNode[]>();
    for (const n of graph.nodes) {
      const v = n.device?.softwareVersion;
      if (!v || !n.model) continue;
      const key = `${n.vendor ?? ""}|${n.model}`;
      byModel.set(key, [...(byModel.get(key) ?? []), n]);
    }
    const out: Finding[] = [];
    for (const [, list] of byModel) {
      const versions = [...new Set(list.map((n) => n.device!.softwareVersion!))].sort(compareVersions);
      if (versions.length < 2) continue;
      const newest = versions.at(-1)!;
      const behind = list.filter((n) => n.device!.softwareVersion !== newest);
      out.push({
        code: "firmware_mismatch",
        severity: "info",
        nodes: behind.map((n) => n.id),
        params: { model: list[0].model!, newest, names: behind.map((n) => `${n.name} (${n.device!.softwareVersion})`).join(", ") },
      });
    }
    return out;
  });

  check("fabrics_full", () =>
    graph.nodes
      .filter((n) => n.device?.fabrics != null && n.device.supportedFabrics != null && n.device.fabrics >= n.device.supportedFabrics - 1)
      .map((n) => ({
        code: "fabrics_full",
        severity: (n.device!.fabrics! >= n.device!.supportedFabrics! ? "warning" : "info") as Severity,
        nodes: [n.id],
        params: { name: n.name, used: n.device!.fabrics!, max: n.device!.supportedFabrics! },
      })),
  );

  const order: Record<Severity, number> = { critical: 0, warning: 1, info: 2 };
  findings.sort((a, b) => order[a.severity] - order[b.severity]);
  for (const f of findings) {
    if (f.severity !== "info") continue;
    f.key = noteKey(f.code, f.params);
    if (input.dismissed?.has(f.key)) {
      f.known = true;
      f.dismissed = true;
    }
  }
  if (input.known?.size)
    for (const f of findings) if (f.nodes.length && f.nodes.every((id) => input.known!.has(id))) f.known = true;
  // known ones last
  findings.sort((a, b) => Number(!!a.known) - Number(!!b.known));
  return { score: healthScore(findings), findings, passed };
}
