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
