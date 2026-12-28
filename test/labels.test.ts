import { test } from "node:test";
import assert from "node:assert/strict";
import { place } from "../web/labels.ts";

const box = (x: number, y: number, rank: number) => ({ x, y, w: 100, h: 16, rank });

test("of names that would cover each other the more important one is shown", () => {
  assert.deepEqual([...place([box(0, 0, 1), box(60, 5, 9)])], [1]);
  // next to each other or one below the other is fine
  assert.equal(place([box(0, 0, 1), box(100, 0, 1), box(0, 16, 1)]).size, 3);
  // one that lost its place does not block others
  assert.deepEqual([...place([box(0, 0, 3), box(60, 0, 2), box(120, 0, 1)])].sort(), [0, 2]);
  assert.equal(place([]).size, 0);
});
