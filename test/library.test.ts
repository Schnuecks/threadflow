import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

// "Explode" and releasing a dragged device start the layout again. The type check does not notice
// when the graph library breaks that, and there is no browser in the tests, so ask the library itself.
test("the graph library can start its simulation again", async () => {
  // it only looks for a global copy of three.js there
  (globalThis as { window?: object }).window ??= {};
  // the copy that 3d-force-graph uses
  const from = createRequire(import.meta.resolve("3d-force-graph"));
  const file = path.join(path.dirname(from.resolve("three-forcegraph")), "three-forcegraph.mjs");
  const { default: ForceGraph } = await import(pathToFileURL(file).href);
  const g = new ForceGraph();
  g.graphData({ nodes: [{ id: "a" }, { id: "b" }], links: [{ source: "a", target: "b" }] });
  await new Promise((r) => setTimeout(r, 20));
  assert.doesNotThrow(() => g.d3ReheatSimulation());
});
