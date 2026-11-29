// Noise per Thread channel, measured by the border router's radio (energy scans written by
// tools/otbr-spectrum.sh). ThreadFlow reads new lines from the file, keeps them in the history
// database and sums them up per channel: how loud a channel usually is and how loud it gets.

import fs from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import type { SpectrumInfo } from "../shared/graph.ts";

export const THREAD_CHANNELS = Array.from({ length: 16 }, (_, i) => 11 + i);

/** Quantile of sorted numbers (linear interpolation) */
export function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/** Parse one line of the scan file; undefined for anything that is not a scan */
export function parseScanLine(line: string): { at: number; source: string; scan: Record<number, number> } | undefined {
  try {
    const d = JSON.parse(line);
    if (typeof d.at !== "number" || typeof d.scan !== "object") return undefined;
    const scan: Record<number, number> = {};
    for (const [ch, v] of Object.entries(d.scan)) {
      const c = Number(ch);
      if (THREAD_CHANNELS.includes(c) && typeof v === "number" && v < 0 && v > -128) scan[c] = v;
    }
    return Object.keys(scan).length ? { at: d.at, source: String(d.source ?? "otbr"), scan } : undefined;
  } catch {
    return undefined;
  }
}

export class Spectrum {
  private db: DatabaseSync;
  private file: string | undefined;
  private offset = 0;

  constructor(db: DatabaseSync, file: string | undefined) {
    this.db = db;
    this.file = file;
    db.exec(`
      CREATE TABLE IF NOT EXISTS spectrum (at INTEGER NOT NULL, source TEXT NOT NULL, channel INTEGER NOT NULL, rssi INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS spectrum_at ON spectrum (at);
    `);
    const row = db.prepare("SELECT value FROM state WHERE key = 'spectrum_offset'").get() as { value: string } | undefined;
    this.offset = row ? Number(row.value) || 0 : 0;
  }

  get available() {
    return !!this.file && fs.existsSync(this.file);
  }

  /** Read lines added to the scan file since the last call */
  ingest(): number {
    if (!this.file || !fs.existsSync(this.file)) return 0;
    const size = fs.statSync(this.file).size;
    // the file was truncated or replaced: start over
    if (size < this.offset) this.offset = 0;
    if (size === this.offset) return 0;
    const fd = fs.openSync(this.file, "r");
    const buf = Buffer.alloc(Math.min(size - this.offset, 8 * 1024 * 1024));
    try {
      fs.readSync(fd, buf, 0, buf.length, this.offset);
    } finally {
      fs.closeSync(fd);
    }
    const text = buf.toString("utf8");
    // only complete lines; a half-written last line is read next time
    const end = text.lastIndexOf("\n") + 1;
    const insert = this.db.prepare("INSERT INTO spectrum (at, source, channel, rssi) VALUES (?, ?, ?, ?)");
    let n = 0;
    for (const line of text.slice(0, end).split("\n")) {
      const s = parseScanLine(line);
      if (!s) continue;
      for (const [ch, v] of Object.entries(s.scan)) insert.run(s.at, s.source, Number(ch), v);
      n++;
    }
    this.offset += Buffer.byteLength(text.slice(0, end), "utf8");
    this.db.prepare("INSERT INTO state (key, value) VALUES ('spectrum_offset', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(this.offset));
    return n;
  }

  prune(before: number) {
    this.db.prepare("DELETE FROM spectrum WHERE at < ?").run(before);
  }

  /** Noise per channel since a point in time: median (usual level), 90th percentile (how loud it gets), maximum */
  summary(since: number, allowed: number[] | undefined, current: number | undefined): SpectrumInfo {
    const rows = this.db.prepare("SELECT channel, rssi FROM spectrum WHERE at >= ?").all(since) as { channel: number; rssi: number }[];
    const scans = Number((this.db.prepare("SELECT COUNT(DISTINCT at) AS n FROM spectrum WHERE at >= ?").get(since) as { n: number }).n);
    const last = this.db.prepare("SELECT MAX(at) AS at FROM spectrum").get() as { at: number | null };
    const by = new Map<number, number[]>();
    for (const r of rows) by.set(r.channel, [...(by.get(r.channel) ?? []), r.rssi]);
    return {
      scans,
      since,
      lastScan: last.at ?? undefined,
      current,
      allowed,
      channels: THREAD_CHANNELS.map((channel) => {
        const v = (by.get(channel) ?? []).sort((a, b) => a - b);
        return v.length
          ? { channel, median: Math.round(quantile(v, 0.5)), p90: Math.round(quantile(v, 0.9)), max: v.at(-1)!, samples: v.length }
          : { channel, samples: 0 };
      }),
    };
  }
}

/**
 * Is there an allowed channel that is clearly quieter than the current one? Compared by the 90th
 * percentile (the loud moments are what costs packets), with enough scans to mean something.
 */
export function quieterChannel(s: SpectrumInfo, minScans = 30, minGainDb = 10) {
  if (s.scans < minScans || s.current == null) return undefined;
  const cur = s.channels.find((c) => c.channel === s.current);
  if (cur?.p90 == null) return undefined;
  const candidates = s.channels.filter(
    (c) => c.p90 != null && c.channel !== s.current && (!s.allowed || s.allowed.includes(c.channel)),
  );
  candidates.sort((a, b) => a.p90! - b.p90!);
  const best = candidates[0];
  if (!best || cur.p90 - best.p90! < minGainDb) return undefined;
  return { current: cur.channel, currentP90: cur.p90, best: best.channel, bestP90: best.p90!, gain: cur.p90 - best.p90! };
}
