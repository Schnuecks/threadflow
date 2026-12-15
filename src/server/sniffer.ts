// Live IEEE 802.15.4 frames from a sniffer radio: an ESP32-C5, C6 or H2 running the Zephyr
// IEEE 802.15.4 sniffer sample, plugged in over USB. Only the unencrypted MAC header is read
// (who sends to whom, sequence numbers, acknowledgements, data requests), so the Thread network
// key is never needed. Signal strength is measured where the sniffer stands, not at the receiver.

import fs from "node:fs";
import tty from "node:tty";
import type { Graph, SniffedTraffic, SnifferStatus } from "../shared/graph.ts";

/** One frame as the sniffer firmware reports it */
export interface Capture {
  /** MAC frame without the FCS */
  psdu: Buffer;
  /** dBm at the sniffer; undefined if the radio gave none */
  rssi?: number;
  lqi: number;
  /** Microseconds since the sniffer booted */
  us: number;
}

const LINE = /psdu: ([0-9a-f]+) power: (-?\d+) lqi: (\d+) time: (\d+)/;
/** The firmware's "no value" for the signal strength */
const RSSI_UNDEFINED = -32768;

/** A capture line, also when the shell prompt is printed in front of it */
export function parseCaptureLine(line: string): Capture | undefined {
  const m = LINE.exec(line);
  if (!m || m[1].length % 2 !== 0 || m[1].length < 6) return undefined;
  const rssi = Number(m[2]);
  return { psdu: Buffer.from(m[1], "hex"), rssi: rssi === RSSI_UNDEFINED ? undefined : rssi, lqi: Number(m[3]), us: Number(m[4]) };
}

export type FrameType = "beacon" | "data" | "ack" | "command" | "other";

export interface MacFrame {
  type: FrameType;
  /** 0 = 2003, 1 = 2006, 2 = 2015 */
  version: number;
  security: boolean;
  framePending: boolean;
  ackRequest: boolean;
  seq?: number;
  dstPan?: number;
  /** "0x9013" for short addresses, 16 hex digits (as ot-ctl prints them) for extended ones */
  dst?: string;
  srcPan?: number;
  src?: string;
  /** MAC command identifier when it is sent in the clear, e.g. 0x04 data request */
  command?: number;
}

export const DATA_REQUEST = 0x04;
export const BROADCAST = "0xFFFF";

const TYPES: Record<number, FrameType> = { 0: "beacon", 1: "data", 2: "ack", 3: "command" };
const KEY_ID_LENGTH = [0, 1, 5, 9];

/** Which PAN identifiers a frame carries (IEEE 802.15.4-2015, table 7-2 for frame version 2) */
function panIds(version: number, dstMode: number, srcMode: number, compressed: boolean): [boolean, boolean] {
  if (version < 2) return [dstMode !== 0, srcMode !== 0 && !(compressed && dstMode !== 0)];
  if (dstMode === 0 && srcMode === 0) return [compressed, false];
  if (srcMode === 0) return [!compressed, false];
  if (dstMode === 0) return [false, !compressed];
  if (dstMode === 3 && srcMode === 3) return [!compressed, false];
  return [true, !compressed];
}

