// Running as a Home Assistant add-on: the Supervisor hands over the add-on options as
// /data/options.json and a token for its API in SUPERVISOR_TOKEN. The options fill in the
// environment variables that are not set yet, so the rest of the server reads them as usual.

import fs from "node:fs";

type Env = Record<string, string | undefined>;

/** Add-on option → environment variable. Only these are taken over. */
export const ADDON_OPTIONS: Record<string, string> = {
  matter_server_url: "MATTER_SERVER_URL",
  otbr_url: "OTBR_URL",
  read_only: "READ_ONLY",
  language: "THREADFLOW_LANG",
  diag_refresh_seconds: "DIAG_REFRESH_SECONDS",
  auto_revive: "AUTO_REVIVE",
  firmware_check: "FIRMWARE_CHECK",
  firmware_beta: "FIRMWARE_BETA",
  notify_level: "NOTIFY_LEVEL",
  ntfy_url: "NTFY_URL",
  ntfy_token: "NTFY_TOKEN",
  pushover_token: "PUSHOVER_TOKEN",
  pushover_user: "PUSHOVER_USER",
  webhook_url: "WEBHOOK_URL",
  mqtt_url: "MQTT_URL",
  mqtt_user: "MQTT_USER",
  mqtt_password: "MQTT_PASSWORD",
};

export const isAddon = (env: Env) => !!env.SUPERVISOR_TOKEN;

/** Copies the add-on options into env. Variables that are already set win; empty options are skipped. */
export function applyAddonOptions(env: Env, log: (...a: unknown[]) => void, file = "/data/options.json") {
  if (!isAddon(env)) return;
  let options: Record<string, unknown>;
  try {
    options = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    log(`Add-on options: ${(e as Error).message}`);
    return;
  }
  for (const [key, name] of Object.entries(ADDON_OPTIONS)) {
    const value = options[key];
    if (env[name] !== undefined || value === undefined || value === null || value === "") continue;
    env[name] = String(value);
  }
}
