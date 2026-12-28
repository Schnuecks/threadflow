// Firmware updates from the Matter Distributed Compliance Ledger (DCL), where vendors publish every
// certified software version with its OTA image. The test net holds betas that are not on the main
// net yet. Only vendor and product id are sent; results are cached, so a whole mesh costs a few
// requests twice a day.

type Env = Record<string, string | undefined>;

export interface FirmwareRelease {
  version: number;
  versionString: string;
  min: number;
  max: number;
  ota: boolean;
  notes?: string;
  beta: boolean;
}

export interface FirmwareUpdate {
  version: string;
  beta: boolean;
  notes?: string;
}

const NETS = {
  main: "https://on.dcl.csa-iot.org",
  test: "https://on.test-net.dcl.csa-iot.org",
};
const LIST_TTL = 12 * 3600_000;
/** After a failed look-up: try again after ten minutes, then ever less often */
const RETRY_MIN = 10 * 60_000;
const RETRY_MAX = 6 * 3600_000;

/**
 * The newest release that the device can install from its current version. Every release says which
 * versions it applies to (min/max applicable); one without an OTA image cannot be installed.
 */
export function pickUpdate(current: number, releases: FirmwareRelease[]): FirmwareRelease | undefined {
  return releases
    .filter((r) => r.version > current && r.ota && r.min <= current && current <= r.max)
    .sort((a, b) => b.version - a.version)[0];
}

/** The update to show: the newest official one, and a beta only when it is newer still */
export function updatesFor(current: number, releases: FirmwareRelease[]): { update?: FirmwareUpdate; beta?: FirmwareUpdate } {
  const show = (r?: FirmwareRelease) => (r ? { version: r.versionString, beta: r.beta, ...(r.notes ? { notes: r.notes } : {}) } : undefined);
  const official = pickUpdate(current, releases.filter((r) => !r.beta));
  const beta = pickUpdate(current, releases.filter((r) => r.beta));
  return { update: show(official), beta: beta && (!official || beta.version > official.version) ? show(beta) : undefined };
}

/** The ledger answered, but with an error */
class DclError extends Error {}

export class Firmware {
  private nets: (keyof typeof NETS)[];
  private log: (...a: unknown[]) => void;
  private lists = new Map<string, { at: number; versions: number[] }>();
  private details = new Map<string, FirmwareRelease | null>();
  /** Products on the main net without any firmware: registered as a model, or not known at all */
  private registered = new Map<string, boolean>();
  /** Look-ups that failed, per net and product: not again before `at` */
  private failed = new Map<string, { at: number; wait: number }>();
  private lastProblem = "";
  private busy = false;
  /** Called when new releases were learned */
  onChange: () => void = () => {};

  constructor(beta: boolean, log: (...a: unknown[]) => void) {
    this.nets = beta ? ["main", "test"] : ["main"];
    this.log = log;
  }

  static fromEnv(env: Env, log: (...a: unknown[]) => void) {
    return env.FIRMWARE_CHECK === "false" ? undefined : new Firmware(env.FIRMWARE_BETA !== "false", log);
  }

  /** Known releases for a product, from the cache */
  releases(vid: number, pid: number): FirmwareRelease[] {
    const out: FirmwareRelease[] = [];
    for (const net of this.nets)
      for (const v of this.lists.get(`${net}/${vid}/${pid}`)?.versions ?? []) {
        const d = this.details.get(`${net}/${vid}/${pid}/${v}`);
        if (d) out.push(d);
      }
    return out;
  }

  /** Whether the product is listed on each net: undefined while it has not been looked up yet */
  listed(vid: number, pid: number): { main?: boolean; test?: boolean; registered?: boolean } {
    const one = (net: keyof typeof NETS) => {
      const l = this.lists.get(`${net}/${vid}/${pid}`);
      return l ? l.versions.length > 0 : undefined;
    };
    return { main: one("main"), test: this.nets.includes("test") ? one("test") : undefined, registered: this.registered.get(`${vid}/${pid}`) };
  }

