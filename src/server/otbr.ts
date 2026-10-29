// OpenThread Border Router REST API (ot-br-posix, usually port 8081). Read-only for now: the state of
// the border router itself, which tells us whether we found the right one.

export interface OtbrNode {
  state?: string;
  networkName?: string;
  extAddress?: string;
  extPanId?: string;
  rloc16?: string;
  routerCount?: number;
}

export async function otbrNode(baseUrl: string, timeout = 5_000): Promise<OtbrNode> {
  const res = await fetch(new URL("/node", baseUrl), {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(timeout),
  });
  if (!res.ok) throw new Error(`${baseUrl}: HTTP ${res.status}`);
  return (await res.json()) as OtbrNode;
}

/** Active operational dataset as hex TLVs, what the Matter server needs to commission Thread devices */
export async function otbrActiveDataset(baseUrl: string, timeout = 5_000): Promise<string> {
  const res = await fetch(new URL("/node/dataset/active", baseUrl), {
    headers: { Accept: "text/plain" },
    signal: AbortSignal.timeout(timeout),
  });
  if (!res.ok) throw new Error(`${baseUrl}: HTTP ${res.status}`);
  const hex = (await res.text()).trim();
  if (!/^[0-9a-f]+$/i.test(hex) || hex.length % 2) throw new Error("the border router returned no valid dataset");
  return hex;
}

/** A channel or dataset change the network has announced but not done yet */
export interface PendingChange {
  channel?: number;
  /** When the change takes effect (ms since epoch) */
  at: number;
}

export async function otbrPending(baseUrl: string, timeout = 5_000): Promise<PendingChange | undefined> {
  const res = await fetch(new URL("/node/dataset/pending", baseUrl), { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(timeout) });
  if (res.status === 204 || res.status === 404) return undefined;
  if (!res.ok) throw new Error(`${baseUrl}: HTTP ${res.status}`);
  const text = await res.text();
  if (!text.trim()) return undefined;
  const p = JSON.parse(text);
  // only what is needed: never pass keys on
  return { channel: p.activeDataset?.channel, at: Date.now() + Number(p.delay ?? 0) };
}
