import { test } from "node:test";
import assert from "node:assert/strict";
import type { ClaudeSessionLine, Run } from "../../../shared/protocol.ts";
import { bringingText, byPlace, sessionsWith, sessionText, terminalCommand, untilText } from "./claudeSessions.ts";
import { timeline } from "./timeline.ts";

const now = Date.parse("2026-12-23T12:00:00Z");
const line = (more: Partial<ClaudeSessionLine> = {}): ClaudeSessionLine => ({ id: "s", title: "Fix the login", lastUsedAt: "2026-12-23T10:00:00Z", folder: "~/shop", place: "~/shop", here: true, gone: false, branch: null, messages: null, threadId: null, ...more });
const run = (id: string, source: Run["source"]) => ({ id, source, status: "completed", requestedAt: "2026-12-21T14:00:00", completedAt: "2026-12-21T14:02:00", userItemId: `${id}u`, usage: null }) as unknown as Run;

test("a session says where it ran, when it was used last and how long it is", () => {
  assert.equal(sessionText(line({ messages: 14, branch: "fix", folder: "~/shop/api" }), now, "~/shop"), "2 h ago, 14 messages, on fix, in api");
  assert.equal(sessionText(line({ messages: 14, folder: "~/old/shop" }), now, "~/shop"), "Ran in ~/old/shop, 2 h ago, 14 messages");
  assert.equal(sessionText(line({ lastUsedAt: "2026-11-02T10:00:00Z", messages: 1, gone: true, folder: "~/shop-2" }), now, "~/shop"), "Ran in ~/shop-2, 2 Nov, its folder is gone, 1 message");
  assert.equal(sessionText(line({ lastUsedAt: "2025-11-02T10:00:00Z" }), now, "~/shop"), "2 Nov 2025");
});

test("by folder, the one used last first, each with where its chats go", () => {
  const all = [line({ id: "a", place: "~/b" }), line({ id: "b" }), line({ id: "c", place: "~/b" })];
  const groups = byPlace(all, [{ folder: "~/shop", repo: "shop", goes: "repo" }, { folder: "~/b", repo: null, goes: "new" }]);
  assert.deepEqual(groups.map((g) => [g.folder, g.goes, g.sessions.map((s) => s.id)]), [["~/b", "new", ["a", "c"]], ["~/shop", "repo", ["b"]]]);
});

test("how far it is, and how it ended", () => {
  const b = { total: 12, done: 5, failed: [], running: true, stopped: false };
  assert.equal(bringingText(b), "Bringing in 12 sessions: 5 done");
  assert.equal(bringingText({ ...b, running: false, stopped: true }), "5 sessions are in the left bar now, sorted by when you last used them. You stopped before the other 7.");
  assert.equal(bringingText({ ...b, total: 2, done: 1, running: false, failed: [{ id: "x", title: "X", why: "No" }] }), "1 session is in the left bar now, sorted by when you last used it. 1 session could not be brought in:");
});

test("search looks at title, branch and folder", () => {
  const all = [line(), line({ id: "b", title: "Export", branch: "login-page" }), line({ id: "c", title: "Other" })];
  assert.deepEqual(sessionsWith(all, " LOGIN ").map((s) => s.id), ["s", "b"]);
  assert.deepEqual(sessionsWith(all, "page export").map((s) => s.id), ["b"]);
  assert.equal(sessionsWith(all, "").length, 3);
});

test("the command for the terminal goes to the chat's folder, whatever that is called", () => {
  const thread = { claudeSessionId: "id-1", claudeSessionReady: true, worktreePath: "/w/it's here" };
  assert.equal(terminalCommand(thread), "cd '/w/it'\\''s here' && claude --resume id-1");
  assert.equal(terminalCommand({ ...thread, claudeSessionReady: false }), null);
  assert.equal(terminalCommand({ ...thread, worktreePath: null }), null);
});

test("the line under what was not written here stands once per part", () => {
  const runs = [run("a", "terminal"), run("b", "terminal"), run("c", "user"), run("d", "terminal")];
  assert.deepEqual(runs.map((r) => untilText(runs, r)?.replace(/ until .*? (\d\d:\d\d)$/, " $1") ?? null), [null, "From Claude, 14:02", null, "From the terminal, 14:02"]);
  const items = runs.map((r, i) => ({ id: r.userItemId, runId: r.id, type: "user_message", text: r.id, position: i, status: "completed", parentItemId: null, nativeId: null, payload: {} })) as never;
  assert.deepEqual(timeline(items, runs).map((r) => r.kind), ["user", "user", "until", "user", "user", "until"]);
});
