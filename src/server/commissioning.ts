// Helping people add a device: what to check before starting, retrying a removal over a shaky
// connection, and what to remember about an attempt. Setup codes are never stored.

import type { CommissionAttempt, CommissionCheck, Graph, HealthReport } from "../shared/graph.ts";

/** Findings that mean the mesh is in the middle of something */
const UNSETTLED = ["leader_unhealthy", "partition_split", "pending_change"];

export function commissionChecks(i: {
  bluetooth: boolean;
  threadCredentials: boolean;
  /** The border router's API is reachable, so missing credentials can be fetched from it */
  otbrApi: boolean;
  graph: Graph;
  health: HealthReport | undefined;
}): CommissionCheck[] {
  const out: CommissionCheck[] = [];
  if (!i.bluetooth) out.push({ code: "no_bluetooth", level: "warn" });
  if (!i.threadCredentials && !i.otbrApi) out.push({ code: "no_credentials", level: "warn" });
  if (i.graph.networks.length && !i.graph.nodes.some((n) => n.kind === "border_router" && n.available)) out.push({ code: "no_border_router", level: "warn" });
  const unsettled = i.health?.findings.some((f) => UNSETTLED.includes(f.code));
  if (i.health?.incomplete || unsettled) out.push({ code: "mesh_unsettled", level: "warn" });
  if (i.bluetooth) out.push({ code: "bluetooth_range", level: "note" });
  return out;
}

/** The mesh as it was during an attempt: helps telling a bad moment from a bad device */
export function meshSnapshot(graph: Graph, health: HealthReport | undefined): CommissionAttempt["mesh"] {
  return {
    routers: graph.nodes.filter((n) => n.role === "router" || n.role === "leader").length,
    borderRouters: graph.nodes.filter((n) => n.kind === "border_router" && n.available).length,
    leader: graph.nodes.find((n) => n.role === "leader")?.name,
    unsettled: Boolean(health?.incomplete || health?.findings.some((f) => UNSETTLED.includes(f.code))),
  };
}

const TRANSIENT = /channel is closed|did not acknowledge|timed? ?out/i;

/**
 * Run a command that can fail on a shaky connection. The answer may get lost although the device did
 * it, so `done` is asked before trying again. Other errors are not retried.
 */
export async function withRetry<T>(run: () => Promise<T>, done: () => Promise<boolean>, attempts = 3, delayMs = 3_000): Promise<T | undefined> {
  for (let i = 1; ; i++) {
    try {
      return await run();
    } catch (e) {
      if (i >= attempts || !TRANSIENT.test((e as Error).message)) throw e;
      await new Promise((r) => setTimeout(r, delayMs));
      if (await done().catch(() => false)) return undefined;
    }
  }
}