/** The MAC header of a frame; undefined if it is cut short or uses reserved modes */
export function parseMac(psdu: Buffer): MacFrame | undefined {
  if (psdu.length < 3) return undefined;
  const fc = psdu.readUInt16LE(0);
  const version = (fc >> 12) & 3;
  const dstMode = (fc >> 10) & 3;
  const srcMode = (fc >> 14) & 3;
  if (dstMode === 1 || srcMode === 1 || version === 3) return undefined;
  const frame: MacFrame = {
    type: TYPES[fc & 7] ?? "other",
    version,
    security: Boolean(fc & 0x08),
    framePending: Boolean(fc & 0x10),
    ackRequest: Boolean(fc & 0x20),
  };
  let at = 2;
  const need = (n: number) => at + n <= psdu.length;
  const seqSuppressed = version === 2 && Boolean(fc & 0x100);
  if (!seqSuppressed) {
    if (!need(1)) return undefined;
    frame.seq = psdu[at++];
  }
  const address = (mode: number): string | undefined => {
    if (mode === 2) {
      if (!need(2)) return undefined;
      const v = psdu.readUInt16LE(at);
      at += 2;
      return "0x" + v.toString(16).toUpperCase().padStart(4, "0");
    }
    if (!need(8)) return undefined;
    // sent least significant byte first
    const v = Buffer.from(psdu.subarray(at, at + 8)).reverse().toString("hex").toUpperCase();
    at += 8;
    return v;
  };
  const [dstPan, srcPan] = panIds(version, dstMode, srcMode, Boolean(fc & 0x40));
  if (dstPan) {
    if (!need(2)) return undefined;
    frame.dstPan = psdu.readUInt16LE(at);
    at += 2;
  }
  if (dstMode) {
    frame.dst = address(dstMode);
    if (frame.dst == null) return undefined;
  }
  if (srcPan) {
    if (!need(2)) return undefined;
    frame.srcPan = psdu.readUInt16LE(at);
    at += 2;
  }
  if (srcMode) {
    frame.src = address(srcMode);
    if (frame.src == null) return undefined;
  }
  // a compressed source PAN is the destination's
  if (srcMode && frame.srcPan == null) frame.srcPan = frame.dstPan;
  if (frame.type !== "command") return frame;

  if (frame.security) {
    if (!need(1)) return frame;
    const control = psdu[at++];
    const counterSuppressed = version === 2 && Boolean(control & 0x20);
    at += (counterSuppressed ? 0 : 4) + KEY_ID_LENGTH[(control >> 3) & 3];
  }
  if (version === 2 && fc & 0x200) {
    // header IEs stay readable; payload IEs after HT1 are encrypted along with the command id
    for (;;) {
      if (!need(2)) return frame;
      const ie = psdu.readUInt16LE(at);
      at += 2;
      const id = (ie >> 7) & 0xff;
      if (id === 0x7e) return frame;
      if (id === 0x7f) break;
      at += ie & 0x7f;
    }
  }
  if (need(1)) frame.command = psdu[at];
  return frame;
}

/** Counters of one direction between two addresses */
interface Counters {
  frames: number;
  /** Frames that asked for an acknowledgement */
  ackRequested: number;
  /** Of those, how many the sniffer saw acknowledged */
  acked: number;
  /** Frames sent again with the same sequence number */
  retries: number;
  /** MAC data requests: an end device asking its parent for waiting data */
  polls: number;
  rssiSum: number;
  rssiCount: number;
}

export interface SniffedLink {
  src: string;
  dst: string;
  frames: number;
  ackRequested: number;
  acked: number;
  retries: number;
  polls: number;
  /** Average dBm at the sniffer */
  rssi?: number;
}

export interface SniffedPan {
  pan: string;
  frames: number;
  rssi?: number;
}

export interface SnifferSnapshot {
  /** Start of the window (ms since epoch) */
  since: number;
  /** Length of the window in minutes */
  minutes: number;
  frames: number;
  /** Frames of the own PAN; others are counted in foreign */
  ownFrames: number;
  /** Unicast links of the own PAN, one entry per direction */
  links: SniffedLink[];
  /** Broadcast frames per sender of the own PAN */
  broadcasts: { src: string; frames: number }[];
  /** Other networks on the same channel */
  foreign: SniffedPan[];
}

const MINUTE = 60_000;
/** An acknowledgement follows within 192 µs plus the turnaround; leave room for the timestamp jitter */
const ACK_WINDOW_US = 10_000;
/** MAC retries follow within milliseconds; a repeated sequence number much later is a new frame */
const RETRY_WINDOW_US = 250_000;

const pan = (v: number) => "0x" + v.toString(16).toUpperCase().padStart(4, "0");
const empty = (): Counters => ({ frames: 0, ackRequested: 0, acked: 0, retries: 0, polls: 0, rssiSum: 0, rssiCount: 0 });

/** Sums up frames per minute and per direction, for a sliding window */
export class SnifferStats {
  private minutes = new Map<number, { links: Map<string, Counters>; foreign: Map<number, Counters>; frames: number; own: number }>();
  private lastBySource = new Map<string, { seq: number; dst: string; us: number }>();
  private awaitingAck: { seq: number; us: number; counters: Counters } | undefined;
  ownPan: number | undefined;
  private window: number;

  /** window: minutes to keep */
  constructor(window = 10) {
    this.window = window;
  }

  /** A new channel or network: what was counted before no longer applies */
  reset(ownPan?: number) {
    this.minutes.clear();
    this.lastBySource.clear();
    this.awaitingAck = undefined;
    this.ownPan = ownPan;
  }

