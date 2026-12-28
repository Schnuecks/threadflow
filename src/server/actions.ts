// Management actions on single Matter devices. Each one is checked first, then sent to the Matter
// server, and recorded with its outcome. Nothing here restarts the Matter server. A node is only
// removed when it was replaced, does not answer, and the user typed its name.

import type { ActionRecord, CommissioningWindow, FabricInfo, ParsedCode } from "../shared/graph.ts";
import { withRetry } from "./commissioning.ts";
import { otbrActiveDataset } from "./otbr.ts";
import type { Collector } from "./collector.ts";
import { identifyEndpoint, isThreadNode, matterName, type MatterNode } from "./topology.ts";

export type ActionName = "identify" | "rename" | "interview" | "ping" | "remove_fabric" | "remove_node" | "open_window" | "commission";

export interface ActionRequest {
  action: ActionName;
  nodeId: number;
  /** rename: the new NodeLabel */
  label?: string;
  /** identify: how long the device signals; open_window: how long the window stays open (seconds) */
  seconds?: number;
  /** remove_fabric: fabric index on the device */
  fabricIndex?: number;
  /** remove_fabric, remove_node: the device name, typed by the user */
  confirm?: string;
  /** commission: QR code payload (MT:…) or manual pairing code */
  code?: string;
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
  reason?: string;
  constructor(message: string, status = 400, reason?: string) {
    super(message);
    this.status = status;
    this.reason = reason;
  }
}

/** QR payload as is, a manual code without spaces and dashes; anything else is refused */
export function normalizeCode(code: unknown): string {
  const raw = String(code ?? "").trim();
  if (/^MT:[0-9A-Z.\-]+$/i.test(raw)) return "MT:" + raw.slice(3).toUpperCase();
  const digits = raw.replace(/[\s-]/g, "");
  if (/^\d{11}$|^\d{21}$/.test(digits)) return digits;
  throw new ActionError("enter the 11 or 21 digit setup code or the QR code (MT:…)", 400, "invalid-payload");
}

// Discovery capabilities in a QR code (Matter core spec, 5.1.1.6)
const CAP_BLE = 1 << 1;
const CAP_ON_NETWORK = 1 << 2;

/** Result of the Matter server's parse_onboarding_payload, reduced to what the UI needs */
export function toParsedCode(r: any): ParsedCode {
  if (r?.type === "qr") {
    const p = (r.payloads ?? []) as { vendor_id?: number; product_id?: number; flow_type?: number; discovery_capabilities?: number }[];
    const first = p[0] ?? {};
    const caps = first.discovery_capabilities ?? 0;
    return {
      type: "qr",
      vendorId: first.vendor_id,
      productId: first.product_id,
      flowType: first.flow_type,
      bluetoothOnly: Boolean(caps & CAP_BLE) && !(caps & CAP_ON_NETWORK),
      count: p.length,
    };
  }
  return { type: "manual", vendorId: r?.vendor_id, productId: r?.product_id, count: 1 };
}

/**
 * What went wrong while commissioning, from the Matter server's message: its own reason is often
 * just "other". The answer decides what the user is told to do next.
 */
export function commissionReason(message: string, reason?: string): string {
  if (reason && reason !== "other") return reason;
  // joined the Thread network over Bluetooth, but was not reachable over IP in time; the device
  // keeps half a setup and needs a factory reset before the next try
  if (/did not acknowledge/i.test(message)) return "joined-unreachable";
  if (/timeout connecting to|connection_failed|no ble device|connection slot/i.test(message)) return "bluetooth-connect";
  if (/no device could be commissioned/i.test(message)) return "attempts-failed";
  return reason ?? "other";
}

/**
 * Check a request against the node it targets; returns the arguments for the Matter server.
 * `replaced`: the node is the old device of a recorded swap (only then can it be removed).
 */
