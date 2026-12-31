import { test } from "node:test";
import assert from "node:assert/strict";
import type { FeedRow } from "../../../shared/protocol.ts";
import { afterRow, countOf, drawn, groupsOf, inboxHref, readInbox, readShow } from "./feed.ts";

const NOW = new Date(2026, 11, 29, 15).getTime();
const row = (key: string, hoursAgo: number, more: Partial<FeedRow> = {}): FeedRow => ({ key, from: "github", title: key, place: "", who: null, text: "", at: new Date(NOW - hoursAgo * 3600_000).toISOString(), named: false, needs: false, decisionId: null, watched: true, url: null, unread: false, archived: false, ...more });
const all = [row("a", 1), row("b", 16, { named: true, unread: true }), row("c", 40), row("d", 24 * 5, { needs: true }), row("e", 24 * 6), row("f", 24 * 8), row("g", 2, { archived: true, named: true })];
const seen = (show: Parameters<typeof groupsOf>[1]) => groupsOf(all, show, NOW).map((g) => [g.id, g.rows.map((r) => r.key).join("")]);

test("what waits is on top, the rest under its day, what was put away stands apart", () => {
  assert.deepEqual(seen("all"), [["needs", "d"], ["today", "a"], ["yesterday", "b"], ["week", "ce"], ["older", "f"]].map(([id, k]) => [id, k]));
  assert.deepEqual(seen("needs"), [["week", "d"]]);
  assert.deepEqual(seen("named"), [["yesterday", "b"]]);
  assert.deepEqual(seen("archived"), [["today", "g"]]);
  assert.deepEqual([countOf(all, "needs"), countOf(all, "named")], [1, 1]);
});

test("only so many are drawn, but always the one that is open", () => {
  const rows = Array.from({ length: 120 }, (_, i) => row(`r${i}`, 1));
  assert.deepEqual([drawn(rows, 50, null).length, drawn(rows, 50, "r3").length, drawn(rows, 50, "r90").length, drawn(rows, 50, "elsewhere").length], [50, 50, 91, 50]);
});

test("the next one after this; the last one goes back to the one before", () => {
  const groups = groupsOf(all, "all", NOW);
  assert.equal(afterRow(groups, "a")!.key, "b");
  assert.equal(afterRow(groups, "f")!.key, "e");
  assert.equal(afterRow([], "f"), null);
});

test("the address keeps what is shown", () => {
  assert.equal(inboxHref("ticket:APP-1", "named"), "/inbox/ticket%3AAPP-1?show=named");
  assert.equal(inboxHref(null), "/inbox");
  assert.equal(readShow("?show=named"), "named");
  assert.equal(readShow("?show=x"), "all");
  const news = (key: string) => key === "ticket:APP-1";
  assert.deepEqual([readInbox(["ticket:APP-1"], "", news).show, readInbox(["ticket:APP-2"], "", news).show, readInbox(["pull:h/a/b#1"], "", news).show, readInbox(["pull:h/a/b#1"], "?show=named", news).show, readInbox(["9f3"], "", news).show], ["all", "tickets", "pulls", "named", "all"], "what is no news is in the list of its kind");
  assert.deepEqual([readInbox(["tickets"], "", news), readInbox([], "?show=pulls", news)], [{ show: "tickets", picked: null }, { show: "pulls", picked: null }]);
});