  /** Counts one capture; returns its MAC header if it could be read */
  add(capture: Capture, now = Date.now()): MacFrame | undefined {
    const frame = parseMac(capture.psdu);
    const key = Math.floor(now / MINUTE);
    let bucket = this.minutes.get(key);
    if (!bucket) {
      bucket = { links: new Map(), foreign: new Map(), frames: 0, own: 0 };
      this.minutes.set(key, bucket);
      for (const k of this.minutes.keys()) if (k <= key - this.window) this.minutes.delete(k);
    }
    bucket.frames++;
    if (!frame) return undefined;

    if (frame.type === "ack") {
      const wait = this.awaitingAck;
      if (wait && frame.seq === wait.seq && capture.us >= wait.us && capture.us - wait.us <= ACK_WINDOW_US) wait.counters.acked++;
      this.awaitingAck = undefined;
      return frame;
    }
    const framePan = frame.dstPan ?? frame.srcPan;
    if (this.ownPan != null && framePan != null && framePan !== this.ownPan) {
      const c = bucket.foreign.get(framePan) ?? empty();
      bucket.foreign.set(framePan, c);
      c.frames++;
      if (capture.rssi != null) {
        c.rssiSum += capture.rssi;
        c.rssiCount++;
      }
      return frame;
    }
    bucket.own++;
    if (!frame.src || !frame.dst) return frame;
    const link = `${frame.src}>${frame.dst}`;
    const c = bucket.links.get(link) ?? empty();
    bucket.links.set(link, c);
    c.frames++;
    if (capture.rssi != null) {
      c.rssiSum += capture.rssi;
      c.rssiCount++;
    }
    if (frame.type === "command" && frame.command === DATA_REQUEST) c.polls++;
    if (frame.seq != null) {
      const last = this.lastBySource.get(frame.src);
      if (last && last.seq === frame.seq && last.dst === frame.dst && capture.us >= last.us && capture.us - last.us <= RETRY_WINDOW_US) c.retries++;
      this.lastBySource.set(frame.src, { seq: frame.seq, dst: frame.dst, us: capture.us });
    }
    if (frame.ackRequest && frame.dst !== BROADCAST && frame.seq != null) {
      c.ackRequested++;
      this.awaitingAck = { seq: frame.seq, us: capture.us, counters: c };
    } else {
      this.awaitingAck = undefined;
    }
    return frame;
  }

  snapshot(now = Date.now()): SnifferSnapshot {
    const current = Math.floor(now / MINUTE);
    const from = current - this.window + 1;
    const links = new Map<string, Counters>();
    const foreign = new Map<number, Counters>();
    let frames = 0;
    let own = 0;
    let first: number | undefined;
    const add = (into: Map<any, Counters>, k: unknown, c: Counters) => {
      const t = into.get(k) ?? empty();
      into.set(k, t);
      for (const f of Object.keys(t) as (keyof Counters)[]) t[f] += c[f];
    };
    for (const [k, b] of this.minutes) {
      if (k < from || k > current) continue;
      first = first == null ? k : Math.min(first, k);
      frames += b.frames;
      own += b.own;
      for (const [l, c] of b.links) add(links, l, c);
      for (const [p, c] of b.foreign) add(foreign, p, c);
    }
    const rssi = (c: Counters) => (c.rssiCount ? Math.round(c.rssiSum / c.rssiCount) : undefined);
    const unicast: SniffedLink[] = [];
    const broadcasts: { src: string; frames: number }[] = [];
    for (const [l, c] of links) {
      const [src, dst] = l.split(">");
      if (dst === BROADCAST) {
        broadcasts.push({ src, frames: c.frames });
        continue;
      }
      const { rssiSum: _s, rssiCount: _n, ...counts } = c;
      const r = rssi(c);
      unicast.push(r != null ? { src, dst, ...counts, rssi: r } : { src, dst, ...counts });
    }
    unicast.sort((a, b) => b.frames - a.frames);
    broadcasts.sort((a, b) => b.frames - a.frames);
    const sniffedPans = [...foreign]
      .map(([p, c]) => {
        const r = rssi(c);
        return r != null ? { pan: pan(p), frames: c.frames, rssi: r } : { pan: pan(p), frames: c.frames };
      })
      .sort((a, b) => b.frames - a.frames);
    const start = first ?? current;
    return {
      since: start * MINUTE,
      minutes: current - start + 1,
      frames,
      ownFrames: own,
      links: unicast,
      broadcasts,
      foreign: sniffedPans,
    };
  }
}

