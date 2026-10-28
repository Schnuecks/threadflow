// Management actions on single Matter devices. Each one is checked first, then sent to the Matter
// server, and recorded with its outcome. Nothing here restarts the Matter server or removes a node.

import type { ActionRecord } from "../shared/graph.ts";
import type { Collector } from "./collector.ts";
import { identifyEndpoint, isThreadNode, matterName, type MatterNode } from "./topology.ts";

export type ActionName = "identify" | "rename" | "interview" | "ping";

export interface ActionRequest {
  action: ActionName;
  nodeId: number;
  /** rename: the new NodeLabel */
  label?: string;
  /** identify: how long the device signals, in seconds */
  seconds?: number;
}

/** Basic Information NodeLabel is a string of at most 32 bytes */
const LABEL_MAX_BYTES = 32;

export class ActionError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

/** Check a request against the node it targets; returns the arguments for the Matter server */
export function plan(req: ActionRequest, node: MatterNode | undefined): { command: string; args: Record<string, unknown>; timeout: number; detail?: string } {
  if (!node) throw new ActionError("unknown Matter node", 404);
  const node_id = node.node_id;
  switch (req.action) {
    case "identify": {
      const endpoint = identifyEndpoint(node);
      if (endpoint === undefined) throw new ActionError("this device has no Identify cluster");
      if (!node.available) throw new ActionError("the device is not reachable");
      const seconds = Math.round(req.seconds ?? 10);
      if (!(seconds >= 1 && seconds <= 120)) throw new ActionError("seconds must be between 1 and 120");
      return {
        command: "device_command",
        args: { node_id, endpoint_id: endpoint, cluster_id: 3, command_name: "Identify", payload: { identifyTime: seconds } },
        timeout: 30_000,
        detail: `${seconds} s`,
      };
    }
    case "rename": {
      const label = String(req.label ?? "").trim();
      if (!label) throw new ActionError("the name must not be empty");
      if (Buffer.byteLength(label, "utf8") > LABEL_MAX_BYTES) throw new ActionError(`the name must fit into ${LABEL_MAX_BYTES} bytes`);
      if (!node.available) throw new ActionError("the device is not reachable");
      return { command: "write_attribute", args: { node_id, attribute_path: "0/40/5", value: label }, timeout: 30_000, detail: label };
    }
    case "interview":
      if (!node.available) throw new ActionError("the device is not reachable");
      return { command: "interview_node", args: { node_id }, timeout: 300_000 };
    case "ping":
      if (!isThreadNode(node) && !node.available) throw new ActionError("the device is not reachable");
      return { command: "ping_node", args: { node_id, attempts: 3 }, timeout: 60_000 };
    default:
      throw new ActionError("unknown action");
  }
}

/** A write to the Matter server can succeed on the transport and still be refused by the device */
function checkResult(action: ActionName, result: unknown) {
  if (action === "rename" && Array.isArray(result)) {
    const bad = result.find((r: any) => r?.Status !== undefined && r.Status !== 0);
    if (bad) throw new Error(`the device refused the name (status ${bad.Status})`);
  }
  if (action === "ping" && result && typeof result === "object") {
    const answers = Object.values(result as Record<string, boolean>);
    if (answers.length && !answers.some(Boolean)) throw new Error("no answer from the device");
  }
}

export class Actions {
  readonly log: ActionRecord[] = [];
  private seq = 0;
  private collector: Collector;
  private print: (...args: unknown[]) => void;

  constructor(collector: Collector, print: (...args: unknown[]) => void) {
    this.collector = collector;
    this.print = print;
  }

  /** Start an action; resolves with the finished record */
  async run(req: ActionRequest): Promise<ActionRecord> {
    const node = this.collector.node(req.nodeId);
    const step = plan(req, node);
    const record: ActionRecord = {
      id: ++this.seq,
      at: Date.now(),
      action: req.action,
      matterNodeId: req.nodeId,
      nodeName: matterName(node!),
      detail: step.detail,
      pending: true,
    };
    this.log.unshift(record);
    this.log.length = Math.min(this.log.length, 200);
    this.collector.emit("action", record);
    try {
      const result = await this.collector.command(step.command, step.args, step.timeout);
      checkResult(req.action, result);
      record.ok = true;
      if (req.action === "ping") record.detail = Object.entries((result as Record<string, boolean>) ?? {}).map(([ip, ok]) => `${ip} ${ok ? "✓" : "✗"}`).join(", ");
    } catch (e) {
      record.ok = false;
      record.error = (e as Error).message;
    }
    record.pending = false;
    this.print(`Action ${record.action} on node ${record.matterNodeId} (${record.nodeName}): ${record.ok ? "ok" : record.error}${record.detail ? ` [${record.detail}]` : ""}`);
    this.collector.emit("action", record);
    return record;
  }
}