export function plan(
  req: ActionRequest,
  node: MatterNode | undefined,
  replaced?: { name: string },
  displayName?: string,
): { command: string; args: Record<string, unknown>; timeout: number; detail?: string } {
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
      // also for a device listed as unreachable: a hung session is what this is for, and the Matter
      // server says so itself when the device does not answer
      return { command: "interview_node", args: { node_id }, timeout: 300_000 };
    case "remove_fabric": {
      const own = ownFabricIndex(node);
      const index = Number(req.fabricIndex);
      if (!Number.isInteger(index) || index < 1 || index > 254) throw new ActionError("invalid fabric index");
      // Without knowing our own index we cannot rule out cutting off the Matter server
      if (own === undefined) throw new ActionError("the Matter server's own fabric on this device is unknown; re-interview it first");
      if (index === own) throw new ActionError("the Matter server's own fabric cannot be removed here");
      const confirm = String(req.confirm ?? "").trim();
      const expected = new Set([matterName(node), ...(displayName?.trim() ? [displayName.trim()] : [])]);
      if (!confirm || !expected.has(confirm)) throw new ActionError("type the device name to confirm");
      if (!node.available) throw new ActionError("the device is not reachable");
      return {
        command: "device_command",
        args: { node_id, endpoint_id: 0, cluster_id: 62, command_name: "RemoveFabric", payload: { fabricIndex: index } },
        timeout: 30_000,
        detail: `fabric ${index}`,
      };
    }
    case "remove_node": {
      if (!replaced) throw new ActionError("only an old device that was replaced can be removed here", 409);
      // a device that answers is in use: removing it would cut it off
      if (node.available) throw new ActionError("the device answers; only an unreachable old device can be removed", 409);
      if (String(req.confirm ?? "").trim() !== replaced.name) throw new ActionError("type the device name to confirm");
      return { command: "remove_node", args: { node_id }, timeout: 60_000 };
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

  /** Decode a setup code without contacting the device */
  async parseCode(code: unknown): Promise<ParsedCode> {
    const normalized = normalizeCode(code);
    try {
      return toParsedCode(await this.collector.command("parse_onboarding_payload", { code: normalized }, 10_000));
    } catch (e) {
      throw new ActionError("this is not a valid setup code", 400, "invalid-payload");
    }
  }

  /** Add a new device to the Matter server. Thread credentials come from the border router when needed. */
  private async commission(req: ActionRequest): Promise<{ record: ActionRecord }> {
    const code = normalizeCode(req.code);
    const name = String(req.label ?? "").trim();
    if (Buffer.byteLength(name, "utf8") > LABEL_MAX_BYTES) throw new ActionError(`the name must fit into ${LABEL_MAX_BYTES} bytes`);
    const info = this.collector.serverInfo;
    if (!info) throw new ActionError("the Matter server is not connected", 503);
    const parsed = await this.parseCode(code);
    const bluetooth = Boolean(info.bluetooth_enabled || info.ble_proxy_enabled);
    if (parsed.bluetoothOnly && !bluetooth)
      throw new ActionError("this device can only be reached over Bluetooth, which the Matter server has not enabled", 409, "bluetooth-needed");

    const record: ActionRecord = {
      id: ++this.seq,
      at: Date.now(),
      action: "commission",
      matterNodeId: 0,
      nodeName: name || "–",
      pending: true,
    };
    this.log.unshift(record);
    this.log.length = Math.min(this.log.length, 200);
    this.collector.emit("action", record);
    const started = Date.now();
    const mesh = this.collector.meshSnapshot();
    try {
      // New Thread devices learn the network from the Matter server; take it from the border router
      if (!info.thread_credentials_set) {
        const otbr = this.collector.borderRouterUrl;
        if (otbr) {
          await this.collector.command("set_thread_dataset", { dataset: await otbrActiveDataset(otbr) }, 30_000);
          this.collector.threadCredentialsSet();
          this.print("Thread dataset handed to the Matter server from the border router");
        }
      }
      const node = await this.collector.command<{ node_id: number }>(
        "commission_with_code",
        { code, network_only: !bluetooth },
        330_000,
      );
      record.matterNodeId = Number(node.node_id);
      record.ok = true;
      if (name) {
        try {
          await this.collector.command("write_attribute", { node_id: node.node_id, attribute_path: "0/40/5", value: name }, 30_000);
        } catch (e) {
          record.detail = `name not set: ${(e as Error).message}`;
        }
      } else {
        record.nodeName = `Node ${record.matterNodeId}`;
      }
    } catch (e) {
      record.ok = false;
      record.error = (e as Error).message;
      record.reason = commissionReason(record.error, (e as { reason?: string }).reason);
    }
    record.pending = false;
    this.collector.history.addCommissionAttempt({
      at: record.at,
      ok: Boolean(record.ok),
      name: name || undefined,
      matterNodeId: record.ok ? record.matterNodeId : undefined,
      reason: record.reason,
      error: record.error,
      ms: Date.now() - started,
      mesh,
    });
    this.print(`Commissioning ${record.ok ? `ok: node ${record.matterNodeId}` : `failed: ${record.reason}: ${record.error}`}`);
    this.collector.emit("action", record);
    return { record };
  }

  /** Start an action; resolves with the finished record and, for some actions, data for the caller only */
  async run(req: ActionRequest): Promise<{ record: ActionRecord; data?: CommissioningWindow }> {
    if (req.action === "commission") return this.commission(req);
    const node = this.collector.node(req.nodeId);
    const replaced = this.collector.replacedNode(req.nodeId);
    const displayName = this.collector.graph.nodes.find((n) => n.matterNodeId === req.nodeId)?.name;
    const step = plan(req, node, replaced, displayName);
    const record: ActionRecord = {
      id: ++this.seq,
      at: Date.now(),
      action: req.action,
      matterNodeId: req.nodeId,
      nodeName: replaced?.name ?? displayName ?? matterName(node!),
      detail: step.detail,
      pending: true,
    };
    this.log.unshift(record);
    this.log.length = Math.min(this.log.length, 200);
    this.collector.emit("action", record);
    let data: CommissioningWindow | undefined;
    try {
      const send = () => this.collector.command(step.command, step.args, step.timeout);
      // Removing a controller often meets a closed session; the answer can also get lost after it worked
      const result =
        req.action === "remove_fabric"
          ? await withRetry(send, async () => !(await this.fabrics(req.nodeId)).some((f) => f.index === req.fabricIndex))
          : await send();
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