/** What a sniffer line means for the device's state, apart from captures */
const REPLY = /^(?:.*\$ )?(stopped|already stopped|started|already started|channel (\d+)|enq=(\d+) drop=(\d+).*)\s*$/;
// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;

const RECONNECT = 15_000;
const STATS_EVERY = 60_000;
const ANSWER_TIMEOUT = 3_000;

/** The sniffer radio on a serial port: opens it, tunes it to the network's channel and keeps it running */
export class SnifferRadio {
  status: SnifferStatus;
  onStatus?: (status: SnifferStatus) => void;
  private fd: number | undefined;
  private stream: tty.ReadStream | undefined;
  private buffer = "";
  private waiting: { match: (reply: string) => boolean; done: (ok: boolean) => void } | undefined;
  private channel: number | undefined;
  private timer: NodeJS.Timeout | undefined;
  private statsTimer: NodeJS.Timeout | undefined;
  private stopped = false;
  private tuning: Promise<void> | undefined;
  readonly device: string;
  private onCapture: (capture: Capture) => void;
  private log: (...args: unknown[]) => void;

  constructor(device: string, onCapture: (capture: Capture) => void, log: (...args: unknown[]) => void) {
    this.device = device;
    this.onCapture = onCapture;
    this.log = log;
    this.status = { device, connected: false, frames: 0 };
  }

  start() {
    this.stopped = false;
    this.open();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    clearInterval(this.statsTimer);
    this.close();
  }

  /** Listen on this channel; called whenever the border router's dataset is read */
  tune(channel: number | undefined) {
    if (channel == null || channel < 11 || channel > 26 || channel === this.channel) return;
    this.channel = channel;
    if (this.stream) void this.retune();
  }

  private setStatus(patch: Partial<SnifferStatus>) {
    this.status = { ...this.status, ...patch };
    this.onStatus?.(this.status);
  }

  private open() {
    if (this.stopped || this.stream) return;
    try {
      const fd = fs.openSync(this.device, fs.constants.O_RDWR | fs.constants.O_NOCTTY);
      if (!tty.isatty(fd)) {
        fs.closeSync(fd);
        throw new Error("not a serial port");
      }
      this.fd = fd;
      const stream = new tty.ReadStream(fd);
      // no echo, no line editing: the firmware's shell must not see its own output again
      stream.setRawMode(true);
      stream.on("data", (d: Buffer) => this.read(d.toString("latin1")));
      stream.on("error", (e) => this.fail(e.message));
      stream.on("close", () => this.fail("closed"));
      this.stream = stream;
    } catch (e) {
      this.fail((e as Error).message);
      return;
    }
    this.log(`Sniffer ${this.device}: opened`);
    // the firmware starts on its default channel; tune only once the network's channel is known
    if (this.channel != null) void this.retune();
    else this.setStatus({ connected: false, error: "waiting for the network's channel" });
    clearInterval(this.statsTimer);
    this.statsTimer = setInterval(() => {
      // never in the middle of tuning, which waits for its own replies
      if (!this.tuning && !this.waiting) void this.command("sniffer stats", (r) => r.startsWith("enq="));
    }, STATS_EVERY);
  }

  private close() {
    const stream = this.stream;
    this.stream = undefined;
    this.fd = undefined;
    this.waiting?.done(false);
    this.waiting = undefined;
    stream?.removeAllListeners("close");
    stream?.destroy();
  }

  private fail(message: string) {
    if (this.stream || this.status.connected || this.status.error !== message) this.log(`Sniffer ${this.device}: ${message}`);
    this.close();
    clearInterval(this.statsTimer);
    this.setStatus({ connected: false, error: message });
    clearTimeout(this.timer);
    if (!this.stopped) this.timer = setTimeout(() => this.open(), RECONNECT);
  }

