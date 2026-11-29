// Firmware of the OpenThread border router's radio (RCP). The versions come from a small host
// script (tools/otbr-info.sh), since ThreadFlow cannot run ot-ctl in the border router's container.
// For the USB radios of Nabu Casa (ZBT-2, ZBT-1/SkyConnect) the installed firmware is compared with
// their published releases, stable and beta.

import fs from "node:fs";
import type { RadioStatus } from "../shared/graph.ts";
import { compareVersions } from "./doctor.ts";

export interface RadioInfo {
  at: number;
  /** e.g. "OPENTHREAD/cb18e0f; POSIX; Oct  1 2026 00:55:00" */
  otbr: string;
  /** e.g. "SL-OPENTHREAD/3.1.1.0_GitHub-fb274efe6; EFR32; Aug  6 2026 09:27:02" */
  rcp: string;
  /** USB name, e.g. "usb-Nabu_Casa_ZBT-2_0123456789AB-if00" */
  radio: string;
}


const RELEASES = "https://api.github.com/repos/NabuCasa/silabs-firmware-builder/releases?per_page=30";
const RELEASES_TTL = 12 * 3600_000;

/** Which Nabu Casa radio, by the asset prefix its firmware is published under */
export function radioModel(radio: string): { asset: string; name: string } | undefined {
  if (/zbt-?2/i.test(radio)) return { asset: "zbt2", name: "ZBT-2" };
  if (/skyconnect|zbt-?1/i.test(radio)) return { asset: "skyconnect", name: "ZBT-1" };
  return undefined;
}

/** "SL-OPENTHREAD/3.1.1.0_GitHub-…" → "3.1.1.0" */
export function rcpVersion(rcp: string): string | undefined {
  return /OPENTHREAD\/(\d+(?:\.\d+)+)/i.exec(rcp)?.[1];
}

interface GithubRelease {
  html_url: string;
  prerelease: boolean;
  draft?: boolean;
  assets: { name: string }[];
}

/** Newest stable and newest beta OpenThread RCP firmware for a radio */
export function rcpReleases(releases: GithubRelease[], asset: string) {
  const re = new RegExp(`^${asset}_openthread_rcp_(\\d+(?:\\.\\d+)+)_`, "i");
  let stable: { version: string; url: string } | undefined;
  let beta: { version: string; url: string } | undefined;
  for (const r of releases) {
    if (r.draft) continue;
    const version = r.assets.map((a) => re.exec(a.name)?.[1]).find(Boolean);
    if (!version) continue;
    const slot = r.prerelease ? "beta" : "stable";
    const cur = slot === "beta" ? beta : stable;
    if (!cur || compareVersions(version, cur.version) > 0) {
      if (slot === "beta") beta = { version, url: r.html_url };
      else stable = { version, url: r.html_url };
    }
  }
  // a beta that is not newer than the stable release is old news
  if (beta && stable && compareVersions(beta.version, stable.version) <= 0) beta = undefined;
  return { stable, beta };
}

export function radioChannel(installed: string, stable?: string, beta?: string): RadioStatus["channel"] {
  if (stable && compareVersions(installed, stable) === 0) return "stable";
  if (beta && compareVersions(installed, beta) === 0) return "beta";
  if (stable && compareVersions(installed, stable) < 0) return "older";
  return "other";
}

export class RadioFirmware {
  private file: string;
  private log: (...a: unknown[]) => void;
  private online: boolean;
  private releases: GithubRelease[] | undefined;
  private fetchedAt = 0;
  private busy = false;
  /** Called when releases were (re)loaded */
  onChange: () => void = () => {};

  constructor(file: string, log: (...a: unknown[]) => void, online = true) {
    this.file = file;
    this.log = log;
    this.online = online;
  }

  /** What is known about the border router's software and radio; undefined without the info file */
  status(): RadioStatus | undefined {
    let info: RadioInfo;
    try {
      info = JSON.parse(fs.readFileSync(this.file, "utf8"));
    } catch {
      return undefined;
    }
    const out: RadioStatus = { otbr: info.otbr, rcp: info.rcp || undefined, at: info.at };
    const model = radioModel(info.radio ?? "");
    const installed = rcpVersion(info.rcp ?? "");
    if (!model) return out;
    out.stick = model.name;
    if (this.online) this.refresh();
    if (!this.releases || !installed) return out;
    const { stable, beta } = rcpReleases(this.releases, model.asset);
    return { ...out, stable, beta, channel: radioChannel(installed, stable?.version, beta?.version) };
  }

  private refresh() {
    if (this.busy || Date.now() - this.fetchedAt < RELEASES_TTL) return;
    this.busy = true;
    fetch(RELEASES, { headers: { Accept: "application/vnd.github+json", "User-Agent": "ThreadFlow" }, signal: AbortSignal.timeout(15_000) })
      .then(async (res) => {
        if (!res.ok) throw new Error(`GitHub: HTTP ${res.status}`);
        this.releases = (await res.json()) as GithubRelease[];
        this.fetchedAt = Date.now();
        this.onChange();
      })
      .catch((e) => {
        // try again in an hour, not on every rebuild
        this.fetchedAt = Date.now() - RELEASES_TTL + 3600_000;
        this.log(`Radio firmware releases: ${(e as Error).message}`);
      })
      .finally(() => (this.busy = false));
  }
}
