import { test } from "node:test";
import assert from "node:assert/strict";
import { pickUpdate, updatesFor, type FirmwareRelease } from "../src/server/firmware.ts";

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
