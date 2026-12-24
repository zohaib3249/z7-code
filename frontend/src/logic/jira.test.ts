import assert from "node:assert/strict";
import { test } from "node:test";
import type { JiraComment, JiraTicket, WatchedEvent, WatchedRow } from "../../../shared/protocol.ts";
import { boardGroups, dueText, fits, othersOf, storyOf } from "./jira.ts";
import { newChatHref } from "./route.ts";

const row = (number: string, tone: "ask" | "quiet" = "quiet"): WatchedRow => ({ key: `ticket:${number}`, kind: "ticket", title: number, number, repo: null, account: null, url: "", state: { text: "To do", tone }, review: null });
const ticket = (key: string, more: Partial<JiraTicket> = {}): JiraTicket => ({ key, title: `Title of ${key}`, status: "To do", type: "Bug", assignee: "Ann Lee", phase: "todo", labels: ["api"], url: "", updatedAt: "", assignedToMe: false, due: null, ...more });
const board = (id: number, name: string, mine: string[] | null) => ({ id, name, project: `P${id}`, mine });

test("each ticket under its boards: on two it stands in both, what needs the user comes first and counts on its board", () => {
  const { boards, rest, restTitle } = boardGroups({ placing: false, tickets: [row("A-1"), row("A-2", "ask"), row("A-3")], boards: [board(1, "Alpha", []), board(2, "Beta", ["A-1"]), board(3, "Zeta", ["A-1", "A-2", "A-9"])] });
  assert.deepEqual(boards.map((b) => [b.name, b.needs, b.mine!.map((t) => t.number).join(" ")]), [["Zeta", 1, "A-2 A-1"], ["Beta", 0, "A-1"], ["Alpha", 0, ""]]);
  assert.deepEqual([rest.map((t) => t.number), restTitle], [["A-3"], "Not on a board"]);
});

test("a ticket is only said to be on no board when every board was looked at; without boards all are left over", () => {
  const some = { tickets: [row("A-1")], boards: [board(1, "Alpha", []), board(2, "Alpha", null)] };
  assert.equal(boardGroups({ ...some, placing: true }).restTitle, "Looking for their board…");
  assert.equal(boardGroups({ ...some, placing: false }).restTitle, "Board not known");
  assert.deepEqual(boardGroups({ ...some, placing: true }).boards.map((b) => [b.project, b.mine]), [["P1", []], ["P2", null]], "same name: the project tells them apart");
  assert.deepEqual(boardGroups({ tickets: [row("A-1")], boards: [], placing: false }).rest.length, 1);
});

test("the others of a board: none twice, finished ones last, each with who has it", () => {
  const rows = othersOf([ticket("A-1"), ticket("A-2", { phase: "done", status: "Done" }), ticket("A-3", { assignee: null }), ticket("A-4", { assignedToMe: true })], [row("A-1")]);
  assert.deepEqual(rows.map((r) => [r.number, r.state.text]), [["A-3", "To do, nobody yet"], ["A-4", "To do, yours"], ["A-2", "Done, Ann Lee"]]);
});

test("a comment stands once, in its place by time, and is gone when it was deleted in Jira", () => {
  const event = (key: string, at: string): WatchedEvent => ({ key, who: "Ann", text: key, at, tone: "person", url: null });
  const comment = (id: string, at: string): JiraComment => ({ id, author: "Ann", mine: false, bot: false, mentionsMe: false, text: `c${id}`, at, editedAt: null });
  const story = storyOf([event("assigned:A-1:1", "2026-12-20T10:00:00.000Z"), event("jira:1", "2026-12-20T11:00:00.000Z"), event("jira:2", "2026-12-20T12:00:00.000Z"), event("run", "2026-12-20T13:00:00.000Z")], [comment("1", "2026-12-20T12:00:00.000+0100"), comment("3", "2026-12-20T15:30:00.000+0100")], "https://x");
  assert.deepEqual(story.map((e) => e.text), ["assigned:A-1:1", "c1", "run", "c3"]);
});

test("search and due days", () => {
  assert.ok(fits(ticket("A-1"), "ann api a-1"));
  assert.ok(!fits(ticket("A-1"), "bob"));
  const now = new Date("2026-12-22T09:00").getTime();
  assert.deepEqual(dueText({ due: "2026-12-20", phase: "todo" }, now), { text: "Late since 20 Dec", late: true });
  assert.equal(dueText({ due: "2026-12-22", phase: "todo" }, now)!.text, "Due today");
  assert.equal(dueText({ due: "2026-12-20", phase: "done" }, now), null);
});

test("a new chat with a ticket", () => {
  assert.equal(newChatHref("p", null, "A-1"), "/new/p?ticket=A-1");
  assert.equal(newChatHref("p", "b/x", "A-1"), "/new/p?branch=b%2Fx&ticket=A-1");
});
