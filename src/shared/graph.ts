// Graph model shared by the server (which builds it) and the web client (which draws it).

/** Thread role as seen in the mesh. Routers come from the network diagnostics, end devices from Matter. */
export type Role = "leader" | "router" | "reed" | "end_device" | "sleepy_end_device" | "unknown";

/** What kind of device a node is, independent of its Thread role. */
export type Kind = "border_router" | "matter" | "thread";

export interface GraphNode {
  /** Stable key: the extended MAC address (16 hex digits) or `matter:<node id>` if it is not known */
  id: string;
  name: string;
  kind: Kind;
  role: Role;
  /** Matter node id, if the device is commissioned on the connected Matter server */
  matterNodeId?: number;
  /** false = the Matter server cannot reach the device */
  available: boolean;
  extAddress?: string;
  rloc16?: number;
  vendor?: string;
  model?: string;
  /** End devices attached to this router that no other node accounts for */
  hiddenChildren?: number;
  counters?: {
    rxErrors?: number;
    txErrors?: number;
    rxPackets?: number;
    txPackets?: number;
    parentChanges?: number;
    partitionChanges?: number;
    attachAttempts?: number;
  };
}

export interface GraphLink {
  source: string;
  target: string;
  /** router = mesh link between two routers, child = end device to its parent */
  type: "router" | "child";
  /** Link quality 0–3 as reported by source (in) and target (out); missing if unknown */
  lqIn?: number;
  lqOut?: number;
  /** Weakest average RSSI (dBm) any side reported for this link */
  rssi?: number;
  /** Highest frame error rate (0–1) any side reported */
  frameErrorRate?: number;
}

export interface ThreadNetwork {
  name: string;
  extPanId: string;
  partitionId?: number;
  leaderRouterId?: number;
  /** When the matter server collected the diagnostics (ms since epoch) */
  collectedAt?: number;
}

export interface Graph {
  networks: ThreadNetwork[];
  nodes: GraphNode[];
  links: GraphLink[];
  /** When this graph was built (ms since epoch) */
  builtAt: number;
}

/** Connection state of the data sources, shown in the header. */
export interface SourceStatus {
  matterServer: { url?: string; connected: boolean; version?: string; error?: string };
  borderRouter: { url?: string; connected: boolean; error?: string };
}
