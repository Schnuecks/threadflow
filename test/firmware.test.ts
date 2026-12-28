import { test } from "node:test";
import assert from "node:assert/strict";
import { Firmware, pickUpdate, updatesFor, type FirmwareRelease } from "../src/server/firmware.ts";

const r = (version: number, versionString: string, min: number, max: number, beta = false, ota = true): FirmwareRelease => ({ version, versionString, min, max, ota, beta });

// MYGGSPRAY as listed in the DCL: 1.1.4 official, 1.1.6 on the test net for 1.0.6 … 1.1.5
const myggspray = [r(16777223, "1.0.7", 0, 16777222), r(16842756, "1.1.4", 0, 16842755), r(16842758, "1.1.6", 16777222, 16842757, true)];

test("the newest applicable release wins", () => {
  assert.equal(pickUpdate(16777223, myggspray.filter((x) => !x.beta))?.versionString, "1.1.4");
  // already on the newest official one
  assert.equal(pickUpdate(16842756, myggspray.filter((x) => !x.beta)), undefined);
  // a release whose range does not include the current version is skipped
  assert.equal(pickUpdate(5, [r(10, "2.0", 8, 9)]), undefined);
  // no OTA image, nothing to install
  assert.equal(pickUpdate(1, [r(10, "2.0", 0, 9, false, false)]), undefined);
});

test("a beta is shown only when it is newer than the official update", () => {
  assert.deepEqual(updatesFor(16842756, myggspray), { update: undefined, beta: { version: "1.1.6", beta: true } });
  assert.deepEqual(updatesFor(16777223, myggspray).update?.version, "1.1.4");
  // official update newer than the beta: no beta shown
  assert.equal(updatesFor(1, [r(30, "3.0", 0, 29), r(20, "2.0-beta", 0, 19, true)]).beta, undefined);
});

/** Run `fn` with a stand-in for the ledger; `answer` returns a body, a status code, or throws */
async function withLedger(answer: (url: URL) => unknown, fn: (asked: string[], refresh: () => Promise<void>, fw: Firmware, log: string[]) => Promise<void>) {
  const real = globalThis.fetch;
  const asked: string[] = [];
  const log: string[] = [];
  globalThis.fetch = (async (input: string) => {
    const url = new URL(input);
    asked.push(url.host.includes("test-net") ? `test ${url.pathname}` : url.pathname);
    const a = answer(url);
    return typeof a === "number" ? new Response("", { status: a }) : Response.json(a);
  }) as typeof fetch;
  const fw = new Firmware(true, (...a) => log.push(a.join(" ")));
  const products = [1, 2, 3].map((pid) => ({ vid: 4476, pid, current: 1 }));
  try {
    await fn(asked, async () => {
      fw.refresh(products);
      await new Promise((r) => setTimeout(r, 20));
    }, fw, log);
  } finally {
    globalThis.fetch = real;
  }
}

const versions = { modelVersions: { softwareVersions: [1] } };

test("a product the ledger has trouble with does not hold up the others", async () => {
  await withLedger(
    (url) => (url.pathname.endsWith("/4476/1") ? 500 : versions),
    async (asked, refresh, fw, log) => {
      await refresh();
      assert.equal(fw.listed(4476, 1).main, undefined);
      assert.equal(fw.listed(4476, 2).main, true);
      assert.equal(fw.listed(4476, 3).test, true);
      assert.equal(log.length, 1);
      // not asked again right away, neither the failed one nor the known ones
      const n = asked.length;
      await refresh();
      assert.equal(asked.length, n);
      assert.equal(log.length, 1);
    },
  );
});

test("a net that does not answer is asked once, and the other one still counts", async () => {
  await withLedger(
    (url) => {
      if (!url.host.includes("test-net")) throw new TypeError("fetch failed");
      return versions;
    },
    async (asked, refresh, fw) => {
      await refresh();
      assert.equal(asked.filter((x) => !x.startsWith("test ")).length, 1);
      assert.equal(fw.listed(4476, 3).test, true);
      assert.equal(fw.listed(4476, 3).main, undefined);
    },
  );
});
