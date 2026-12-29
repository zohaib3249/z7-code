import { test } from "node:test";
import assert from "node:assert/strict";
import type { DecisionRow } from "../../../shared/protocol.ts";
import { lineChanges, titleFor, waited } from "./inbox.ts";

test("how long it waits", () => {
  const now = Date.parse("2026-12-22T12:00:00Z");
  const ago = (min: number) => waited(new Date(now - min * 60_000).toISOString(), now);
  assert.deepEqual([0, 20, 120, 1500, 6000].map(ago), ["Now", "20 min", "2 h", "Yesterday", "4 days"]);
});

test("a ticket that waits overnight becomes overdue", () => {
  const ticket = { kind: "ticket", title: "Due today: Export", repo: null, chat: null, details: { key: "APP-1", title: "Export", due: "2026-12-22", repo: null } } as unknown as DecisionRow;
  assert.equal(titleFor(ticket, new Date(2026, 11, 22, 9).getTime()), "Due today: Export");
  assert.equal(titleFor(ticket, new Date(2026, 11, 23, 9).getTime()), "Overdue: Export");
});

test("changed lines of a page, far ones left out", () => {
  const show = (a: string | null, b: string) => lineChanges(a, b).map((r) => ({ same: " ", add: "+", remove: "-", gap: "…" })[r.kind] + r.text);
  assert.deepEqual(show("1\n2\n3\n4\n5\n6\n7\n", "1\n2\n3\n4\nfive\n6\n7\n"), ["…", " 3", " 4", "-5", "+five", " 6", " 7"]);
  assert.deepEqual(show("a\nb\nc", "a\nx\nb\nc\ny"), [" a", "+x", " b", " c", "+y"]);
  assert.deepEqual(show(null, "new\n"), ["+new"]);
  assert.deepEqual(show("same", "same"), ["…"]);
});
