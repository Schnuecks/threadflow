// Small helpers for the HTTP side of the server, without any state.

import { isIP } from "node:net";

/** The requested path and query; undefined for a request line that is no valid path (`//`, `/\`) */
export function requestUrl(raw: string | undefined): URL | undefined {
  try {
    const url = new URL(raw ?? "/", "http://localhost");
    // "//host/path" would silently become another host with a different path
    return url.host === "localhost" ? url : undefined;
  } catch {
    return undefined;
  }
}

/** Names that only exist in a home network: nobody can register them on the internet */
const LOCAL_NAME = /(^|\.)(localhost|local|lan|home|internal|intranet|private|localdomain|home\.arpa|fritz\.box)$/;

/**
 * Whether a request came in under an address that is really this server's. A foreign page can point
 * its own domain at a device in the home network (DNS rebinding); for the browser it then is the same
 * origin. What it cannot do is use an IP address or a local name. Public names, as used behind a
 * reverse proxy, have to be listed.
 */
export function trustedHost(host: string | undefined, allowed: string[] = []): boolean {
  if (!host || allowed.includes("*")) return true;
  const name = host.toLowerCase().replace(/:\d+$/, "").replace(/^\[|\]$/g, "").replace(/\.$/, "");
  return isIP(name) !== 0 || !name.includes(".") || LOCAL_NAME.test(name) || allowed.includes(name);
}

/** Host names from ALLOWED_HOSTS (separated by commas or spaces) and from ThreadFlow's own address */
export function allowedHosts(list: string | undefined, publicUrl: string | undefined): string[] {
  const names = (list ?? "").toLowerCase().split(/[\s,]+/).filter(Boolean);
  try {
    if (publicUrl) names.push(new URL(publicUrl).hostname);
  } catch {
    // no valid address: nothing to add
  }
  return names;
}

/** The compressed copy of a file to send, of those the build has put next to it */
export function encodingFor(accept: string | string[] | undefined): ("br" | "gzip")[] {
  const offered = new Map(
    String(accept ?? "")
      .split(",")
      .map((x) => {
        const [name, q] = x.toLowerCase().split(";", 2);
        return [name.trim(), q === undefined ? 1 : Number(q.trim().slice("q=".length))];
      }),
  );
  return (["br", "gzip"] as const).filter((e) => (offered.get(e) ?? 0) > 0);
}
