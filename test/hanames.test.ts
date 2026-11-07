import { test } from "node:test";
import assert from "node:assert/strict";
import { namesFrom, parseIdentifier } from "../src/server/hanames.ts";

test("Home Assistant identifiers of Matter nodes", () => {
  assert.deepEqual(parseIdentifier("deviceid_D8DE4CEB9AB0415B-000000000000002C-MatterNodeDevice"), { fabric: "D8DE4CEB9AB0415B", node: 44 });
  // bridged devices behind a hub are not Thread nodes of their own
  assert.equal(parseIdentifier("deviceid_D8DE4CEB9AB0415B-0000000000000001-12"), undefined);
  assert.equal(parseIdentifier("serial_54EF4410016FA86C"), undefined);
});

test("names: the user's name wins, areas resolved, other fabrics left out", () => {
  const id = (fabric: string, node: number) => ["matter", `deviceid_${fabric}-${node.toString(16).padStart(16, "0").toUpperCase()}-MatterNodeDevice`] as [string, string];
  const devices = [
    { identifiers: [id("D8DE4CEB9AB0415B", 44), ["matter", "serial_X"] as [string, string]], name: "Aqara Wall Outlet H2 UK", name_by_user: "Strom Sofa", area_id: "wohnzimmer" },
    { identifiers: [id("D8DE4CEB9AB0415B", 16)], name: "Elfe", name_by_user: null, area_id: null },
    { identifiers: [id("0000000000000001", 16)], name: "Other fabric", name_by_user: null, area_id: null },
  ];
  const names = namesFrom(devices, new Map([["wohnzimmer", "Wohnzimmer"]]), "D8DE4CEB9AB0415B");
  assert.deepEqual(names.get(44), { name: "Strom Sofa", area: "Wohnzimmer" });
  assert.deepEqual(names.get(16), { name: "Elfe", area: undefined });
  assert.equal(names.size, 2);
});

test("entities: entity id to the Matter node of its device", async () => {
  const { entitiesFrom } = await import("../src/server/hanames.ts");
  const devices = [
    { id: "d1", identifiers: [["matter", "deviceid_D8DE4CEB9AB0415B-0000000000000068-MatterNodeDevice"]] as [string, string][], name: "x", name_by_user: null, area_id: null },
    { id: "d2", identifiers: [["hue", "abc"]] as [string, string][], name: "y", name_by_user: null, area_id: null },
  ];
  const m = entitiesFrom(devices, [
    { entity_id: "light.essen_2", device_id: "d1" },
    { entity_id: "light.hue", device_id: "d2" },
    { entity_id: "sun.sun", device_id: null },
  ]);
  assert.deepEqual([...m], [["light.essen_2", 104]]);
});
