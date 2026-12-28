// Home Assistant (MQTT discovery) and notifications (Pushover, ntfy, webhook). Both are optional and
// configured through the environment; without settings nothing is sent anywhere.

import fs from "node:fs";
import type { Finding, Graph, HealthReport, Severity } from "../shared/graph.ts";
import { adviceIn, type Lang } from "../shared/advice.ts";
import { Mqtt } from "./mqtt.ts";

type Env = Record<string, string | undefined>;
const secret = (env: Env, name: string) => {
  const file = env[`${name}_FILE`];
  if (file) {
    try {
      return fs.readFileSync(file, "utf8").trim();
    } catch {
      return undefined;
    }
  }
  return env[name] || undefined;
};

const rank: Record<Severity, number> = { info: 0, warning: 1, critical: 2 };

// ---------- Home Assistant ----------

const NAMES: Record<Lang, Record<string, string>> = {
  de: { health: "Gesundheit", problem: "Problem", frame_errors: "Fehlerquote", routers: "Router", devices: "Geräte", offline: "Nicht erreichbar", warnings: "Warnungen", channel: "Kanal" },
  en: { health: "Health", problem: "Problem", frame_errors: "Frame errors", routers: "Routers", devices: "Devices", offline: "Unreachable", warnings: "Warnings", channel: "Channel" },
};

export class HomeAssistant {
  private mqtt: Mqtt;
  private prefix: string;
  private lang: Lang;
  private version: string;
  private url?: string;
  private last: { state: string; attributes: string } | undefined;

  constructor(env: Env, version: string, log: (...a: unknown[]) => void) {
    this.prefix = env.MQTT_DISCOVERY_PREFIX || "homeassistant";
    this.lang = env.THREADFLOW_LANG === "en" ? "en" : env.THREADFLOW_LANG === "de" ? "de" : "en";
    this.version = version;
    this.url = env.PUBLIC_URL || undefined;
    this.mqtt = new Mqtt({
      url: env.MQTT_URL!,
      username: env.MQTT_USER,
      password: secret(env, "MQTT_PASSWORD"),
      clientId: `threadflow-${Math.random().toString(16).slice(2, 8)}`,
      will: { topic: "threadflow/status", payload: "offline", retain: true },
      log,
    });
    this.mqtt.onConnect = () => {
      this.discovery();
      this.mqtt.publish("threadflow/status", "online");
      if (this.last) {
        this.mqtt.publish("threadflow/state", this.last.state);
        this.mqtt.publish("threadflow/attributes", this.last.attributes);
      }
    };
  }

  static fromEnv(env: Env, version: string, log: (...a: unknown[]) => void) {
    return env.MQTT_URL ? new HomeAssistant(env, version, log) : undefined;
  }

  start() {
    this.mqtt.start();
  }

  stop() {
    this.mqtt.publish("threadflow/status", "offline");
    this.mqtt.stop();
  }

  private discovery() {
    const n = NAMES[this.lang];
    const device = {
      identifiers: ["threadflow"],
      name: "ThreadFlow",
      manufacturer: "ThreadFlow",
      model: "Thread network monitor",
      sw_version: this.version,
      ...(this.url ? { configuration_url: this.url } : {}),
    };
    const base = { availability_topic: "threadflow/status", state_topic: "threadflow/state", device };
    const sensor = (key: string, extra: Record<string, unknown>) =>
      this.mqtt.publish(
        `${this.prefix}/sensor/threadflow/${key}/config`,
        JSON.stringify({ ...base, name: n[key], unique_id: `threadflow_${key}`, object_id: `threadflow_${key}`, value_template: `{{ value_json.${key} }}`, ...extra }),
      );
    sensor("health", { icon: "mdi:heart-pulse", state_class: "measurement", json_attributes_topic: "threadflow/attributes" });
    sensor("frame_errors", { icon: "mdi:wifi-strength-alert-outline", unit_of_measurement: "%", state_class: "measurement", suggested_display_precision: 1 });
    sensor("routers", { icon: "mdi:router-network", state_class: "measurement" });
    sensor("devices", { icon: "mdi:devices", state_class: "measurement" });
    sensor("offline", { icon: "mdi:lan-disconnect", state_class: "measurement" });
    sensor("warnings", { icon: "mdi:alert-outline", state_class: "measurement" });
    sensor("channel", { icon: "mdi:radio-tower", entity_category: "diagnostic" });
    this.mqtt.publish(
      `${this.prefix}/binary_sensor/threadflow/problem/config`,
      JSON.stringify({ ...base, name: n.problem, unique_id: "threadflow_problem", object_id: "threadflow_problem", device_class: "problem", value_template: "{{ value_json.problem }}" }),
    );
  }

  update(graph: Graph, health: HealthReport) {
    const fers = graph.links.map((l) => l.frameErrorRate).filter((x): x is number => x != null);
    const serious = health.findings.filter((f) => f.severity !== "info" && !f.known);
    const advice = adviceIn(this.lang);
    const state = JSON.stringify({
      health: health.score,
      frame_errors: fers.length ? Math.round((fers.reduce((a, b) => a + b, 0) / fers.length) * 1000) / 10 : null,
      routers: graph.nodes.filter((x) => x.role === "router" || x.role === "leader").length,
      devices: graph.nodes.length,
      offline: graph.nodes.filter((x) => !x.available).length,
      warnings: serious.length,
      channel: graph.networks[0]?.channel ?? null,
      problem: serious.length ? "ON" : "OFF",
    });
    const attributes = JSON.stringify({
      network: graph.networks[0]?.name,
      findings: health.findings.map((f) => `${f.severity}: ${advice(f.code).title(f.params ?? {})}`),
    });
    if (this.last?.state === state && this.last.attributes === attributes) return;
    this.last = { state, attributes };
    this.mqtt.publish("threadflow/state", state);
    this.mqtt.publish("threadflow/attributes", attributes);
  }
}

