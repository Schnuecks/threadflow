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
  /** The device answered the Thread network diagnostics, i.e. its radio is alive */
  threadAlive?: boolean;
  /** Consecutive Matter reads that failed although the Matter server lists the device as available */
  unresponsive?: number;
  extAddress?: string;
  rloc16?: number;
  vendor?: string;
  model?: string;
  /** Room, from Home Assistant when connected */
  area?: string;
  /** Thread stack the device reports in the diagnostics, e.g. "OPENTHREAD/…; POSIX; Oct  7 2026" */
  threadStack?: string;
  /** The own OpenThread border router: its software and radio firmware */
  radio?: RadioStatus;
  /** Other routers route to it, but it did not answer the diagnostics itself */
  silent?: boolean;
  /** Marked as a known problem */
  known?: { reason: string; until?: number };
  /** The devices it replaced, newest first; their history continues in this one */
  replaces?: ReplacementInfo[];
  /** Unicast packets per minute (sent + received) between the last two diagnostics, routers only */
  traffic?: number;
  /** Data requests per minute the sniffer heard from this end device (how often it wakes up to poll its parent) */
  polls?: number;
  /** End devices attached to this router that no other node accounts for */
  hiddenChildren?: number;
  /** From the Matter device itself */
  device?: {
    label?: string;
    softwareVersion?: string;
    hardwareVersion?: string;
    rebootCount?: number;
    /** Restarts ThreadFlow saw itself, and since when it knows the device */
    restartsSeen?: { count: number; since: number };
    /** General Diagnostics BootReason (0 unspecified … 6 software reset) */
    bootReason?: number;
    channel?: number;
    /** Thread Network Diagnostics ActiveNetworkFaultsList (1 link down, 2 hardware, 3 network jammed) */
    networkFaults?: number[];
    /** Endpoint with the Identify cluster, if any */
    identifyEndpoint?: number;
    /** Operational Credentials: fabrics on the device and how many it supports */
    fabrics?: number;
    supportedFabrics?: number;
    /** Newer official firmware the device can install, from the Matter DCL */
    update?: { version: string; beta: boolean; notes?: string };
    /** Newer still, only on the DCL test net */
    betaUpdate?: { version: string; beta: boolean; notes?: string };
    /** Whether the product is listed in the DCL (main net, test net); missing = not checked (yet) */
    firmwareListed?: { main?: boolean; test?: boolean; registered?: boolean };
  };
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
  /** What the sniffer heard on this link, if one is connected */
  sniffed?: SniffedTraffic;
}

export interface ThreadNetwork {
  name: string;
  extPanId: string;
  partitionId?: number;
  leaderRouterId?: number;
  /** Radio channel 11–26, from the border router's dataset */
  channel?: number;
  /** When the matter server collected the diagnostics (ms since epoch) */
  collectedAt?: number;
}

export interface Graph {
  networks: ThreadNetwork[];
  nodes: GraphNode[];
  links: GraphLink[];
  /** When this graph was built (ms since epoch) */
  builtAt: number;
  /** Old devices that were swapped and no longer answer: still known to the Matter server, not shown */
  replaced?: ReplacedNode[];
}

/** An old device left behind on the Matter server after a swap */
export interface ReplacedNode {
  id: string;
  name: string;
  matterNodeId: number;
  /** The device that took its place */
  newId: string;
  newName: string;
  at: number;
}

/** One controller (fabric) a device belongs to */
export interface FabricInfo {
  index: number;
  vendorId: number;
  /** Known name for the vendor id, if any */
  vendorName?: string;
  /** Name the controller gave its fabric */
  label: string;
  fabricId: string;
  nodeId: string;
  /** The fabric of the Matter server ThreadFlow talks to: cannot be removed here */
  own: boolean;
}

/** Setup codes from an opened commissioning window */
export interface CommissioningWindow {
  manualCode: string;
  qrCode: string;
  /** When the window closes (ms since epoch) */
  until: number;
}

