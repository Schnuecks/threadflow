// What if these devices failed? Works on the graph alone, nothing is sent to the devices. Thread
// heals itself, so a router only stays cut off when no path of working routers leads to a border
// router; end devices of a failed router look for a new one.

import type { Graph, GraphNode } from "./graph.ts";

export interface Outage {
  /** The devices assumed to have failed */
  failed: string[];
  /** Routers still working, but without any path to a border router */
  cutOff: string[];
  /** End devices attached to a cut-off router: they cannot reach anything either */
  strandedChildren: string[];
  /** End devices of a failed router: they have to find a new parent, which takes a while */
  orphans: string[];
  /** No working border router is left */
  noBorderRouter: boolean;
  /** The leader is among the failed: another router takes over after about two minutes */
  leaderLost: boolean;
}

const isRouter = (n: GraphNode) => n.role === "router" || n.role === "leader" || n.kind === "border_router";

export function simulateOutage(graph: Graph, failed: Iterable<string>): Outage {
  const down = new Set(failed);
  const routers = new Map(graph.nodes.filter(isRouter).map((n) => [n.id, n]));
  const adj = new Map<string, string[]>();
  for (const l of graph.links) {
    if (l.type !== "router" || !routers.has(l.source) || !routers.has(l.target)) continue;
    const q = [l.lqIn, l.lqOut].filter((x): x is number => x != null && x > 0);
    if (!q.length) continue;
    adj.set(l.source, [...(adj.get(l.source) ?? []), l.target]);
    adj.set(l.target, [...(adj.get(l.target) ?? []), l.source]);
  }
  const roots = [...routers.values()].filter((n) => n.kind === "border_router" && n.available).map((n) => n.id);
  const reach = (without: Set<string>) => {
    const seen = new Set(roots.filter((r) => !without.has(r)));
    const queue = [...seen];
    while (queue.length) for (const m of adj.get(queue.pop()!) ?? []) if (!without.has(m) && !seen.has(m)) (seen.add(m), queue.push(m));
    return seen;
  };
  const before = reach(new Set());
  const after = reach(down);
  // routers that were cut off anyway are not the fault of this outage
  const cutOff = [...before].filter((id) => !down.has(id) && !after.has(id));
  const lost = new Set(cutOff);

  const strandedChildren: string[] = [];
  const orphans: string[] = [];
  for (const l of graph.links) {
    if (l.type !== "child" || down.has(l.target)) continue;
    if (down.has(l.source)) orphans.push(l.target);
    else if (lost.has(l.source)) strandedChildren.push(l.target);
  }
  return {
    failed: [...down],
    cutOff,
    strandedChildren,
    orphans,
    noBorderRouter: roots.length > 0 && roots.every((r) => down.has(r)),
    leaderLost: graph.nodes.some((n) => n.role === "leader" && down.has(n.id)),
  };
}

/** The routers whose loss would hurt most: how many devices each one takes down with it */
export function criticalRouters(graph: Graph, limit = 5): { id: string; cutOff: number; orphans: number }[] {
  return graph.nodes
    .filter((n) => n.role === "router" || n.role === "leader")
    .map((n) => {
      const o = simulateOutage(graph, [n.id]);
      return { id: n.id, cutOff: o.cutOff.length + o.strandedChildren.length, orphans: o.orphans.length };
    })
    .filter((r) => r.cutOff || r.orphans)
    .sort((a, b) => b.cutOff - a.cutOff || b.orphans - a.orphans)
    .slice(0, limit);
}