  /** Look up the given products in the background; versions at or below `current` are not fetched */
  refresh(products: { vid: number; pid: number; current: number }[]) {
    if (this.busy) return;
    this.busy = true;
    this.fetchAll(products)
      .then((changed) => changed && this.onChange())
      .catch((e) => this.log(`Firmware check: ${(e as Error).message}`))
      .finally(() => (this.busy = false));
  }

  private async fetchAll(products: { vid: number; pid: number; current: number }[]): Promise<boolean> {
    let changed = false;
    const unique = new Map(products.map((p) => [`${p.vid}/${p.pid}`, p]));
    for (const p of products) {
      const u = unique.get(`${p.vid}/${p.pid}`)!;
      if (p.current < u.current) u.current = p.current;
    }
    let problem = "";
    for (const net of this.nets)
      for (const { vid, pid, current } of unique.values()) {
        const key = `${net}/${vid}/${pid}`;
        const failed = this.failed.get(key);
        if (failed && Date.now() < failed.at) continue;
        try {
          if (await this.fetchProduct(net, vid, pid, current)) changed = true;
          this.failed.delete(key);
        } catch (e) {
          problem = (e as Error).message;
          const wait = failed ? Math.min(failed.wait * 2, RETRY_MAX) : RETRY_MIN;
          this.failed.set(key, { at: Date.now() + wait, wait });
          // an answer that is an error concerns this product; no answer at all concerns the whole net,
          // and waiting for it with every single product would take minutes
          if (!(e instanceof DclError)) {
            for (const p of unique.values()) this.failed.set(`${net}/${p.vid}/${p.pid}`, { at: Date.now() + wait, wait });
            break;
          }
        }
      }
    if (problem && problem !== this.lastProblem) this.log(`Firmware check: ${problem}; trying again later`);
    if (problem || !this.failed.size) this.lastProblem = problem;
    return changed;
  }

  /** One product on one net; true if something new was learned */
  private async fetchProduct(net: keyof typeof NETS, vid: number, pid: number, current: number): Promise<boolean> {
    let changed = false;
    const key = `${net}/${vid}/${pid}`;
    const cached = this.lists.get(key);
    if (!cached || Date.now() - cached.at > LIST_TTL) {
      const body = await this.get(net, `/dcl/model/versions/${vid}/${pid}`);
      const versions: number[] = body?.modelVersions?.softwareVersions ?? [];
      this.lists.set(key, { at: Date.now(), versions });
      changed = true;
    }
    if (net === "main" && !this.lists.get(key)!.versions.length && !this.registered.has(`${vid}/${pid}`)) {
      this.registered.set(`${vid}/${pid}`, Boolean((await this.get(net, `/dcl/model/models/${vid}/${pid}`))?.model));
      changed = true;
    }
    for (const v of this.lists.get(key)!.versions) {
      if (v <= current || this.details.has(`${key}/${v}`)) continue;
      const d = (await this.get(net, `/dcl/model/versions/${vid}/${pid}/${v}`))?.modelVersion;
      this.details.set(
        `${key}/${v}`,
        d && d.softwareVersionValid !== false
          ? {
              version: Number(d.softwareVersion),
              versionString: String(d.softwareVersionString ?? d.softwareVersion),
              min: Number(d.minApplicableSoftwareVersion ?? 0),
              max: Number(d.maxApplicableSoftwareVersion ?? 0xffffffff),
              ota: Boolean(d.otaUrl),
              notes: d.releaseNotesUrl || undefined,
              beta: net === "test",
            }
          : null,
      );
      changed = true;
    }
    return changed;
  }

  /** One DCL request; "not found" (unknown product) is a normal answer */
  private async get(net: keyof typeof NETS, path: string): Promise<any> {
    const res = await fetch(NETS[net] + path, { signal: AbortSignal.timeout(15_000) });
    if (res.status === 404) return undefined;
    const body = await res.json().catch(() => undefined);
    if (!res.ok && body?.code !== 5) throw new DclError(`${new URL(NETS[net]).host}: HTTP ${res.status}`);
    return body?.code === 5 ? undefined : body;
  }
}