/** The Thread network as a whole */
export interface NetworkInfo {
  /** Active operational dataset from the border router, without keys */
  dataset?: {
    networkName?: string;
    channel?: number;
    panId?: string;
    extPanId?: string;
    meshLocalPrefix?: string;
    /** Seconds since epoch */
    activeTimestamp?: number;
    /** Channels the network may use (Channel Mask TLV) */
    channelMask?: number[];
  };
  routers: number;
  /** Thread allows at most 32 routers per partition */
  maxRouters: number;
  /** More than one means the mesh has split into parts that cannot reach each other */
  partitions: { id: string; routers: number; leaderRouterId?: number; borderRouters: string[] }[];
  /** Off-mesh routable prefixes and how many devices carry an address in them */
  omrPrefixes: { prefix: string; devices: number }[];
  borderRouters: {
    name: string;
    vendor?: string;
    model?: string;
    threadVersion?: string;
    extAddress?: string;
    partitionId?: string;
    sources: string[];
    /** The OpenThread border router whose REST API ThreadFlow uses */
    own: boolean;
  }[];
  /** Other Thread networks whose border routers are visible on the LAN */
  otherNetworks: { name: string; extPanId: string; borderRouters: string[] }[];
  otbr?: { state?: string; rloc16?: string };
  /** Announced change of the operational dataset, e.g. a channel switch */
  pending?: { channel?: number; at: number };
}

/** A setup code as the Matter server decodes it, without contacting the device */
export interface ParsedCode {
  type: "qr" | "manual";
  vendorId?: number;
  productId?: number;
  /** 0 standard, 1 user intent (press a button first), 2 custom (the vendor's app is needed first) */
  flowType?: number;
  /** The device can only be found over Bluetooth (from the QR code's discovery capabilities) */
  bluetoothOnly?: boolean;
  /** Several devices in one QR code */
  count: number;
}

/** Something to know before adding a device */
export interface CommissionCheck {
  code: "no_bluetooth" | "no_credentials" | "no_border_router" | "mesh_unsettled" | "bluetooth_range";
  level: "warn" | "note";
}

/** One try to add a device, without its setup code */
export interface CommissionAttempt {
  at: number;
  ok: boolean;
  name?: string;
  matterNodeId?: number;
  reason?: string;
  error?: string;
  ms: number;
  mesh: { routers: number; borderRouters: number; leader?: string; unsettled: boolean };
}

/** A management action and its outcome, newest first in /api/actions */
export interface ActionRecord {
  id: number;
  at: number;
  action: string;
  matterNodeId: number;
  nodeName: string;
  detail?: string;
  ok?: boolean;
  error?: string;
  /** Machine-readable cause of a failure, e.g. `not-discovered` or `bluetooth-needed` */
  reason?: string;
  /** Still running */
  pending?: boolean;
}

/** Connection state of the data sources, shown in the header. */
export interface SourceStatus {
  matterServer: {
    url?: string;
    connected: boolean;
    version?: string;
    error?: string;
    /** The Matter server can reach new devices over Bluetooth */
    bluetooth?: boolean;
    /** The Matter server knows the Thread network credentials */
    threadCredentials?: boolean;
  };
  borderRouter: { url?: string; connected: boolean; error?: string };
  /** false when the server runs with READ_ONLY=true */
  actions: boolean;
  /** Sniffer radio, only when one is configured */
  sniffer?: SnifferStatus;
}

/** A USB radio that listens to the network's channel (SNIFFER_DEVICE) */
export interface SnifferStatus {
  device: string;
  connected: boolean;
  channel?: number;
  error?: string;
  /** Frames received since the start */
  frames: number;
  /** Frames the firmware could not pass on in time, since it booted */
  dropped?: number;
}

/** Traffic the sniffer heard on a link, both directions together, over the last minutes */
export interface SniffedTraffic {
  /** Minutes the counts cover */
  minutes: number;
  frames: number;
  /** Unicast frames that asked for an acknowledgement, and how many of them the sniffer saw acknowledged */
  ackRequested: number;
  acked: number;
  /** Frames sent again because no acknowledgement came */
  retries: number;
  /** Average signal strength at the sniffer (dBm), not at the receiver */
  rssi?: number;
}

