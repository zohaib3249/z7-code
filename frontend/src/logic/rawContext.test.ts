import assert from "node:assert/strict";
import { test } from "node:test";
import type { RawEntry, RawPart } from "../../../shared/context.ts";
import { added, edgeOf, grouped, opened, renewed, sizeText, type Loaded } from "./rawContext.ts";

const e = (role: RawEntry["role"], what: string, text = ""): RawEntry => ({ id: what, role, what, text, letters: text.length, at: null });

const ALL = { shows: "all", words: "" } as const;
const page = (from: number, to: number, first = "0"): RawPart => ({ head: [], entries: Array.from({ length: to - from }, (_, i) => e("user", String(from + i))), left: from, parts: to, letters: 0, first, from: null, to: null });
const ids = (l: Loaded) => l.entries.map((x) => x.id).join("");

test("older pages stay when the newest comes again, as long as they are still true", () => {
  const more = added(opened(page(6, 8), ALL), { entries: page(4, 6).entries, left: 4 }, ALL, "6");
  assert.deepEqual([ids(more), more.left, edgeOf(more)], ["4567", 4, "4"]);
  const now = renewed(more, page(7, 9), ALL);
  assert.deepEqual([ids(now), now.left], ["45678", 4]);
  assert.equal(ids(renewed(more, page(3, 5, "3"), ALL)), "34", "made shorter: it begins elsewhere now");
  assert.equal(ids(renewed(more, { ...page(10, 12), entries: [e("user", "x"), e("user", "y")] }, ALL)), "xy", "some between them are missing");
  assert.equal(ids(renewed(more, page(7, 9), { shows: "user", words: "" })), "78", "something else was asked for");
});
test("a page that comes too late is left out", () => {
  const had = opened(page(6, 8), ALL);
  assert.equal(added(had, page(4, 6), ALL, "7"), had);
  assert.equal(added(had, page(4, 6), { shows: "all", words: "x" }, "6"), had);
});
test("from the start on", () => {
  const had: Loaded = { ...opened(page(6, 8), ALL), entries: page(0, 2).entries, left: 6, fromStart: true };
  const more = added(had, { entries: page(2, 4).entries, left: 4 }, ALL, "1");
  assert.deepEqual([ids(more), more.left], ["0123", 4]);
  const now = renewed(more, page(7, 9), ALL);
  assert.deepEqual([ids(now), now.left], ["0123", 5]);
});
test("sizes", () => assert.deepEqual([1, 999, 1_234, 45_600, 1_200_000].map(sizeText), ["1 letter", "999 letters", "1.2k letters", "46k letters", "1.2M letters"]));

test("small parts stand under one line, in the order the model gets them", () => {
  const at = (id: string, role: RawEntry["role"]): RawEntry => ({ id, role, what: id, text: "", letters: 0, at: null });
  const shown = grouped([at("prompt:0", "system"), at("prompt:1", "system"), at("app:2", "system"), at("tool:0", "system"), at("a", "user"), at("b", "system"), at("c", "system"), at("d", "assistant"), at("e", "system"), at("f", "user")]);
  assert.deepEqual(shown.map((x) => ("entries" in x ? x.entries.map((e) => e.id).join() : x.id)), ["prompt:0,prompt:1", "app:2", "tool:0", "a", "b,c", "d", "e", "f"]);
});
