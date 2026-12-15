import { test } from "node:test";
import assert from "node:assert/strict";
import { attachSniffed, ChildMatcher, parseCaptureLine, parseMac, Sniffer, SnifferRadio, SnifferStats, type Capture } from "../src/server/sniffer.ts";
import type { Graph } from "../src/shared/graph.ts";

const PAN = 0x1234;
const le16 = (v: number) => [v & 0xff, v >> 8];
const ext = (hex: string) => [...Buffer.from(hex, "hex").reverse()];

/** Thread-style 2006 frame between short addresses, PAN id compressed */
function frame(opts: { type?: number; seq: number; src: number; dst: number; ack?: boolean; secure?: boolean; pan?: number; command?: number }) {
  const type = opts.type ?? 1;
  const fc = type | (opts.secure ? 0x08 : 0) | (opts.ack ? 0x20 : 0) | 0x40 | (2 << 10) | (1 << 12) | (2 << 14);
  const bytes = [...le16(fc), opts.seq, ...le16(opts.pan ?? PAN), ...le16(opts.dst), ...le16(opts.src)];
  // security level 5, key id mode 1: control, frame counter, key index
  if (opts.secure) bytes.push(0x0d, 1, 0, 0, 0, 0x3f);
  if (opts.command != null) bytes.push(opts.command);
  bytes.push(0xaa, 0xbb, 0xcc, 0xdd);
  return Buffer.from(bytes);
}
const ack = (seq: number) => Buffer.from([0x02, 0x00, seq]);
const cap = (psdu: Buffer, us: number, rssi = -60): Capture => ({ psdu, rssi, lqi: 100, us });

test("capture lines: also behind the shell prompt, undefined signal strength dropped", () => {
  const c = parseCaptureLine("uart:~$ psdu: 0200f9 power: -76 lqi: 5 time: 3643180");
  assert.deepEqual(c, { psdu: Buffer.from([2, 0, 0xf9]), rssi: -76, lqi: 5, us: 3643180 });
  assert.equal(parseCaptureLine("psdu: 0200f9 power: -32768 lqi: 5 time: 1")?.rssi, undefined);
  assert.equal(parseCaptureLine("psdu: 0200f power: -1 lqi: 5 time: 1"), undefined);
  assert.equal(parseCaptureLine("[00:00:00.822,000] <inf> sniffer: started"), undefined);
});

test("MAC header: data request with security, addresses in the clear", () => {
  const f = parseMac(frame({ type: 3, seq: 0xf9, src: 0x9013, dst: 0x9000, ack: true, secure: true, command: 0x04 }))!;
  assert.deepEqual(f, {
    type: "command",
    version: 1,
    security: true,
    framePending: false,
    ackRequest: true,
    seq: 0xf9,
    dstPan: PAN,
    dst: "0x9000",
    srcPan: PAN,
    src: "0x9013",
    command: 0x04,
  });
});

test("MAC header: extended source is printed most significant byte first", () => {
  const fc = 0x01 | 0x40 | (2 << 10) | (1 << 12) | (3 << 14);
  const f = parseMac(Buffer.from([...le16(fc), 7, ...le16(PAN), 0xff, 0xff, ...ext("1A2B3C4D5E6F7081"), 0x00]))!;
  assert.equal(f.src, "1A2B3C4D5E6F7081");
  assert.equal(f.dst, "0xFFFF");
  assert.equal(f.srcPan, PAN);
});

test("MAC header: frame version 2 PAN id rules, cut-off frames and reserved modes", () => {
  // short → short without compression: both PAN ids
  const fc = 0x01 | (2 << 10) | (2 << 12) | (2 << 14);
  const f = parseMac(Buffer.from([...le16(fc), 1, ...le16(PAN), 0x00, 0x90, ...le16(0x4321), 0x13, 0x90]))!;
  assert.deepEqual([f.dstPan, f.dst, f.srcPan, f.src], [PAN, "0x9000", 0x4321, "0x9013"]);
  // extended → extended without compression: only the destination PAN id
  const fe = 0x01 | (3 << 10) | (2 << 12) | (3 << 14);
  const g = parseMac(Buffer.from([...le16(fe), 1, ...le16(PAN), ...ext("0000000000000001"), ...ext("0000000000000002")]))!;
  assert.deepEqual([g.dstPan, g.dst, g.srcPan, g.src], [PAN, "0000000000000001", PAN, "0000000000000002"]);
  // sequence number suppressed
  const fs = 0x02 | 0x100 | (2 << 12);
  assert.equal(parseMac(Buffer.from([...le16(fs)]))?.seq, undefined);
  assert.equal(parseMac(frame({ seq: 1, src: 1, dst: 2 }).subarray(0, 6)), undefined);
  assert.equal(parseMac(Buffer.from([0x01, 0x04, 0x00])), undefined);
});

