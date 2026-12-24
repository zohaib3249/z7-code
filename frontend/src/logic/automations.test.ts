import assert from "node:assert/strict";
import { test } from "node:test";
import type { AutomationFields, Connected } from "../../../shared/protocol.ts";
import { firstRow, isOpen, missing, newTrigger, nextText, pathText, repoLabel, runHref, timeText, toggled, whenText } from "./automations.ts";
import { readRoute, ticketHref, watchedHref } from "./route.ts";

const repo = { host: "github.com", owner: "acme", name: "web" };
const f: AutomationFields = { title: "T", what: "W", agent: "coder", repo: null, stop: "push", trigger: { kind: "check" }, opensPull: false };

test("when it starts, in words", () => {
  assert.equal(whenText({ kind: "time", days: [0, 1], at: "09:00" }), "Every Monday and Sunday at 09:00");
  assert.equal(whenText({ kind: "time", days: [1, 2, 3, 4, 5], at: "09:00" }), "Every weekday at 09:00");
  assert.equal(whenText({ kind: "time", days: [0, 1, 2, 3, 4, 5, 6], at: "18:30" }), "Every day at 18:30");
  assert.equal(whenText({ kind: "waiting", days: 1 }), "My pull request waits 1 day");
  assert.equal(whenText({ kind: "label", label: "bug" }), "A ticket of mine gets the label “bug”");
});

test("what is missing is said before it is sent", () => {
  assert.equal(missing(f), null);
  assert.match(missing({ ...f, title: " " })!, /name/);
  assert.match(missing({ ...f, trigger: newTrigger("label") })!, /label/);
  assert.match(missing({ ...f, trigger: newTrigger("time") })!, /repo/);
  assert.equal(missing({ ...f, trigger: newTrigger("time"), repo }), null);
  assert.equal(missing({ ...f, trigger: newTrigger("time"), agent: null }), null, "a reminder needs no repo");
  assert.match(missing({ ...f, trigger: { kind: "time", days: [], at: "09:00" }, repo })!, /day/);
  assert.match(missing({ ...f, trigger: { kind: "waiting", days: 0 } })!, /1 to 60/);
});

test("times, places and links", () => {
  const now = new Date(2026, 11, 22, 12);
  assert.equal(timeText(new Date(2026, 11, 22, 10, 12).toISOString(), now), "Today at 10:12");
  assert.equal(timeText(new Date(2026, 11, 21, 10).toISOString(), now), "Yesterday");
  assert.equal(nextText(new Date(2026, 11, 23, 9).toISOString(), now), "Next: tomorrow at 09:00");
  assert.equal(nextText(new Date(2026, 11, 28, 9).toISOString(), now), "Next: Monday at 09:00");
  assert.equal(repoLabel(repo, [repo, { ...repo, owner: "me" }]), "acme/web");
  assert.equal(repoLabel(repo, [repo]), "web");
  assert.equal(runHref({ decisionId: "d", href: "/x", threadId: "t" }), "/inbox/d");
  assert.equal(runHref({ decisionId: null, href: null, threadId: "t" }), "/chat/t");
  assert.equal(runHref({ decisionId: null, href: null, threadId: null }), null);
});

test("the first one shown is one that waits for the user", () => {
  const row = (key: string, tone: "ask" | "quiet") => ({ key, kind: "pull" as const, title: key, number: "1", repo, account: "me", url: "", state: { text: "", tone }, review: null });
  const c: Connected = { jira: { state: "none", tickets: [], problem: null, boards: [], noBoards: null, placing: false }, opened: [], github: [{ host: "github.com", login: "me", problem: null, repos: [{ repo, open: 2, pulls: [row("a", "quiet"), row("b", "ask")] }] }], needYou: 1, readAt: null, reading: false };
  assert.equal(firstRow(c)!.key, "b");
  assert.equal(pathText(firstRow(c)!), "GitHub / me / web");
  assert.equal(firstRow({ ...c, github: [] }), null);
  assert.equal(firstRow({ ...c, github: [], opened: [{ ...row("c", "ask"), review: "ready" }] }), null, "a review fills the page, so it is only opened by a click");
});

test("what was folded or opened stays so, also when it would now be the other way by itself", () => {
  const none = new Set<string>();
  const opened = toggled(none, "b", false);
  assert.deepEqual([isOpen(none, "b"), isOpen(none, "b", false), isOpen(opened, "b", false), isOpen(opened, "b", true)], [true, false, true, true]);
  const shut = toggled(opened, "b", true);
  assert.deepEqual([isOpen(shut, "b", true), isOpen(shut, "b", false)], [false, false]);
});

test("addresses: a ticket, a pull request, and those from before, in capitals or not", () => {
  const pull = "pull:github.com/acme/web#9";
  assert.deepEqual(readRoute(ticketHref("a-1")), { page: "automations", rest: ["ticket:A-1"] });
  assert.deepEqual(readRoute("/jira/a-1"), { page: "automations", rest: ["ticket:A-1"] });
  assert.deepEqual(readRoute("/jira"), { page: "automations", rest: [] });
  assert.deepEqual(readRoute("/reviews"), { page: "automations", rest: [] });
  assert.deepEqual(readRoute(`/reviews/${encodeURIComponent("pull:GitHub.com/Acme/Web#9")}`), { page: "automations", rest: [pull] });
  assert.deepEqual(readRoute(watchedHref(pull)), { page: "automations", rest: [pull] });
});