  private async retune() {
    if (this.tuning) return this.tuning;
    this.tuning = (async () => {
      try {
        if (!(await this.command("sniffer stop", (r) => r.endsWith("stopped")))) throw new Error("no answer from the sniffer firmware");
        if (this.channel != null && !(await this.command(`sniffer channel ${this.channel}`, (r) => r === `channel ${this.channel}`)))
          throw new Error(`could not set channel ${this.channel}`);
        if (!(await this.command("sniffer start", (r) => r.endsWith("started")))) throw new Error("the sniffer did not start");
        this.setStatus({ connected: true, channel: this.channel, error: undefined });
        this.log(`Sniffer ${this.device}: listening on channel ${this.channel}`);
      } catch (e) {
        this.fail((e as Error).message);
      } finally {
        this.tuning = undefined;
      }
    })();
    return this.tuning;
  }

  /** Send a shell command and wait for the reply that matches */
  private command(text: string, match: (reply: string) => boolean): Promise<boolean> {
    const fd = this.fd;
    if (fd == null) return Promise.resolve(false);
    return new Promise((resolve) => {
      const timer = setTimeout(() => finish(false), ANSWER_TIMEOUT);
      const finish = (ok: boolean) => {
        clearTimeout(timer);
        if (this.waiting === waiting) this.waiting = undefined;
        resolve(ok);
      };
      const waiting = { match, done: finish };
      this.waiting?.done(false);
      this.waiting = waiting;
      fs.write(fd, `\r\n${text}\r\n`, (e) => e && finish(false));
    });
  }

  private read(text: string) {
    this.buffer += text;
    let i: number;
    while ((i = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, i).replace(ANSI, "").trim();
      this.buffer = this.buffer.slice(i + 1);
      const capture = parseCaptureLine(line);
      if (capture) {
        this.status.frames++;
        this.onCapture(capture);
        continue;
      }
      const m = REPLY.exec(line);
      if (!m) continue;
      const reply = m[1];
      if (m[3] != null) this.status.dropped = Number(m[4]);
      if (this.waiting?.match(reply)) this.waiting.done(true);
    }
    // a line without its end that keeps growing is not from the firmware
    if (this.buffer.length > 4096) this.buffer = "";
  }
}

/** Sniffer radio and its counts, following the network the border router's dataset describes */
export class Sniffer {
  readonly stats = new SnifferStats();
  readonly children = new ChildMatcher();
  readonly radio: SnifferRadio;
  private channel: number | undefined;

  constructor(device: string, log: (...args: unknown[]) => void) {
    this.radio = new SnifferRadio(device, (c) => this.capture(c), log);
  }

  /** One frame from the radio; also feeds the child matching */
  capture(c: Capture, now = Date.now()) {
    const f = this.stats.add(c, now);
    if (f?.type === "data" && f.src?.length === 6 && (this.stats.ownPan == null || f.srcPan === this.stats.ownPan)) {
      const rloc = parseInt(f.src, 16);
      if (rloc & CHILD_MASK && rloc !== 0xffff) this.children.frame(rloc, now);
    }
  }

  start() {
    this.radio.start();
  }

  stop() {
    this.radio.stop();
  }

  /** Channel and PAN id (e.g. "0xDB74") of the own network; counts start over when they change */
  follow(channel: number | undefined, panId: string | undefined) {
    const pan = panId && /^0x[0-9a-f]{1,4}$/i.test(panId) ? parseInt(panId, 16) : undefined;
    if (channel === this.channel && pan === this.stats.ownPan) return;
    this.channel = channel;
    this.stats.reset(pan);
    this.children.reset();
    this.radio.tune(channel);
  }
}

const CHILD_MASK = 0x1ff;
/** A report reaches the Matter server up to a few seconds after the device's radio sent it */
const REPORT_BEFORE = 4_000;
const REPORT_AFTER = 500;

/**
 * Learns which child RLOC16 belongs to which end device. End devices tell Matter neither their RLOC16
 * nor their extended address, and a parent usually has several children. But when a device's report
 * reaches the Matter server, its radio sent data frames to the parent just before: over a few reports
 * only one of the parent's children fits every time. Child ids change when a device attaches anew,
 * so older evidence fades.
 */
export class ChildMatcher {
  private recent: { rloc: number; at: number }[] = [];
  private scores = new Map<string, Map<number, number>>();
  private lastReport = new Map<string, number>();

  reset() {
    this.recent = [];
    this.scores.clear();
    this.lastReport.clear();
  }