// ---------- Notifications ----------

interface Channel {
  name: string;
  send(title: string, message: string, severity: Severity | "resolved"): Promise<void>;
}

async function post(url: string, init: RequestInit) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`${new URL(url).host}: HTTP ${res.status}`);
}

/** HTTP headers only allow ASCII; encode non-ASCII titles as RFC 2047 UTF-8 for ntfy */
export function ntfyTitle(title: string): string {
  const clean = title.replace(/[\r\n]+/g, " ").trim();
  return /^[\x20-\x7e]*$/.test(clean) ? clean : `=?UTF-8?B?${Buffer.from(clean, "utf8").toString("base64")}?=`;
}

export function channelsFromEnv(env: Env): Channel[] {
  const out: Channel[] = [];
  const token = secret(env, "PUSHOVER_TOKEN");
  const user = secret(env, "PUSHOVER_USER");
  if (token && user)
    out.push({
      name: "Pushover",
      send: (title, message, severity) =>
        post("https://api.pushover.net/1/messages.json", {
          method: "POST",
          body: new URLSearchParams({ token, user, title, message, priority: severity === "critical" ? "1" : severity === "resolved" ? "-1" : "0" }),
        }),
    });
  if (env.NTFY_URL) {
    const ntfyToken = secret(env, "NTFY_TOKEN");
    out.push({
      name: "ntfy",
      send: (title, message, severity) =>
        post(env.NTFY_URL!, {
          method: "POST",
          body: message,
          headers: {
            Title: ntfyTitle(title),
            Priority: severity === "critical" ? "high" : severity === "resolved" ? "low" : "default",
            Tags: severity === "resolved" ? "white_check_mark" : "warning",
            ...(ntfyToken ? { Authorization: `Bearer ${ntfyToken}` } : {}),
          },
        }),
    });
  }
  if (env.WEBHOOK_URL)
    out.push({
      name: "Webhook",
      send: (title, message, severity) =>
        post(env.WEBHOOK_URL!, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ source: "threadflow", title, message, severity }) }),
    });
  return out;
}

/**
 * What makes two findings the same problem: the code and the device it is about, which comes first in
 * `nodes`. The others (cut-off routers, the current parent) change without it being a new problem.
 * Interference is one finding for the whole mesh.
 */
const key = (f: Finding) => `${f.code}|${f.code === "interference" ? "" : (f.nodes[0] ?? "")}`;

/**
 * Sends a message when a finding of at least the given severity has lasted `settle` ms, and again
 * when it has been gone for `clear` ms. What exists when ThreadFlow starts is taken as known.
 */
export class Notifier {
  private channels: Channel[];
  private minRank: number;
  private lang: Lang;
  private settle: number;
  private clear: number;
  private log: (...a: unknown[]) => void;
  /** sent: no further alert needed; alerted: the user was told, so a resolution is worth a message */
  private seen = new Map<string, { finding: Finding; first: number; last: number; sent: boolean; alerted: boolean }>();
  private baseline = true;

  constructor(channels: Channel[], o: { level?: string; lang?: string; settleMs?: number; clearMs?: number; log: (...a: unknown[]) => void }) {
    this.channels = channels;
    this.minRank = o.level === "critical" ? 2 : 1;
    this.lang = o.lang === "de" ? "de" : "en";
    this.settle = o.settleMs ?? 2 * 60_000;
    this.clear = o.clearMs ?? 5 * 60_000;
    this.log = o.log;
  }

  get active() {
    return this.channels.length > 0;
  }

  /** Returns the messages it decided to send (for tests) */
  update(health: HealthReport, now = Date.now()): { title: string; severity: Severity | "resolved" }[] {
    const advice = adviceIn(this.lang);
    const out: { title: string; message: string; severity: Severity | "resolved" }[] = [];
    const present = new Set<string>();
    for (const f of health.findings) {
      if (rank[f.severity] < this.minRank || f.known) continue;
      const k = key(f);
      present.add(k);
      const s = this.seen.get(k);
      if (!s) this.seen.set(k, { finding: f, first: now, last: now, sent: this.baseline, alerted: false });
      else {
        s.last = now;
        s.finding = f;
        if (!s.sent && now - s.first >= this.settle) {
          s.sent = true;
          s.alerted = true;
          const a = advice(f.code);
          out.push({ title: a.title(f.params ?? {}), message: a.why(f.params ?? {}), severity: f.severity });
        }
      }
    }
    for (const [k, s] of this.seen) {
      if (present.has(k) || now - s.last < this.clear) continue;
      this.seen.delete(k);
      if (s.alerted) {
        const a = advice(s.finding.code);
        out.push({ title: `${this.lang === "de" ? "Behoben" : "Resolved"}: ${a.title(s.finding.params ?? {})}`, message: "", severity: "resolved" });
      }
    }
    this.baseline = false;
    for (const m of out)
      for (const c of this.channels)
        c.send(`ThreadFlow: ${m.title}`, m.message || m.title, m.severity).catch((e) => this.log(`${c.name}: ${(e as Error).message}`));
    return out.map(({ title, severity }) => ({ title, severity }));
  }
}
