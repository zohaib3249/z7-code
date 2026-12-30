import assert from "node:assert/strict";
import { test } from "node:test";
import type { Item } from "../../../shared/protocol.ts";
import { drawnFrom, FIRST_ROWS } from "./newest.ts";
import type { TimelineRow } from "./timeline.ts";

const rows = (from: number, to: number): TimelineRow[] => Array.from({ length: to - from + 1 }, (_, i) => ({ kind: "text", key: `r${from + i}`, item: { id: `i${from + i}` } as Item }));

test("a chat opens with its newest rows; a short one with all", () => {
  assert.equal(drawnFrom(rows(1, 500), null, null), 500 - FIRST_ROWS);
  assert.equal(drawnFrom(rows(1, 5), null, null), 0);
  assert.equal(drawnFrom([], null, null), 0);
});

test("what comes in above or below does not move the beginning", () => {
  assert.equal(drawnFrom(rows(1, 510), { key: "r461", count: 40 }, null), 460);
  assert.equal(drawnFrom(rows(400, 510), { key: "r461", count: 40 }, null), 61);
});

test("the first row became part of another one: as many as before are drawn", () => {
  assert.equal(drawnFrom(rows(1, 100), { key: "gone", count: 40 }, null), 60);
});

test("a message that is looked for is drawn, with a little above it", () => {
  assert.equal(drawnFrom(rows(1, 500), null, "i100"), 96);
  assert.equal(drawnFrom(rows(1, 500), null, "i2"), 0);
  assert.equal(drawnFrom(rows(1, 500), null, "i490"), 460);
  assert.equal(drawnFrom(rows(1, 500), null, "nowhere"), 460);
  const work: TimelineRow = { kind: "work", key: "w", steps: [{ item: { id: "deep" } as Item, asked: null }] };
  assert.equal(drawnFrom([...rows(1, 9), work, ...rows(10, 90)], null, "deep"), 6);
});
