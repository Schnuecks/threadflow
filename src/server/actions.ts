// Management actions on single Matter devices. Each one is checked first, then sent to the Matter
// server, and recorded with its outcome. Nothing here restarts the Matter server or removes a node.

import type { ActionRecord, CommissioningWindow, FabricInfo } from "../shared/graph.ts";
import type { Collector } from "./collector.ts";
import { identifyEndpoint, isThreadNode, matterName, type MatterNode } from "./topology.ts";

export type ActionName = "identify" | "rename" | "interview" | "ping" | "remove_fabric" | "open_window";

export interface ActionRequest {
  action: ActionName;
  nodeId: number;
  /** rename: the new NodeLabel */
  label?: string;
  /** identify: how long the device signals; open_window: how long the window stays open (seconds) */
  seconds?: number;
  /** remove_fabric: fabric index on the device */
  fabricIndex?: number;
  /** remove_fabric: the device name, typed by the user */
  confirm?: string;
}

// Operational Credentials cluster (0/62)
const ATTR_FABRICS = "0/62/1";
const ATTR_CURRENT_FABRIC = "0/62/5";

/** Vendor ids of common controllers (Matter vendor id list of the CSA) */
export const CONTROLLER_VENDORS: Record<number, string> = {
  0x1349: "Apple Home",
  0x1384: "Apple (iOS)",
  0x1217: "Amazon Alexa",
  0x6006: "Google Home",
  0x110a: "Samsung SmartThings",
  0x134b: "Home Assistant (Nabu Casa)",
  0x115f: "Aqara",
  0x117c: "IKEA",
  0x100b: "Philips Hue",
  0xfff1: "Test vendor (Matter server)",
  0xfff2: "Test vendor",
  0xfff3: "Test vendor",
  0xfff4: "Test vendor",
};

/** The fabric index the Matter server itself has on the device */
export function ownFabricIndex(node: MatterNode): number | undefined {
  const v = node.attributes[ATTR_CURRENT_FABRIC];
  return typeof v === "number" ? v : undefined;
}

/** Fabric list as read with fabric_filtered = false */
export function parseFabrics(raw: unknown, own: number | undefined): FabricInfo[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((f: Record<string, unknown>) => {
      const vendorId = Number(f["2"] ?? 0);
      const index = Number(f["254"]);
      return {
        index,
        vendorId,
        vendorName: CONTROLLER_VENDORS[vendorId],
        label: String(f["5"] ?? ""),
        fabricId: String(f["3"] ?? ""),
        nodeId: String(f["4"] ?? ""),
        own: own !== undefined && index === own,
      };
    })
    .filter((f) => Number.isInteger(f.index))
    .sort((a, b) => a.index - b.index);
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
    case "remove_fabric": {
      const own = ownFabricIndex(node);
      const index = Number(req.fabricIndex);
      if (!Number.isInteger(index) || index < 1 || index > 254) throw new ActionError("invalid fabric index");
      // Without knowing our own index we cannot rule out cutting off the Matter server
      if (own === undefined) throw new ActionError("the Matter server's own fabric on this device is unknown; re-interview it first");
      if (index === own) throw new ActionError("the Matter server's own fabric cannot be removed here");
      if (String(req.confirm ?? "").trim() !== matterName(node)) throw new ActionError("type the device name to confirm");
      if (!node.available) throw new ActionError("the device is not reachable");
      return {
        command: "device_command",
        args: { node_id, endpoint_id: 0, cluster_id: 62, command_name: "RemoveFabric", payload: { fabricIndex: index } },
        timeout: 30_000,
        detail: `fabric ${index}`,
      };
    }
    case "open_window": {
      if (!node.available) throw new ActionError("the device is not reachable");
      const seconds = Math.round(req.seconds ?? 300);
      if (!(seconds >= 180 && seconds <= 900)) throw new ActionError("the window must stay open between 180 and 900 seconds");
      return { command: "open_commissioning_window", args: { node_id, timeout: seconds }, timeout: 60_000, detail: `${Math.round(seconds / 60)} min` };
    }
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
  // NOCResponse: StatusCode 0 = ok (field 0 or statusCode, depending on the server)
  if (action === "remove_fabric" && result && typeof result === "object") {
    const r = result as Record<string, unknown>;
    const code = Number(r.statusCode ?? r["0"] ?? 0);
    if (code !== 0) throw new Error(`the device refused (status ${code})`);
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

  /** Fabrics of a device, read from the device itself (not only the Matter server's own one) */
  async fabrics(nodeId: number): Promise<FabricInfo[]> {
    const node = this.collector.node(nodeId);
    if (!node) throw new ActionError("unknown Matter node", 404);
    if (!node.available) throw new ActionError("the device is not reachable");
    const r = await this.collector.command<Record<string, unknown>>(
      "read_attribute",
      { node_id: nodeId, attribute_path: ATTR_FABRICS, fabric_filtered: false },
      30_000,
    );
    return parseFabrics(r?.[ATTR_FABRICS], ownFabricIndex(node));
  }

  /** Start an action; resolves with the finished record and, for some actions, data for the caller only */
  async run(req: ActionRequest): Promise<{ record: ActionRecord; data?: CommissioningWindow }> {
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
    let data: CommissioningWindow | undefined;
    try {
      const result = await this.collector.command(step.command, step.args, step.timeout);
      checkResult(req.action, result);
      record.ok = true;
      // The setup codes go only to whoever opened the window, never into the shared log
      if (req.action === "open_window") {
        const r = result as Record<string, unknown>;
        data = {
          manualCode: String(r.setup_manual_code ?? r.manualCode ?? ""),
          qrCode: String(r.setup_qr_code ?? r.qrCode ?? ""),
          until: Date.now() + Number(step.args.timeout) * 1000,
        };
        if (!data.manualCode && !data.qrCode) throw new Error("the Matter server returned no setup code");
      }
      if (req.action === "ping") record.detail = Object.entries((result as Record<string, boolean>) ?? {}).map(([ip, ok]) => `${ip} ${ok ? "✓" : "✗"}`).join(", ");
    } catch (e) {
      record.ok = false;
      record.error = (e as Error).message;
    }
    record.pending = false;
    this.print(`Action ${record.action} on node ${record.matterNodeId} (${record.nodeName}): ${record.ok ? "ok" : record.error}${record.detail ? ` [${record.detail}]` : ""}`);
    this.collector.emit("action", record);
    return { record, data };
  }
}
