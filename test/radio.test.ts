import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { radioChannel, RadioFirmware, radioModel, rcpReleases, rcpVersion } from "../src/server/radio.ts";

const releases = [
  { html_url: "https://github.com/x/beta2", prerelease: true, assets: [{ name: "zbt2_openthread_rcp_3.1.1.0_GitHub-fb274efe6_gsdk_2026.6.1.gbl" }, { name: "zbt2_zigbee_ncp_8.0.gbl" }] },
  { html_url: "https://github.com/x/beta1", prerelease: true, assets: [{ name: "zbt2_openthread_rcp_3.1.1.0_GitHub-fb274efe6_gsdk_2026.6.1.gbl" }] },
  {
    html_url: "https://github.com/x/stable",
    prerelease: false,
    assets: [{ name: "zbt2_openthread_rcp_2.7.2.0_GitHub-fb0446f53_gsdk_2025.6.2.gbl" }, { name: "skyconnect_openthread_rcp_2.7.2.0_GitHub-fb0446f53.gbl" }],
  },
  { html_url: "https://github.com/x/old", prerelease: false, assets: [{ name: "zbt2_openthread_rcp_2.4.4.0_GitHub-x.gbl" }] },
];

test("radio, version and releases", () => {
  assert.deepEqual(radioModel("usb-Nabu_Casa_ZBT-2_0123456789AB-if00"), { asset: "zbt2", name: "ZBT-2" });
  assert.equal(radioModel("usb-Nabu_Casa_SkyConnect_v1.0_123-if00-port0")?.asset, "skyconnect");
  assert.equal(radioModel("usb-ITead_Sonoff_Zigbee_3.0"), undefined);
  assert.equal(rcpVersion("SL-OPENTHREAD/3.1.1.0_GitHub-fb274efe6; EFR32; Aug  6 2026 09:27:02"), "3.1.1.0");
  const z = rcpReleases(releases, "zbt2");
  assert.deepEqual(z.stable, { version: "2.7.2.0", url: "https://github.com/x/stable" });
  assert.deepEqual(z.beta, { version: "3.1.1.0", url: "https://github.com/x/beta2" });
  // no beta for the ZBT-1 in this list
  assert.equal(rcpReleases(releases, "skyconnect").beta, undefined);
});

test("where the installed radio firmware stands", () => {
  assert.equal(radioChannel("3.1.1.0", "2.7.2.0", "3.1.1.0"), "beta");
  assert.equal(radioChannel("2.7.2.0", "2.7.2.0", "3.1.1.0"), "stable");
  assert.equal(radioChannel("2.4.4.0", "2.7.2.0"), "older");
  assert.equal(radioChannel("9.9", "2.7.2.0"), "other");
});

test("RadioFirmware reads local versions even when online release checks are disabled", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tf-radio-"));
  const file = path.join(dir, "otbr-info.json");
  fs.writeFileSync(
    file,
    JSON.stringify({
      at: 1_700_000_000_000,
      otbr: "OPENTHREAD/1234567; POSIX",
      rcp: "SL-OPENTHREAD/2.7.2.0_GitHub-abcdef; EFR32",
      radio: "usb-Nabu_Casa_ZBT-2_0123456789AB-if00",
    }),
  );
  try {
    const rf = new RadioFirmware(file, () => {}, false);
    assert.deepEqual(rf.status(), {
      otbr: "OPENTHREAD/1234567; POSIX",
      rcp: "SL-OPENTHREAD/2.7.2.0_GitHub-abcdef; EFR32",
      at: 1_700_000_000_000,
      stick: "ZBT-2",
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
