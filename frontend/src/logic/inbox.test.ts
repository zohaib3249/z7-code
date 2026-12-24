import { test } from "node:test";
import assert from "node:assert/strict";
import type { DecisionRow } from "../../../shared/protocol.ts";
import { lineChanges, nextAfter, placeText, titleFor, waited } from "./inbox.ts";

test("how long it waits", () => {
  const now = Date.parse("2026-12-22T12:00:00Z");
  const ago = (min: number) => waited(new Date(now - min * 60_000).toISOString(), now);
  assert.deepEqual([0, 20, 120, 1500, 6000].map(ago), ["Now", "20 min", "2 h", "Yesterday", "4 days"]);
});

test("after an answer the next one below is shown, then the first, then none", () => {
  const all = ["a", "b", "c"].map((id) => ({ id }));
  assert.deepEqual([nextAfter(all, "a"), nextAfter(all, "c"), nextAfter(all, "gone"), nextAfter([{ id: "a" }], "a"), nextAfter([], "a")], ["b", "a", "a", null, null]);
});

test("a ticket that waits overnight becomes overdue; where each one is from", () => {
  const ticket = { kind: "ticket", title: "Due today: Export", repo: null, chat: null, details: { key: "APP-1", title: "Export", due: "2026-12-22", repo: null } } as unknown as DecisionRow;
  assert.equal(titleFor(ticket, new Date(2026, 11, 22, 9).getTime()), "Due today: Export");
  assert.equal(titleFor(ticket, new Date(2026, 11, 23, 9).getTime()), "Overdue: Export");
  assert.equal(placeText(ticket), "APP-1, nobody has started");
  assert.equal(placeText({ kind: "allow", repo: "shop", chat: "Limit logins" } as DecisionRow), "shop, Limit logins");
});

test("changed lines of a page, far ones left out", () => {
  const show = (a: string | null, b: string) => lineChanges(a, b).map((r) => ({ same: " ", add: "+", remove: "-", gap: "…" })[r.kind] + r.text);
  assert.deepEqual(show("1\n2\n3\n4\n5\n6\n7\n", "1\n2\n3\n4\nfive\n6\n7\n"), ["…", " 3", " 4", "-5", "+five", " 6", " 7"]);
  assert.deepEqual(show("a\nb\nc", "a\nx\nb\nc\ny"), [" a", "+x", " b", " c", "+y"]);
  assert.deepEqual(show(null, "new\n"), ["+new"]);
  assert.deepEqual(show("same", "same"), ["…"]);
});
