// Device names and areas from Home Assistant. Many people name their devices only there; the
// Matter device itself keeps its factory name. Read through HA's WebSocket API with a long-lived
// token and matched by Matter node id, which HA keeps in the device identifiers.

import fs from "node:fs";

type Env = Record<string, string | undefined>;
export interface HaName {
  name: string;
  area?: string;
}
interface HaDevice {
  id?: string;
  identifiers: [string, string][];
  name: string | null;
  name_by_user: string | null;
  area_id: string | null;
}

interface HaEntity {
  entity_id: string;
  device_id: string | null;
}

const REFRESH = 10 * 60_000;

/**
 * HA's identifier of a Matter node: deviceid_<compressed fabric id>-<node id>-MatterNodeDevice
 * (both 16 hex digits). Bridged devices end differently and are skipped.
 */
export function parseIdentifier(id: string): { fabric: string; node: number } | undefined {
  const m = /^deviceid_([0-9A-F]{16})-([0-9A-F]{16})-MatterNodeDevice$/i.exec(id);
  return m ? { fabric: m[1].toUpperCase(), node: Number.parseInt(m[2], 16) } : undefined;
}

/** Node id → name and area; devices of other fabrics are left out when the fabric is known */
export function namesFrom(devices: HaDevice[], areas: Map<string, string>, fabric?: string): Map<number, HaName> {
  const out = new Map<number, HaName>();
  for (const d of devices)
    for (const [domain, id] of d.identifiers) {
      const p = domain === "matter" ? parseIdentifier(id) : undefined;
      const name = (d.name_by_user || d.name || "").trim();
      if (!p || !name || (fabric && p.fabric !== fabric)) continue;
      out.set(p.node, { name, area: d.area_id ? (areas.get(d.area_id) ?? undefined) : undefined });
    }
  return out;
}

/** Entity id → Matter node of its device; swaps show up as entities that moved to another node */
export function entitiesFrom(devices: HaDevice[], entities: HaEntity[], fabric?: string): Map<string, number> {
  const nodeOf = new Map<string, number>();
  for (const d of devices)
    for (const [domain, id] of d.identifiers) {
      const p = domain === "matter" ? parseIdentifier(id) : undefined;
      if (p && d.id && (!fabric || p.fabric === fabric)) nodeOf.set(d.id, p.node);
    }
  const out = new Map<string, number>();
  for (const e of entities) {
    const node = e.device_id ? nodeOf.get(e.device_id) : undefined;
    if (node != null) out.set(e.entity_id, node);
  }
  return out;
}

export class HaNames {
  private url: string;
  private token: string;
  private log: (...a: unknown[]) => void;
  private devices: HaDevice[] = [];
  private areas = new Map<string, string>();
  private entities: HaEntity[] | undefined;
  private signature = "";
  /** Called when names or areas changed */
  onChange: () => void = () => {};

  /** `url` is the WebSocket address itself, see wsUrl() */
  constructor(url: string, token: string, log: (...a: unknown[]) => void) {
    this.url = url;
    this.token = token;
    this.log = log;
  }

  /** WebSocket API of a Home Assistant base URL such as http://192.168.1.10:8123 */
  static wsUrl(url: string) {
    const u = new URL(url);
    u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
    u.pathname = u.pathname.replace(/\/$/, "") + "/api/websocket";
    return u.toString();
  }

  static fromEnv(env: Env, log: (...a: unknown[]) => void) {
    // As an add-on without HA_URL: through the Supervisor's proxy, which has its own path
    if (!env.HA_URL && env.SUPERVISOR_TOKEN) return new HaNames("ws://supervisor/core/websocket", env.SUPERVISOR_TOKEN, log);
    let token = env.HA_TOKEN;
    if (env.HA_TOKEN_FILE)
      try {
        token = fs.readFileSync(env.HA_TOKEN_FILE, "utf8").trim();
      } catch (e) {
        log(`Home Assistant names: ${(e as Error).message}`);
      }
    return env.HA_URL && token ? new HaNames(HaNames.wsUrl(env.HA_URL), token, log) : undefined;
  }

  start() {
    const run = () => this.refresh().catch((e) => this.log(`Home Assistant names: ${(e as Error).message}`));
    run();
    setInterval(run, REFRESH).unref();
  }

  /** Name and area of a Matter node; `fabric` is the Matter server's compressed fabric id */
  get(node: number, fabric?: number | bigint): HaName | undefined {
    const hex = fabric != null ? BigInt(fabric).toString(16).toUpperCase().padStart(16, "0") : undefined;
    return namesFrom(this.devices, this.areas, hex).get(node);
  }

  /** Entity id → Matter node; undefined until Home Assistant answered */
  entityNodes(fabric?: number | bigint): Map<string, number> | undefined {
    if (!this.entities) return undefined;
    const hex = fabric != null ? BigInt(fabric).toString(16).toUpperCase().padStart(16, "0") : undefined;
    return entitiesFrom(this.devices, this.entities, hex);
  }

  private async refresh() {
    const [devices, areas, entities] = await this.query(["config/device_registry/list", "config/area_registry/list", "config/entity_registry/list"]);
    this.devices = devices as HaDevice[];
    this.areas = new Map((areas as { area_id: string; name: string }[]).map((a) => [a.area_id, a.name]));
    this.entities = (entities as HaEntity[]).map((e) => ({ entity_id: e.entity_id, device_id: e.device_id }));
    const signature = JSON.stringify([
      this.devices.map((d) => [d.identifiers, d.name, d.name_by_user, d.area_id]),
      [...this.areas],
      this.entities.map((e) => [e.entity_id, e.device_id]),
    ]);
    if (signature === this.signature) return;
    if (!this.signature) this.log(`Home Assistant names: ${namesFrom(this.devices, this.areas).size} Matter devices`);
    this.signature = signature;
    this.onChange();
  }

  /** Authenticate, send the commands, collect their results */
  private query(types: string[]): Promise<unknown[]> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url);
      const results: unknown[] = [];
      let settled = false;
      const timer = setTimeout(() => fail(new Error("no answer within 20 s")), 20_000);
      const fail = (e: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        ws.close();
        reject(e);
      };
      ws.onerror = () => fail(new Error(`cannot connect to ${this.url}`));
      ws.onclose = () => fail(new Error("connection closed"));
      ws.onmessage = (ev) => {
        let m: any;
        try {
          m = JSON.parse(String(ev.data));
        } catch {
          return fail(new Error("invalid JSON from Home Assistant"));
        }
        if (m.type === "auth_required") ws.send(JSON.stringify({ type: "auth", access_token: this.token }));
        else if (m.type === "auth_invalid") fail(new Error("the token was refused"));
        else if (m.type === "auth_ok") types.forEach((type, i) => ws.send(JSON.stringify({ id: i + 1, type })));
        else if (m.type === "result") {
          if (!m.success) return fail(new Error(`${types[m.id - 1]}: ${m.error?.message ?? "failed"}`));
          results[m.id - 1] = m.result;
          if (results.filter((r) => r !== undefined).length === types.length) {
            settled = true;
            clearTimeout(timer);
            ws.close();
            resolve(results);
          }
        }
      };
    });
  }
}