  /** A data frame from a child address */
  frame(rloc16: number, at: number) {
    this.recent.push({ rloc: rloc16, at });
    while (this.recent.length && this.recent[0].at < at - REPORT_BEFORE - REPORT_AFTER) this.recent.shift();
    if (this.recent.length > 2000) this.recent.splice(0, this.recent.length - 2000);
  }

  /** The Matter server got a report from this end device, whose parent has this RLOC16 */
  report(nodeId: string, parentRloc16: number, at: number) {
    // one report brings several attributes; count it once
    const last = this.lastReport.get(nodeId);
    this.lastReport.set(nodeId, at);
    if (last != null && at - last < REPORT_BEFORE) return;
    const parent = parentRloc16 & ~CHILD_MASK;
    const candidates = new Set(
      this.recent.filter((f) => (f.rloc & ~CHILD_MASK) === parent && f.at >= at - REPORT_BEFORE && f.at <= at + REPORT_AFTER).map((f) => f.rloc),
    );
    if (!candidates.size) return;
    const s = this.scores.get(nodeId) ?? new Map<number, number>();
    this.scores.set(nodeId, s);
    for (const [k, v] of s) s.set(k, v * 0.8);
    for (const c of candidates) s.set(c, (s.get(c) ?? 0) + 1 / candidates.size);
  }

  /** For the API: frames waiting to be matched, devices that reported, and the evidence per device */
  summary() {
    return {
      recent: this.recent.length,
      reports: this.lastReport.size,
      scores: Object.fromEntries([...this.scores].map(([id, s]) => [id, Object.fromEntries([...s].map(([r, v]) => ["0x" + r.toString(16), Math.round(v * 100) / 100]))])),
    };
  }

  /** Child RLOC16 per device id, only where the evidence is clear and no other device claims it */
  matches(): Map<string, number> {
    const best = new Map<number, { id: string; score: number }>();
    for (const [id, s] of this.scores) {
      const sorted = [...s].sort((a, b) => b[1] - a[1]);
      const [top, second] = sorted;
      if (!top || top[1] < 1.5 || (second && top[1] < 2 * second[1])) continue;
      const other = best.get(top[0]);
      if (!other || other.score < top[1]) best.set(top[0], { id, score: top[1] });
    }
    return new Map([...best].map(([rloc, { id }]) => [id, rloc]));
  }
}

/** Puts the sniffed traffic onto the graph: on links between known devices, and data requests on end devices */
export function attachSniffed(graph: Graph, snap: SnifferSnapshot, children = new Map<string, number>()) {
  const ids = new Map<string, string>();
  const short = (v: number) => "0x" + v.toString(16).toUpperCase().padStart(4, "0");
  for (const n of graph.nodes) {
    if (n.extAddress) ids.set(n.extAddress.toUpperCase(), n.id);
    const rloc = n.rloc16 ?? children.get(n.id);
    if (rloc != null) ids.set(short(rloc), n.id);
  }
  const pairs = new Map<string, SniffedTraffic & { rssiWeight: number }>();
  const polls = new Map<string, number>();
  for (const l of snap.links) {
    const a = ids.get(l.src);
    const b = ids.get(l.dst);
    if (!a || !b || a === b) continue;
    if (l.polls) polls.set(a, (polls.get(a) ?? 0) + l.polls);
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    const t = pairs.get(key) ?? { minutes: snap.minutes, frames: 0, ackRequested: 0, acked: 0, retries: 0, rssiWeight: 0 };
    pairs.set(key, t);
    if (l.rssi != null) {
      t.rssi = ((t.rssi ?? 0) * t.rssiWeight + l.rssi * l.frames) / (t.rssiWeight + l.frames);
      t.rssiWeight += l.frames;
    }
    t.frames += l.frames;
    t.ackRequested += l.ackRequested;
    t.acked += l.acked;
    t.retries += l.retries;
  }
  for (const link of graph.links) {
    const a = String(link.source);
    const b = String(link.target);
    const t = pairs.get(a < b ? `${a}|${b}` : `${b}|${a}`);
    if (!t) continue;
    const { rssiWeight: _w, ...traffic } = t;
    link.sniffed = traffic.rssi != null ? { ...traffic, rssi: Math.round(traffic.rssi) } : traffic;
  }
  for (const n of graph.nodes) {
    const p = polls.get(n.id);
    if (p) n.polls = Math.round((p / snap.minutes) * 10) / 10;
  }
}