export type Severity = "critical" | "warning" | "info";

/** One problem the doctor found. Texts live in the client (code + params), so they can be translated. */
export interface Finding {
  code: string;
  /** Something the user can do right from the finding */
  action?: { type: "interview" | "remove_node"; matterNodeId: number };
  severity: Severity;
  /** Graph node ids the finding is about */
  nodes: string[];
  /** Affected links as [source, target] */
  links?: [string, string][];
  params?: Record<string, string | number>;
  /** All its devices are marked as a known problem: shown, but not counted or notified */
  known?: boolean;
  /** Info findings: identifies this content, to mark it as done */
  key?: string;
  /** Marked as done by the user; comes back when its content changes */
  dismissed?: boolean;
}

/** A device marked as a known problem, e.g. "will be replaced" */
export interface KnownProblem {
  /** Graph node id at the time of marking */
  id: string;
  matterNodeId?: number;
  reason: string;
  at: number;
  /** Counts again from then on */
  until?: number;
}

export interface HealthReport {
  /** 0–100 */
  score: number;
  findings: Finding[];
  /** Codes of the checks that found nothing */
  passed: string[];
  /** Events of the last 24 hours, newest first */
  events: { at: number; id: string; name: string; type: string; detail?: string }[];
  /** Since when ThreadFlow has been watching (ms), undefined without history */
  observedSince?: number;
  /** false: history lives in memory only and is lost on restart */
  persistent: boolean;
  /** The latest diagnostics were incomplete; these findings are from before */
  incomplete?: boolean;
  /** Events before this point are ignored, because someone acknowledged them */
  acknowledgedAt?: number;
  /** Announced channel/dataset change, for the countdown */
  pending?: NetworkInfo["pending"];
  builtAt: number;
}

export interface Marker {
  id: number;
  at: number;
  label: string;
  /** Set by ThreadFlow itself for network-wide events */
  auto: boolean;
}

export interface SeriesPoint {
  at: number;
  fer?: number;
  rssi?: number;
  traffic?: number;
  available?: boolean;
}

export interface DeviceHistory {
  series: SeriesPoint[];
  /** Per neighbour: frame error rate and RSSI of that link over time */
  links: Record<string, SeriesPoint[]>;
  /** When devices were swapped within this history */
  replaced?: { at: number; name: string }[];
}

/** One device taking the place of another */
export interface ReplacementInfo {
  /** Graph id and name of the old device */
  id: string;
  name: string;
  at: number;
  /** How it was recognised: entities moved in Home Assistant, or the same name */
  how: "ha" | "name";
}

export interface Comparison {
  at: number;
  windowMs: number;
  mesh: {
    ferBefore?: number;
    ferAfter?: number;
    samplesBefore: number;
    samplesAfter: number;
    offlineBefore: number;
    offlineAfter: number;
    restartsBefore: number;
    restartsAfter: number;
  };
  /** Mean frame error rate of each device's links before and after, most improved first */
  devices: { id: string; before: number; after: number }[];
}

/** Noise per Thread channel from the border router's energy scans */
export interface SpectrumInfo {
  scans: number;
  since: number;
  lastScan?: number;
  current?: number;
  /** Channels the network's channel mask allows; undefined when unknown */
  allowed?: number[];
  channels: { channel: number; median?: number; p90?: number; max?: number; samples: number }[];
}

/** OpenThread border router software and radio firmware, compared with the radio vendor's releases */
export interface RadioStatus {
  otbr: string;
  rcp?: string;
  /** Short name of the USB radio, when it is one we know */
  stick?: string;
  /** Where the installed firmware stands among the vendor's releases */
  channel?: "stable" | "beta" | "older" | "other";
  stable?: { version: string; url: string };
  beta?: { version: string; url: string };
  at: number;
}
