// Memory of the mesh: a sample per device for every diagnostics snapshot, and events derived from
// the differences between samples (restart, offline, parent change, prefix change, …). The doctor
// needs this to see what happens over time; a single snapshot cannot tell a flapping device from a
// healthy one.

import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import type { Graph, NetworkInfo } from "../shared/graph.ts";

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
}

const DAY = 24 * 3600_000;

export class History {
  private db: DatabaseSync;
  private last = new Map<string, DeviceState>();
  private lastNetwork: { omr: string; partitions: string; channel?: number } | undefined;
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
    const seen = new Set<string>();

    for (const n of graph.nodes) {
      seen.add(n.id);
      const cur: DeviceState = {
        name: n.name,
        available: n.available,
        role: n.role,
        rebootCount: n.device?.rebootCount,
        parent: parentOf.get(n.id),
      };
      const prev = this.last.get(n.id);
      const ev = (type: EventType, detail?: string) => events.push({ at: now, id: n.id, name: n.name, type, detail });
      if (!prev) {
        if (!firstRun) ev("joined");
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

    if (snapshot) {
      const insertSample = this.db.prepare("INSERT INTO samples (at, id, data) VALUES (?, ?, ?)");
      for (const n of graph.nodes)
        insertSample.run(
          now,
          n.id,
          JSON.stringify({ a: n.available ? 1 : 0, r: n.role, t: n.traffic, c: n.counters, rb: n.device?.rebootCount }),
        );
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
  }

  close() {
    this.db.close();
  }
}
