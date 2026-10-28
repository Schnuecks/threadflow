import { test } from "node:test";
import assert from "node:assert/strict";
import { buildNetwork, decodeDataset, prefix64 } from "../src/server/network.ts";

const tlv = (type: number, valueHex: string) => type.toString(16).padStart(2, "0") + (valueHex.length / 2).toString(16).padStart(2, "0") + valueHex;

// Made-up dataset: channel 15, PAN 0x1234, network "Test", mesh-local fd00:1:2:3::/64, with a key
const DATASET =
  tlv(14, "0000000000010000") +
  tlv(0, "00000f") +
  tlv(1, "1234") +
  tlv(2, "aabbccddeeff0011") +
  tlv(3, Buffer.from("Test").toString("hex")) +
  tlv(5, "00112233445566778899aabbccddeeff") +
  tlv(7, "fd00000100020003");

test("dataset is decoded without the network key", () => {
  const d = decodeDataset(DATASET);
  assert.deepEqual(d, {
    activeTimestamp: 1,
    channel: 15,
    panId: "0x1234",
    extPanId: "AABBCCDDEEFF0011",
    networkName: "Test",
    meshLocalPrefix: "fd00:1:2:3::/64",
  });
  assert.equal(JSON.stringify(d).includes("00112233445566778899"), false);
});

test("a truncated dataset does not throw", () => {
  assert.deepEqual(decodeDataset(DATASET.slice(0, 30)), { activeTimestamp: 1, channel: 15 });
});

test("prefix64 shortens groups", () => {
  assert.equal(prefix64("FDFB0112AC270001"), "fdfb:112:ac27:1::/64");
});

test("network overview: partitions from routers, OMR without mesh-local, foreign border routers apart", () => {
  const router = (rloc16: number, partitionId: number, addrs: string[]) => ({
    extMacAddress: rloc16.toString(16).padStart(16, "0"),
    rloc16,
    leaderData: { partitionId, leaderRouterId: 1 },
    ipv6Addresses: addrs,
  });
  const n = buildNetwork({
    dataset: decodeDataset(DATASET),
    diagnostics: [
      {
        extPanIdHex: "AABBCCDDEEFF0011",
        nodes: [
          router(0x0400, 0x11, ["FD000001000200030000000000000001", "FDFB0112AC2700010000000000000001", "FE800000000000000000000000000001"]),
          router(0x0800, 0x11, ["FD000001000200030000000000000002", "FDFB0112AC2700010000000000000002"]),
          // a router in a second partition
          router(0x0c00, 0x22, ["FD000001000200030000000000000003"]),
          // a child: neither a router nor a partition vote
          router(0x0401, 0x11, ["FDFB0112AC2700010000000000000009"]),
        ],
      },
    ],
    borderRouters: [
      { extAddressHex: "AAAA", extendedPanIdHex: "AABBCCDDEEFF0011", hostname: "Kitchen.local", partitionIdHex: "00000011", sources: ["meshcop"] },
      { extAddressHex: "BBBB", extendedPanIdHex: "AABBCCDDEEFF0011", vendorName: "OpenThread", hostname: "ot0000aaaabbbbcccc.local", partitionIdHex: "00000099" },
      { extAddressHex: "CCCC", extendedPanIdHex: "9999999999999999", hostname: "Neighbour.local", networkName: "Other" },
      { extAddressHex: "DDDD", hostname: "gw2-d351631c3705.local", sources: ["trel"] },
      { extAddressHex: "EEEE", extendedPanIdHex: "AABBCCDDEEFF0011", vendorName: "IKEA", modelName: "DIRIGERA", hostname: "gw2-aaaa11112222.local", partitionIdHex: "00000011" },
      { extAddressHex: "FFFF", extendedPanIdHex: "AABBCCDDEEFF0011", hostname: "gw2-aaaa11112222.local", sources: ["trel"] },
    ],
    otbr: { state: "router", rloc16: "0x0800", extAddress: "bbbb" },
  });
  assert.equal(n.routers, 3);
  assert.deepEqual(
    n.partitions.map((p) => [p.id, p.routers, p.borderRouters]),
    [
      ["00000011", 2, ["Kitchen", "IKEA DIRIGERA"]],
      ["00000022", 1, []],
    ],
  );
  assert.deepEqual(n.omrPrefixes, [{ prefix: "fdfb:112:ac27:1::/64", devices: 3 }]);
  assert.deepEqual(
    n.borderRouters.map((b) => [b.name, b.own, b.partitionId]),
    [
      ["OpenThread BR", true, "00000099"],
      ["IKEA DIRIGERA", false, "00000011"],
      ["IKEA DIRIGERA (TREL)", false, undefined],
      ["Kitchen", false, "00000011"],
    ],
  );
  assert.deepEqual(n.otherNetworks, [
    { name: "Other", extPanId: "9999999999999999", borderRouters: ["Neighbour"] },
    { name: "", extPanId: "", borderRouters: ["gw2-d351631c3705"] },
  ]);
});
