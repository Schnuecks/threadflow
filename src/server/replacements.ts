// Device replacements: a new device that takes the place of an old one. Nobody wants to tell
// ThreadFlow about a swap they already made in Home Assistant, so it is recognised on its own:
//
// - Home Assistant: an entity that belonged to the old Matter node now belongs to the new one.
//   Swapping tools (and renaming by hand) move the entity ids over; this is the surest sign.
// - Name: a Matter device is gone or unreachable, and a Matter device that appeared after it was
//   last seen carries the same name, and nobody else does.
//
// A wrong guess can be undone; it is then remembered and not made again.
//
// The old device often stays behind on the Matter server, unreachable for good. It is then set aside
// instead of being shown as a device of its own; removing it from the Matter server is left to the
// user (see actions.ts), never done on its own.

import type { Graph, ReplacedNode } from "../shared/graph.ts";

export interface PresentDevice {
  id: string;
  name: string;
  matterNodeId?: number;
  available: boolean;
}

export interface GoneDevice {
  id: string;
  name: string;
  matterNodeId?: number;
  /** Last time it was seen working, if within the history */
  lastAvailable?: number;
}

export interface FoundReplacement {
  oldId: string;
  oldName: string;
  oldNode?: number;
  newId: string;
  newNode?: number;
  how: "ha" | "name";
}

/** Entity id → Matter node, before and now: which nodes handed their entities to which */
export function entityMoves(before: Map<string, number>, now: Map<string, number>): [from: number, to: number][] {
  const targets = new Map<number, Set<number>>();
  for (const [entity, to] of now) {
    const from = before.get(entity);
    if (from == null || from === to) continue;
    (targets.get(from) ?? targets.set(from, new Set()).get(from)!).add(to);
  }
  // entities of one node spread over several new ones: not a swap
  return [...targets].filter(([, to]) => to.size === 1).map(([from, to]) => [from, [...to][0]]);
}

/**
 * Matter devices that may have been replaced: unreachable ones still listed, and ones that left the
 * mesh. One entry per Matter node: a device is listed under its address and, before that was known,
 * under its node id; the entry that worked last counts.
 */
export function goneDevices(
  nodes: PresentDevice[],
  left: { id: string; name: string }[],
  matterIds: Map<number, string>,
  lastAvailable: (id: string) => number | undefined,
): GoneDevice[] {
  const nodeOfId = new Map([...matterIds].map(([node, ext]) => [ext, node]));
  const nodeOf = (id: string) => (id.startsWith("matter:") ? Number(id.slice(7)) : nodeOfId.get(id));
  const listed = new Set(nodes.map((n) => n.id));
  const presentNodes = new Set(nodes.map((n) => n.matterNodeId).filter((x) => x != null));
  const byNode = new Map<number, GoneDevice>();
  const candidates = [
    ...nodes.filter((n) => !n.available).map((n) => ({ id: n.id, name: n.name, matterNodeId: n.matterNodeId })),
    // a node still present under another id did not leave
    ...left.map((l) => ({ id: l.id, name: l.name, matterNodeId: nodeOf(l.id) })).filter((l) => l.matterNodeId == null || !presentNodes.has(l.matterNodeId)),
  ];
  for (const g of candidates) {
    if (g.matterNodeId == null) continue;
    const entry = { ...g, lastAvailable: lastAvailable(g.id) };
    const had = byNode.get(g.matterNodeId);
    if (!had || (!listed.has(had.id) && (listed.has(g.id) || (entry.lastAvailable ?? 0) > (had.lastAvailable ?? 0)))) byNode.set(g.matterNodeId, entry);
  }
  return [...byNode.values()];
}

const key = (name: string) => name.trim().toLocaleLowerCase();

