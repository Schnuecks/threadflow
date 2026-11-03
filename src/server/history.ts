// Memory of the mesh: a sample per device for every diagnostics snapshot, and events derived from
// the differences between samples (restart, offline, parent change, prefix change, …). The doctor
// needs this to see what happens over time; a single snapshot cannot tell a flapping device from a
// healthy one.

import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import type { CommissionAttempt, Comparison, DeviceHistory, Graph, Marker, NetworkInfo, SeriesPoint, KnownProblem } from "../shared/graph.ts";

export type { Comparison, DeviceHistory, Marker, SeriesPoint };

export type EventType =
  | "offline"
  | "online"
  | "restart"
  | "role"
  | "parent"
  | "omr"
  | "partition"
  | "channel"
  | "joined"
  | "left";

export interface HistoryEvent {
  at: number;
  id: string;
  name: string;
  type: EventType;
  detail?: string;
}

/** What is remembered of one device between snapshots */
interface DeviceState {
  name: string;
  available: boolean;
  role: string;
  rebootCount?: number;
  parent?: string;
  matterNodeId?: number;
}

const DAY = 24 * 3600_000;


export class History {
  readonly db: DatabaseSync;
  private last = new Map<string, DeviceState>();
  private lastNetwork: { omr: string; partitions: string; channel?: number } | undefined;
  private ids: Map<number, string> | undefined;
  readonly persistent: boolean;

  private retentionDays: number;

