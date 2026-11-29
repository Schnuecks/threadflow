// Overview of the Thread network as a whole: dataset (without keys), border routers, partitions and
// the off-mesh-routable (OMR) prefixes the devices use. Pure functions, the collector supplies the data.

import type { NetworkInfo } from "../shared/graph.ts";
import { borderRouterName, hex, type BorderRouter, type DiagNetwork } from "./topology.ts";

// Thread MeshCoP TLV types (Thread 1.3 spec, 8.10.1)
const TLV_CHANNEL = 0;
const TLV_PAN_ID = 1;
const TLV_EXT_PAN_ID = 2;
const TLV_NETWORK_NAME = 3;
const TLV_MESH_LOCAL_PREFIX = 7;
const TLV_ACTIVE_TIMESTAMP = 14;
const TLV_CHANNEL_MASK = 53;

export type Dataset = NonNullable<NetworkInfo["dataset"]>;

/** Decode an operational dataset. Keys (network key, PSKc) are skipped on purpose. */
export function decodeDataset(hexTlvs: string): Dataset {
  const bytes = Buffer.from(hexTlvs, "hex");
  const out: Dataset = {};
  for (let i = 0; i + 2 <= bytes.length; ) {
    const type = bytes[i];
    const len = bytes[i + 1];
    const value = bytes.subarray(i + 2, i + 2 + len);
    i += 2 + len;
    if (value.length !== len) break;
    switch (type) {
      case TLV_CHANNEL:
        // channel page (1 byte), channel (2 bytes)
        if (len === 3) out.channel = value.readUInt16BE(1);
        break;
      case TLV_PAN_ID:
        if (len === 2) out.panId = "0x" + value.toString("hex").toUpperCase();
        break;
      case TLV_EXT_PAN_ID:
        out.extPanId = value.toString("hex").toUpperCase();
        break;
      case TLV_NETWORK_NAME:
        out.networkName = value.toString("utf8");
        break;
      case TLV_MESH_LOCAL_PREFIX:
        if (len === 8) out.meshLocalPrefix = prefix64(value.toString("hex"));
        break;
      case TLV_CHANNEL_MASK: {
        // entries of channel page (1), mask length (1), mask; bit 0 of the first byte (MSB) is channel 0
        const chans: number[] = [];
        for (let j = 0; j + 2 <= value.length; ) {
          const page = value[j];
          const ml = value[j + 1];
          const mask = value.subarray(j + 2, j + 2 + ml);
          j += 2 + ml;
          if (page !== 0) continue;
          for (let c = 0; c < ml * 8; c++) if ((mask[c >> 3] >> (7 - (c & 7))) & 1) chans.push(c);
        }
        out.channelMask = chans;
        break;
      }
      case TLV_ACTIVE_TIMESTAMP:
        // 48 bit seconds, 15 bit ticks, 1 bit authoritative
        if (len === 8) out.activeTimestamp = Number(value.readBigUInt64BE() >> 16n);
        break;
    }
  }
  return out;
}

/** 16 hex digits as an IPv6 /64 prefix, e.g. fd00:db8:1234:1::/64 */
export function prefix64(h: string): string {
  const groups = h.toLowerCase().match(/.{4}/g) ?? [];
  return groups.map((g) => g.replace(/^0+(?=.)/, "")).join(":") + "::/64";
}

export interface NetworkInput {
  diagnostics: DiagNetwork[];
  borderRouters: BorderRouter[];
  dataset?: Dataset;
  otbr?: { state?: string; rloc16?: string; extAddress?: string };
  pending?: NetworkInfo["pending"];
}

export function buildNetwork(input: NetworkInput): NetworkInfo {
  const ownExtPan = input.dataset?.extPanId ?? hex(input.diagnostics[0]?.extPanIdHex);
  const meshLocal = input.dataset?.meshLocalPrefix;

  // Partitions as the routers report them in the diagnostics. What border routers announce via mDNS
  // can lag behind and is only shown next to them.
  const partitions = new Map<string, { routers: number; leaderRouterId?: number; borderRouters: string[] }>();
  const partition = (id: string) => {
    let p = partitions.get(id);
    if (!p) partitions.set(id, (p = { routers: 0, borderRouters: [] }));
    return p;
  };
  const prefixes = new Map<string, number>();
  let routers = 0;
  for (const net of input.diagnostics) {
    if (ownExtPan && hex(net.extPanIdHex) !== ownExtPan) continue;
    for (const r of net.nodes ?? []) {
      const isRouter = (r.rloc16 & 0x1ff) === 0;
      if (isRouter) routers++;
      const id = r.leaderData?.partitionId;
      if (id != null && isRouter) {
        const p = partition(id.toString(16).toUpperCase().padStart(8, "0"));
        p.routers++;
        p.leaderRouterId ??= r.leaderData?.leaderRouterId;
      }
      // Global and ULA addresses outside the mesh-local prefix belong to an OMR prefix
      const seen = new Set<string>();
      for (const a of r.ipv6Addresses ?? []) {
        const p = prefix64(hex(a).slice(0, 16));
        if (p.startsWith("fe80:") || p === meshLocal || seen.has(p)) continue;
        seen.add(p);
        prefixes.set(p, (prefixes.get(p) ?? 0) + 1);
      }
    }
  }

  const borderRouters: NetworkInfo["borderRouters"] = [];
  const others = new Map<string, { name: string; extPanId: string; borderRouters: string[] }>();
  // A border router can announce itself twice (MeshCoP with vendor and model, TREL without): the
  // bare record takes the name of its sibling with the same host name
  const byHost = new Map(input.borderRouters.filter((b) => b.vendorName && b.hostname).map((b) => [b.hostname, borderRouterName(b)]));
  for (const b of input.borderRouters) {
    const ext = hex(b.extendedPanIdHex);
    const sibling = !b.vendorName && b.hostname ? byHost.get(b.hostname) : undefined;
    const name = sibling ? `${sibling} (TREL)` : borderRouterName(b);
    // No extended PAN id (e.g. only a TREL record): the network is unknown, not ours
    if (!ext || (ownExtPan && ext !== ownExtPan)) {
      const o = others.get(ext) ?? { name: b.networkName || "", extPanId: ext, borderRouters: [] };
      o.borderRouters.push(name);
      others.set(ext, o);
      continue;
    }
    const part = b.partitionIdHex ? hex(b.partitionIdHex) : undefined;
    partitions.get(part ?? "")?.borderRouters.push(name);
    borderRouters.push({
      name,
      vendor: b.vendorName,
      model: b.modelName,
      threadVersion: b.threadVersion,
      extAddress: hex(b.extAddressHex) || undefined,
      partitionId: part,
      sources: b.sources ?? [],
      own: !!input.otbr?.extAddress && hex(input.otbr.extAddress) === hex(b.extAddressHex),
    });
  }
  borderRouters.sort((a, b) => Number(b.own) - Number(a.own) || a.name.localeCompare(b.name));

  const parts = [...partitions].map(([id, p]) => ({ id, ...p })).sort((a, b) => b.routers - a.routers);
  return {
    dataset: input.dataset,
    routers,
    maxRouters: 32,
    partitions: parts,
    omrPrefixes: [...prefixes].map(([prefix, devices]) => ({ prefix, devices })).sort((a, b) => b.devices - a.devices),
    borderRouters,
    otherNetworks: [...others.values()],
    otbr: input.otbr ? { state: input.otbr.state, rloc16: input.otbr.rloc16 } : undefined,
    pending: input.pending,
  };
}