export function findReplacements(input: {
  present: PresentDevice[];
  /** Devices that left the mesh recently and present devices that cannot be reached */
  gone: GoneDevice[];
  firstSeen: (id: string) => number | undefined;
  moves: [from: number, to: number][];
  /** Graph id of a Matter node, also of one that is gone */
  idOfNode: (node: number) => string | undefined;
  /** Old devices already replaced, and new devices already replacing one */
  taken: { olds: Set<string>; news: Set<string> };
  /** "old>new" pairs someone undid */
  ignored: Set<string>;
}): FoundReplacement[] {
  const out: FoundReplacement[] = [];
  const olds = new Set(input.taken.olds);
  const news = new Set(input.taken.news);
  const ok = (oldId: string, newId: string) => oldId !== newId && !olds.has(oldId) && !news.has(newId) && !input.ignored.has(`${oldId}>${newId}`);
  const add = (r: FoundReplacement) => {
    out.push(r);
    olds.add(r.oldId);
    news.add(r.newId);
  };

  for (const [from, to] of input.moves) {
    const fresh = input.present.find((n) => n.matterNodeId === to);
    const oldId = input.idOfNode(from);
    if (!fresh || !oldId || !ok(oldId, fresh.id)) continue;
    const old = input.gone.find((g) => g.id === oldId) ?? input.present.find((n) => n.id === oldId);
    add({ oldId, oldName: old?.name ?? `#${from}`, oldNode: from, newId: fresh.id, newNode: to, how: "ha" });
  }

  const holders = new Map<string, PresentDevice[]>();
  for (const n of input.present) if (n.name.trim()) (holders.get(key(n.name)) ?? holders.set(key(n.name), []).get(key(n.name))!).push(n);
  const goneByName = new Map<string, GoneDevice[]>();
  // Matter devices only: other Thread devices (e.g. Apple's) change their address now and then,
  // which is not a swap
  for (const g of input.gone) if (g.name.trim() && g.matterNodeId != null) (goneByName.get(key(g.name)) ?? goneByName.set(key(g.name), []).get(key(g.name))!).push(g);
  for (const [name, olds] of goneByName) {
    // the same name on several gone devices: an earlier swap; the one that worked last counts
    const old = olds.reduce((a, b) => ((b.lastAvailable ?? 0) > (a.lastAvailable ?? 0) ? b : a));
    // the name may be held by the old device itself (still listed, unreachable) and one other
    const others = (holders.get(name) ?? []).filter((n) => n.id !== old.id);
    if (others.length !== 1) continue;
    const fresh = others[0];
    if (fresh.matterNodeId == null || !fresh.available || !ok(old.id, fresh.id)) continue;
    const seen = input.firstSeen(fresh.id);
    // the new one must have come after the old one stopped working
    if (seen == null || (old.lastAvailable != null && old.lastAvailable > seen)) continue;
    add({ oldId: old.id, oldName: old.name, oldNode: old.matterNodeId, newId: fresh.id, newNode: fresh.matterNodeId, how: "name" });
  }
  return out;
}

/**
 * Take old devices of recorded swaps out of the graph while they do not answer. One that answers
 * again stays: then it was no swap, or the old device is back in use.
 */
export function setAsideReplaced(graph: Graph, swaps: { id: string; newId: string; oldNode?: number; at: number }[]): Graph {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const aside: ReplacedNode[] = [];
  for (const s of swaps) {
    const old = byId.get(s.id) ?? graph.nodes.find((n) => s.oldNode != null && n.matterNodeId === s.oldNode);
    if (!old || old.available || old.matterNodeId == null || old.id === s.newId || aside.some((a) => a.id === old.id)) continue;
    aside.push({ id: old.id, name: old.name, matterNodeId: old.matterNodeId, newId: s.newId, newName: byId.get(s.newId)?.name ?? s.newId, at: s.at });
  }
  if (!aside.length) return graph;
  const gone = new Set(aside.map((a) => a.id));
  return {
    ...graph,
    nodes: graph.nodes.filter((n) => !gone.has(n.id)),
    links: graph.links.filter((l) => !gone.has(l.source) && !gone.has(l.target)),
    replaced: aside,
  };
}