test("MAC header: header IEs are skipped, a command id after payload IEs is not readable", () => {
  const fc = 0x03 | 0x200 | 0x40 | (2 << 10) | (2 << 12) | (2 << 14);
  const head = [...le16(fc), 1, ...le16(PAN), 0x00, 0x90, 0x13, 0x90];
  // one header IE (id 0x1a, 2 bytes), then HT2: the command id follows in the clear
  const ie = (id: number, len: number) => le16((id << 7) | len);
  assert.equal(parseMac(Buffer.from([...head, ...ie(0x1a, 2), 0, 0, ...ie(0x7f, 0), 0x04]))?.command, 0x04);
  assert.equal(parseMac(Buffer.from([...head, ...ie(0x7e, 0), 0x04]))?.command, undefined);
});

test("counts: acknowledgements, retries, data requests, broadcasts and other networks", () => {
  const s = new SnifferStats(10);
  s.reset(PAN);
  const t = 1_000_000;
  // acknowledged frame
  s.add(cap(frame({ seq: 1, src: 0x9000, dst: 0x4400, ack: true }), 1000), t);
  s.add(cap(ack(1), 1500), t);
  // sent three times, the third one acknowledged
  s.add(cap(frame({ seq: 2, src: 0x9000, dst: 0x4400, ack: true }), 10_000, -70), t);
  s.add(cap(frame({ seq: 2, src: 0x9000, dst: 0x4400, ack: true }), 20_000, -70), t);
  s.add(cap(frame({ seq: 2, src: 0x9000, dst: 0x4400, ack: true }), 30_000, -70), t);
  s.add(cap(ack(2), 30_400), t);
  // an ack for another sequence number or much too late does not count
  s.add(cap(frame({ seq: 3, src: 0x9000, dst: 0x4400, ack: true }), 40_000), t);
  s.add(cap(ack(4), 40_300), t);
  s.add(cap(frame({ seq: 5, src: 0x9000, dst: 0x4400, ack: true }), 50_000), t);
  s.add(cap(ack(5), 90_000), t);
  // the same sequence number a second later is a new frame, not a retry
  s.add(cap(frame({ seq: 5, src: 0x9000, dst: 0x4400 }), 1_200_000), t);
  // an end device polls its parent
  s.add(cap(frame({ type: 3, seq: 9, src: 0x9013, dst: 0x9000, ack: true, secure: true, command: 0x04 }), 2_000_000), t);
  s.add(cap(frame({ seq: 10, src: 0x9013, dst: 0xffff }), 2_100_000), t);
  s.add(cap(frame({ seq: 1, src: 0x0001, dst: 0x0002, pan: 0xabcd }), 2_200_000, -90), t);
  s.add(cap(Buffer.from([0x01]), 2_300_000), t);

  const snap = s.snapshot(t);
  assert.equal(snap.frames, 15);
  assert.equal(snap.ownFrames, 9);
  const out = snap.links.find((l) => l.src === "0x9000")!;
  assert.deepEqual(
    { frames: out.frames, ackRequested: out.ackRequested, acked: out.acked, retries: out.retries },
    { frames: 7, ackRequested: 6, acked: 2, retries: 2 },
  );
  assert.equal(out.rssi, -64);
  const poll = snap.links.find((l) => l.src === "0x9013")!;
  assert.deepEqual([poll.dst, poll.polls], ["0x9000", 1]);
  assert.deepEqual(snap.broadcasts, [{ src: "0x9013", frames: 1 }]);
  assert.deepEqual(snap.foreign, [{ pan: "0xABCD", frames: 1, rssi: -90 }]);
});

test("counts: a sliding window of whole minutes", () => {
  const s = new SnifferStats(3);
  s.reset(PAN);
  const minute = 60_000;
  for (let m = 0; m < 5; m++) s.add(cap(frame({ seq: m, src: 0x9000, dst: 0x4400 }), m * 1_000_000), m * minute);
  const snap = s.snapshot(4 * minute);
  assert.deepEqual([snap.frames, snap.minutes, snap.since], [3, 3, 2 * minute]);
  s.reset(PAN);
  assert.equal(s.snapshot(4 * minute).frames, 0);
});

