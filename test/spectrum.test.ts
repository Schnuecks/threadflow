import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseScanLine, quantile, quieterChannel, Spectrum } from "../src/server/spectrum.ts";
import { History } from "../src/server/history.ts";
import { decodeDataset } from "../src/server/network.ts";

test("scan lines: only Thread channels and plausible values", () => {
  assert.deepEqual(parseScanLine('{"at":1,"source":"otbr","scan":{"11":-50,"26":-43,"30":-40,"12":0}}'), { at: 1, source: "otbr", scan: { 11: -50, 26: -43 } });
  assert.equal(parseScanLine("nonsense"), undefined);
  assert.equal(parseScanLine('{"at":1,"scan":{}}'), undefined);
});

test("quantile interpolates", () => {
  assert.equal(quantile([-90, -80, -70, -60], 0.5), -75);
  assert.equal(quantile([-90], 0.9), -90);
});

test("spectrum: reads new lines only, sums up per channel and keeps the file position", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tf-spectrum-"));
  const file = path.join(dir, "spectrum.jsonl");
  const line = (at: number, ch25: number) => JSON.stringify({ at, source: "otbr", scan: { 20: -80, 25: ch25, 26: -43 } }) + "\n";
  fs.writeFileSync(file, line(1_000, -90) + line(2_000, -50));
  const h = new History(undefined);
  const s = new Spectrum(h.db, file);
  assert.equal(s.ingest(), 2);
  assert.equal(s.ingest(), 0);
  // a half-written line waits for the next read
  fs.appendFileSync(file, line(3_000, -70) + '{"at":4000,"sc');
  assert.equal(s.ingest(), 1);
  fs.appendFileSync(file, 'an":{"25":-60}}\n');
  assert.equal(s.ingest(), 1);

  const sum = s.summary(0, [11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25], 25);
  assert.equal(sum.scans, 4);
  const c25 = sum.channels.find((c) => c.channel === 25)!;
  assert.deepEqual([c25.median, c25.max, c25.samples], [-65, -50, 4]);
  assert.equal(sum.channels.find((c) => c.channel === 11)!.samples, 0);
  h.close();
  fs.rmSync(dir, { recursive: true });
});

test("quieter channel: needs enough scans, a real gain and an allowed channel", () => {
  const info = (scans: number, allowed?: number[]) => ({
    scans,
    since: 0,
    current: 25,
    allowed,
    channels: [
      { channel: 20, median: -82, p90: -78, max: -70, samples: scans },
      { channel: 25, median: -75, p90: -55, max: -45, samples: scans },
      { channel: 26, median: -95, p90: -92, max: -90, samples: scans },
    ],
  });
  assert.equal(quieterChannel(info(10)), undefined);
  // 26 would be quietest, but the mask does not allow it
  assert.deepEqual(quieterChannel(info(50, [11, 20, 25])), { current: 25, currentP90: -55, best: 20, bestP90: -78, gain: 23 });
  assert.equal(quieterChannel({ ...info(50, [20, 25]), channels: info(50).channels.map((c) => ({ ...c, p90: -60 })) }), undefined);
});

test("dataset channel mask is decoded", () => {
  // page 0, 4 bytes of mask; bit 0 is the MSB of the first byte, so 0x001fffe0 = channels 11–26
  const d = decodeDataset("35060004001fffe0");
  assert.deepEqual(d.channelMask, [11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26]);
  assert.deepEqual(decodeDataset("35060004001fffc0").channelMask, [11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25]);
});