  /** dataDir undefined or not writable: keep everything in memory (lost on restart) */
  constructor(dataDir: string | undefined, retentionDays = 14) {
    this.retentionDays = retentionDays;
    let file = ":memory:";
    if (dataDir) {
      try {
        fs.mkdirSync(dataDir, { recursive: true });
        fs.accessSync(dataDir, fs.constants.W_OK);
        file = path.join(dataDir, "threadflow.db");
      } catch {
        // read-only file system: fall back to memory
      }
    }
    this.persistent = file !== ":memory:";
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS samples (at INTEGER NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS samples_at ON samples (at);
      CREATE INDEX IF NOT EXISTS samples_id ON samples (id, at);
      CREATE TABLE IF NOT EXISTS events (at INTEGER NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL, detail TEXT);
      CREATE INDEX IF NOT EXISTS events_at ON events (at);
      CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS link_samples (at INTEGER NOT NULL, a TEXT NOT NULL, b TEXT NOT NULL, fer REAL, rssi REAL, lq INTEGER);
      CREATE INDEX IF NOT EXISTS link_samples_at ON link_samples (at);
      CREATE INDEX IF NOT EXISTS link_samples_a ON link_samples (a, at);
      CREATE INDEX IF NOT EXISTS link_samples_b ON link_samples (b, at);
      CREATE TABLE IF NOT EXISTS commission_attempts (at INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS known (id TEXT PRIMARY KEY, matter_node INTEGER, reason TEXT NOT NULL, at INTEGER NOT NULL, until INTEGER);
      CREATE TABLE IF NOT EXISTS markers (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, label TEXT NOT NULL, auto INTEGER NOT NULL DEFAULT 0);
    `);
    // last known state survives restarts, so a restart of ThreadFlow does not look like an event
    const row = this.db.prepare("SELECT value FROM state WHERE key = 'last'").get() as { value: string } | undefined;
    if (row) {
      try {
        const saved = JSON.parse(row.value);
        this.last = new Map(Object.entries(saved.devices ?? {}));
        this.lastNetwork = saved.network;
      } catch {
        // start fresh
      }
    }
  }

  /** Compare the current graph with the last known state, store events and (with a new snapshot) samples */
  record(graph: Graph, network: Pick<NetworkInfo, "omrPrefixes" | "partitions" | "dataset"> | undefined, now = Date.now(), snapshot = false) {
    const events: HistoryEvent[] = [];
    const parentOf = new Map<string, string>();
    for (const l of graph.links) if (l.type === "child") parentOf.set(l.target, l.source);
    const firstRun = this.last.size === 0;
    // A graph without diagnostics (start-up, a gap) lacks the routers: comparing it would report
    // every router as gone and back. Only availability changes are trusted then.
    const partial = graph.networks.length === 0;
    const seen = new Set<string>();

    for (const n of graph.nodes) {
      seen.add(n.id);
      const cur: DeviceState = {
        name: n.name,
        available: n.available,
        role: n.role,
        rebootCount: n.device?.rebootCount,
        parent: parentOf.get(n.id),
        matterNodeId: n.matterNodeId,
      };
      let prev = this.last.get(n.id);
      // the same Matter device under another id is not a new device: keep what is known about it
      if (!prev && n.matterNodeId != null)
        for (const [id, s] of this.last)
          if (s.matterNodeId === n.matterNodeId) {
            prev = s;
            this.last.delete(id);
            break;
          }
      const ev = (type: EventType, detail?: string) => events.push({ at: now, id: n.id, name: n.name, type, detail });
      if (!prev) {
        if (!firstRun && !partial) ev("joined");
      } else {
        if (prev.available && !cur.available) ev("offline");
        if (!prev.available && cur.available) ev("online");
        if (prev.rebootCount != null && cur.rebootCount != null && cur.rebootCount > prev.rebootCount)
          ev("restart", String(cur.rebootCount - prev.rebootCount));
        // "unknown" is a gap in the data, not a change
        if (prev.role !== cur.role && prev.role !== "unknown" && cur.role !== "unknown") ev("role", `${prev.role}>${cur.role}`);
        if (prev.parent && cur.parent && prev.parent !== cur.parent) ev("parent", `${prev.parent}>${cur.parent}`);
      }
      this.last.set(n.id, { ...prev, ...cur, rebootCount: cur.rebootCount ?? prev?.rebootCount, parent: cur.parent ?? prev?.parent });
    }
    // devices that disappeared from the graph altogether (removed, or routers that vanished)
    if (!partial)
      for (const [id, prev] of this.last)
        if (!seen.has(id)) {
          events.push({ at: now, id, name: prev.name, type: "left" });
          this.last.delete(id);
        }

    if (network) {
      const omr = network.omrPrefixes.map((p) => p.prefix).sort().join(",");
      const partitions = network.partitions.map((p) => p.id).sort().join(",");
      if (this.lastNetwork) {
        if (omr && this.lastNetwork.omr && omr !== this.lastNetwork.omr)
          events.push({ at: now, id: "network", name: "network", type: "omr", detail: `${this.lastNetwork.omr}>${omr}` });
        if (partitions && this.lastNetwork.partitions && partitions !== this.lastNetwork.partitions)
          events.push({ at: now, id: "network", name: "network", type: "partition", detail: `${this.lastNetwork.partitions}>${partitions}` });
      }
      const channel = network.dataset?.channel;
      if (channel != null && this.lastNetwork?.channel != null && channel !== this.lastNetwork.channel)
        events.push({ at: now, id: "network", name: "network", type: "channel", detail: `${this.lastNetwork.channel}>${channel}` });
      if (omr || partitions || channel != null)
        this.lastNetwork = {
          omr: omr || this.lastNetwork?.omr || "",
          partitions: partitions || this.lastNetwork?.partitions || "",
          channel: channel ?? this.lastNetwork?.channel,
        };
    }

    const insertEvent = this.db.prepare("INSERT INTO events (at, id, name, type, detail) VALUES (?, ?, ?, ?, ?)");
    for (const e of events) insertEvent.run(e.at, e.id, e.name, e.type, e.detail ?? null);
    // network-wide changes become markers on their own, so they show up in every chart
    for (const e of events)
      if (e.id === "network" && (e.type === "channel" || e.type === "omr" || e.type === "partition"))
        this.addMarker(`${e.type}:${e.detail ?? ""}`, e.at, true);

    if (snapshot) {
      const insertSample = this.db.prepare("INSERT INTO samples (at, id, data) VALUES (?, ?, ?)");
      for (const n of graph.nodes)
        insertSample.run(
          now,
          n.id,
          JSON.stringify({ a: n.available ? 1 : 0, r: n.role, t: n.traffic, c: n.counters, rb: n.device?.rebootCount }),
        );
      const insertLink = this.db.prepare("INSERT INTO link_samples (at, a, b, fer, rssi, lq) VALUES (?, ?, ?, ?, ?, ?)");
      for (const l of graph.links) {
        const q = [l.lqIn, l.lqOut].filter((x): x is number => x != null && x > 0);
        insertLink.run(now, l.source, l.target, l.frameErrorRate ?? null, l.rssi ?? null, q.length ? Math.min(...q) : null);
      }
      this.prune(now);
    }
    this.db
      .prepare("INSERT INTO state (key, value) VALUES ('last', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(JSON.stringify({ devices: Object.fromEntries(this.last), network: this.lastNetwork }));
    return events;
  }

  events(sinceMs: number, until = Date.now()): HistoryEvent[] {
    return (
      this.db
        .prepare("SELECT at, id, name, type, detail FROM events WHERE at >= ? AND at <= ? ORDER BY at DESC LIMIT 2000")
        .all(sinceMs, until) as unknown as (HistoryEvent & { detail: string | null })[]
    ).map((e) => ({ ...e, detail: e.detail ?? undefined }));
  }

  /** How many events of a type each device had since a point in time */
  counts(type: EventType, sinceMs: number): Map<string, number> {
    const rows = this.db
      .prepare("SELECT id, COUNT(*) AS n FROM events WHERE type = ? AND at >= ? GROUP BY id")
      .all(type, sinceMs) as { id: string; n: number }[];
    return new Map(rows.map((r) => [r.id, Number(r.n)]));
  }

  /** Since when the history reaches back (ms), for "observed for …" */
  since(): number | undefined {
    const row = this.db.prepare("SELECT MIN(at) AS at FROM (SELECT at FROM samples UNION ALL SELECT at FROM events)").get() as
      | { at: number | null }
      | undefined;
    return row?.at ?? undefined;
  }

  private prune(now: number) {
    const cut = now - this.retentionDays * DAY;
    this.db.prepare("DELETE FROM samples WHERE at < ?").run(cut);
    this.db.prepare("DELETE FROM events WHERE at < ?").run(cut);
    this.db.prepare("DELETE FROM link_samples WHERE at < ?").run(cut);
    this.db.prepare("DELETE FROM markers WHERE at < ?").run(cut);
    this.db.prepare("DELETE FROM commission_attempts WHERE at < ?").run(cut);
  }

  // ---------- Commissioning attempts ----------

  addCommissionAttempt(a: CommissionAttempt) {
    this.db.prepare("INSERT INTO commission_attempts (at, data) VALUES (?, ?)").run(a.at, JSON.stringify(a));
  }

  commissionAttempts(limit = 20): CommissionAttempt[] {
    return (this.db.prepare("SELECT data FROM commission_attempts ORDER BY at DESC LIMIT ?").all(limit) as { data: string }[]).map((r) => JSON.parse(r.data));
  }

  // ---------- Notes marked as done ----------

  dismissed(): Set<string> {
    const row = this.db.prepare("SELECT value FROM state WHERE key = 'dismissed'").get() as { value: string } | undefined;
    return new Set(row ? (JSON.parse(row.value) as string[]) : []);
  }

  setDismissed(key: string, done: boolean) {
    const all = this.dismissed();
    if (done) all.add(key);
    else all.delete(key);
    this.db
      .prepare("INSERT INTO state (key, value) VALUES ('dismissed', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(JSON.stringify([...all]));
  }

  // ---------- Device identity ----------

  /** Extended address per Matter node, as seen in the diagnostics; survives restarts */
  matterIds(): Map<number, string> {
    if (!this.ids) {
      const row = this.db.prepare("SELECT value FROM state WHERE key = 'matter_ids'").get() as { value: string } | undefined;
      this.ids = new Map(row ? (JSON.parse(row.value) as [number, string][]) : []);
    }
    return this.ids;
  }

  rememberMatterIds(graph: Graph) {
    const ids = this.matterIds();
    let changed = false;
    for (const n of graph.nodes)
      if (n.matterNodeId != null && n.extAddress && ids.get(n.matterNodeId) !== n.extAddress) {
        ids.set(n.matterNodeId, n.extAddress);
        changed = true;
      }
    if (changed)
      this.db
        .prepare("INSERT INTO state (key, value) VALUES ('matter_ids', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
        .run(JSON.stringify([...ids]));
  }

  // ---------- Acknowledgement ----------

  /** From when on past events count again, after someone said "seen, start fresh" */
  acknowledgedAt(): number | undefined {
    const row = this.db.prepare("SELECT value FROM state WHERE key = 'acknowledged'").get() as { value: string } | undefined;
    return row ? Number(row.value) || undefined : undefined;
  }

  acknowledge(at: number | undefined) {
    if (at == null) this.db.prepare("DELETE FROM state WHERE key = 'acknowledged'").run();
    else
      this.db
        .prepare("INSERT INTO state (key, value) VALUES ('acknowledged', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
        .run(String(at));
  }

  // ---------- Known problems ----------

  /** Devices marked as a known problem; expired marks are dropped */
  known(now = Date.now()): KnownProblem[] {
    this.db.prepare("DELETE FROM known WHERE until IS NOT NULL AND until <= ?").run(now);
    return (this.db.prepare("SELECT id, matter_node, reason, at, until FROM known").all() as Record<string, unknown>[]).map((r) => ({
      id: String(r.id),
      matterNodeId: r.matter_node == null ? undefined : Number(r.matter_node),
      reason: String(r.reason),
      at: Number(r.at),
      until: r.until == null ? undefined : Number(r.until),
    }));
  }

  setKnown(k: KnownProblem) {
    this.db
      .prepare(
        "INSERT INTO known (id, matter_node, reason, at, until) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET matter_node = excluded.matter_node, reason = excluded.reason, at = excluded.at, until = excluded.until",
      )
      .run(k.id, k.matterNodeId ?? null, k.reason.slice(0, 80), k.at, k.until ?? null);
  }

  clearKnown(id: string) {
    return Number(this.db.prepare("DELETE FROM known WHERE id = ?").run(id).changes) > 0;
  }

  // ---------- Markers ----------

  addMarker(label: string, at = Date.now(), auto = false): Marker {
    const r = this.db.prepare("INSERT INTO markers (at, label, auto) VALUES (?, ?, ?)").run(at, label.slice(0, 80), auto ? 1 : 0);
    return { id: Number(r.lastInsertRowid), at, label: label.slice(0, 80), auto };
  }

  markers(since = 0): Marker[] {
    return (this.db.prepare("SELECT id, at, label, auto FROM markers WHERE at >= ? ORDER BY at DESC").all(since) as unknown as Marker[]).map(
      (m) => ({ ...m, id: Number(m.id), auto: Boolean(m.auto) }),
    );
  }

  deleteMarker(id: number) {
    return Number(this.db.prepare("DELETE FROM markers WHERE id = ?").run(id).changes) > 0;
  }

  // ---------- Time series ----------

  /** Per snapshot: mean frame error rate and RSSI over the device's links, its traffic; and each link on its own */
  deviceHistory(id: string, since: number): DeviceHistory {
    const links = this.db
      .prepare("SELECT at, a, b, fer, rssi FROM link_samples WHERE (a = ? OR b = ?) AND at >= ? ORDER BY at")
      .all(id, id, since) as { at: number; a: string; b: string; fer: number | null; rssi: number | null }[];
    const byAt = new Map<number, { fer: number[]; rssi: number[] }>();
    const perLink: Record<string, SeriesPoint[]> = {};
    for (const r of links) {
      const other = r.a === id ? r.b : r.a;
      (perLink[other] ??= []).push({ at: r.at, fer: r.fer ?? undefined, rssi: r.rssi ?? undefined });
      const slot = byAt.get(r.at) ?? { fer: [], rssi: [] };
      if (r.fer != null) slot.fer.push(r.fer);
      if (r.rssi != null) slot.rssi.push(r.rssi);
      byAt.set(r.at, slot);
    }
    const samples = this.db.prepare("SELECT at, data FROM samples WHERE id = ? AND at >= ? ORDER BY at").all(id, since) as { at: number; data: string }[];
    const traffic = new Map(samples.map((r) => [r.at, JSON.parse(r.data) as { a: number; t?: number }]));
    const ats = [...new Set([...byAt.keys(), ...traffic.keys()])].sort((a, b) => a - b);
    const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : undefined);
    return {
      series: ats.map((at) => ({
        at,
        fer: mean(byAt.get(at)?.fer ?? []),
        rssi: mean(byAt.get(at)?.rssi ?? []),
        traffic: traffic.get(at)?.t,
        available: traffic.get(at) ? traffic.get(at)!.a === 1 : undefined,
      })),
      links: perLink,
    };
  }

  /** Before/after a point in time: the mesh as a whole and every device */
  compare(at: number, windowMs: number, now = Date.now()): Comparison {
    const before = [at - windowMs, at] as const;
    const after = [at, Math.min(at + windowMs, now)] as const;
    const meshFer = (r: readonly [number, number]) =>
      (this.db.prepare("SELECT AVG(fer) AS v, COUNT(DISTINCT at) AS n FROM link_samples WHERE at >= ? AND at < ? AND fer IS NOT NULL").get(r[0], r[1]) as {
        v: number | null;
        n: number;
      }) ?? { v: null, n: 0 };
    const count = (type: string, r: readonly [number, number]) =>
      Number((this.db.prepare("SELECT COUNT(*) AS n FROM events WHERE type = ? AND at >= ? AND at < ?").get(type, r[0], r[1]) as { n: number }).n);
    const perDevice = (r: readonly [number, number]) => {
      const rows = this.db
        .prepare(
          "SELECT id, AVG(fer) AS v FROM (SELECT a AS id, fer FROM link_samples WHERE at >= ? AND at < ? AND fer IS NOT NULL UNION ALL SELECT b AS id, fer FROM link_samples WHERE at >= ? AND at < ? AND fer IS NOT NULL) GROUP BY id",
        )
        .all(r[0], r[1], r[0], r[1]) as { id: string; v: number }[];
      return new Map(rows.map((x) => [x.id, x.v]));
    };
    const b = meshFer(before);
    const a = meshFer(after);
    const db = perDevice(before);
    const da = perDevice(after);
    const devices = [...db.keys()]
      .filter((id) => da.has(id))
      .map((id) => ({ id, before: db.get(id)!, after: da.get(id)! }))
      .sort((x, y) => x.after - x.before - (y.after - y.before));
    return {
      at,
      windowMs,
      mesh: {
        ferBefore: b.v ?? undefined,
        ferAfter: a.v ?? undefined,
        samplesBefore: Number(b.n),
        samplesAfter: Number(a.n),
        offlineBefore: count("offline", before),
        offlineAfter: count("offline", after),
        restartsBefore: count("restart", before),
        restartsAfter: count("restart", after),
      },
      devices,
    };
  }

  close() {
    this.db.close();
  }
}