test("graph: traffic lands on the link between the devices, polls on the end device", () => {
  const graph: Graph = {
    networks: [],
    builtAt: 0,
    nodes: [
      { id: "AAAAAAAAAAAAAAAA", name: "Router", kind: "thread", role: "router", available: true, extAddress: "AAAAAAAAAAAAAAAA", rloc16: 0x9000 },
      { id: "BBBBBBBBBBBBBBBB", name: "Other", kind: "thread", role: "router", available: true, extAddress: "BBBBBBBBBBBBBBBB", rloc16: 0x4400 },
      { id: "matter:7", name: "Sensor", kind: "matter", role: "sleepy_end_device", available: true, rloc16: 0x9013 },
    ],
    links: [
      { source: "AAAAAAAAAAAAAAAA", target: "BBBBBBBBBBBBBBBB", type: "router" },
      { source: "matter:7", target: "AAAAAAAAAAAAAAAA", type: "child" },
    ],
  };
  attachSniffed(graph, {
    since: 0,
    minutes: 2,
    frames: 0,
    ownFrames: 0,
    broadcasts: [],
    foreign: [],
    links: [
      { src: "0x9000", dst: "0x4400", frames: 30, ackRequested: 30, acked: 27, retries: 3, polls: 0, rssi: -60 },
      { src: "BBBBBBBBBBBBBBBB", dst: "0x9000", frames: 10, ackRequested: 10, acked: 10, retries: 0, polls: 0, rssi: -80 },
      { src: "0x9013", dst: "0x9000", frames: 12, ackRequested: 12, acked: 12, retries: 0, polls: 9 },
      { src: "0x9999", dst: "0x9000", frames: 5, ackRequested: 5, acked: 5, retries: 0, polls: 0 },
    ],
  });
  assert.deepEqual(graph.links[0].sniffed, { minutes: 2, frames: 40, ackRequested: 40, acked: 37, retries: 3, rssi: -65 });
  assert.deepEqual(graph.links[1].sniffed, { minutes: 2, frames: 12, ackRequested: 12, acked: 12, retries: 0 });
  assert.equal(graph.nodes[2].polls, 4.5);
  assert.equal(graph.nodes[0].polls, undefined);
});

test("sniffer: counts start over only when channel or PAN id change", () => {
  const sn = new Sniffer("/dev/null", () => {});
  sn.follow(25, "0x1234");
  sn.stats.add(cap(frame({ seq: 1, src: 0x9000, dst: 0x4400 }), 1), 0);
  sn.follow(25, "0x1234");
  assert.equal(sn.stats.snapshot(0).frames, 1);
  sn.follow(15, "0x1234");
  assert.equal(sn.stats.snapshot(0).frames, 0);
  assert.equal(sn.stats.ownPan, 0x1234);
});

test("radio: captures are passed on, replies to commands are recognised, colours stripped", () => {
  const got: Capture[] = [];
  const r = new SnifferRadio("/dev/null", (c) => got.push(c), () => {});
  const replies: string[] = [];
  (r as any).waiting = { match: (x: string) => (replies.push(x), x === "channel 25"), done: (ok: boolean) => replies.push(`done ${ok}`) };
  (r as any).read("\x1b[1;32muart:~$ \x1b[msniffer channel 25\r\nchan");
  (r as any).read("nel 25\r\n\x1b[1;32muart:~$ \x1b[mpsdu: 0200f9 power: -53 lqi: 9 time: 5\r\nenq=10 drop=2 tx_rec=1\r\n");
  assert.deepEqual(replies, ["channel 25", "done true", "enq=10 drop=2 tx_rec=1"]);
  assert.equal(got.length, 1);
  assert.deepEqual([r.status.frames, r.status.dropped], [1, 2]);
});

test("children: the child that sends right before each report belongs to the device", () => {
  const m = new ChildMatcher();
  const t = 1_000_000;
  // two sensors under parent 0xF000; 0xF004 and 0xF005 are both busy at the first report
  m.frame(0xf004, t - 1000);
  m.frame(0xf005, t - 800);
  m.frame(0x9013, t - 500);
  m.report("sensor-a", 0xf000, t);
  m.report("sensor-a", 0xf000, t + 100);
  assert.equal(m.matches().size, 0);
  // later reports: only 0xF004 sent
  for (const k of [1, 2, 3]) {
    m.frame(0xf004, t + k * 60_000 - 700);
    m.report("sensor-a", 0xf000, t + k * 60_000);
  }
  // a frame long before the report does not count
  m.frame(0xf005, t + 300_000 - 10_000);
  m.report("sensor-b", 0xf000, t + 300_000);
  assert.deepEqual([...m.matches()], [["sensor-a", 0xf004]]);
  // a second device claiming the same child id loses against the stronger evidence
  for (const k of [1, 2]) {
    m.frame(0xf004, t + 400_000 + k * 60_000 - 300);
    m.report("sensor-b", 0xf000, t + 400_000 + k * 60_000);
  }
  assert.deepEqual([...m.matches()], [["sensor-a", 0xf004]]);
});

test("sniffer: data frames from children feed the matching, polls and other networks do not", () => {
  const sn = new Sniffer("/dev/null", () => {});
  sn.follow(25, "0x1234");
  const t = 5_000_000;
  sn.capture(cap(frame({ type: 3, seq: 1, src: 0xf004, dst: 0xf000, ack: true, secure: true, command: 0x04 }), 1), t - 900);
  sn.capture(cap(frame({ seq: 2, src: 0xf005, dst: 0xf000, ack: true, pan: 0x9999 }), 2), t - 800);
  for (const k of [0, 1, 2]) {
    sn.capture(cap(frame({ seq: 3 + k, src: 0xf006, dst: 0xf000, ack: true }), 3 + k), t + k * 60_000 - 500);
    sn.children.report("sensor", 0xf000, t + k * 60_000);
  }
  assert.deepEqual([...sn.children.matches()], [["sensor", 0xf006]]);
});
