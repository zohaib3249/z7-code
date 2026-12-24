import { test } from "node:test";
import assert from "node:assert/strict";
import type { CopyRow, CopyStay } from "../../../shared/protocol.ts";
import { byRepo, isSafe, leftText, namesText, removalText, totalOf } from "./copies.ts";

const row = (stays: CopyStay[], more: Partial<CopyRow> = {}): CopyRow => ({ path: "/c/a", projectId: "p", repo: "shop", branch: "a", chats: [{ id: "t", title: "A", archived: false }], lastUsed: null, bytes: null, shares: false, gone: false, stays, busy: false, seen: "", ...more });

test("a copy with nothing to lose is removed without a question; unsent commits stay in the branch, so they are no loss", () => {
  assert.deepEqual([isSafe(row([])), removalText(row([]))], [true, null]);
  assert.deepEqual([isSafe(row([{ what: "commits", count: 2 }])), removalText(row([{ what: "commits", count: 2 }]))], [false, null]);
});

test("deleting a chat names what is only in its folder", () => {
  const own = { count: 0, files: [] };
  assert.equal(leftText({ files: 0, commits: 0, own }), null);
  assert.equal(leftText({ files: 0, commits: 0, own: { count: 1, files: [".env"] } }), ".env");
  assert.equal(leftText({ files: 1, commits: 2, own: { count: 2, files: [".env", "data/"] } }), "1 changed file, 2 commits, and .env and data/");
});

test("the question names exactly what is lost, what is closed and what stays", () => {
  const asked = removalText(row([{ what: "changes", count: 3, files: ["a.ts", "b.ts"] }, { what: "commits", count: 1 }, { what: "own", count: 1, files: [".env"] }, { what: "terminal" }]))!;
  assert.equal(asked.lost, "This deletes for good: changes in 3 files that are not committed (a.ts, b.ts and 1 more); .env, which is only in this copy and in no commit.");
  assert.equal(asked.rest, "It closes its terminals. The 1 commit that is only on this computer stays in the branch. The branch and its chat stay; the copy is made again when you write there.");
  assert.deepEqual(removalText(row([{ what: "preview" }], { chats: [] })), { lost: null, rest: "It closes its page. The branch stays." });
  assert.equal(namesText({ files: ["a", "b"], count: 2 }), "a and b");
});

test("by repo, the biggest first; the total counts what is measured", () => {
  const all = [row([], { bytes: 5 }), row([], { path: "/c/b", bytes: 9 }), row([], { projectId: "q", repo: "api" })];
  assert.deepEqual(byRepo(all).map((r) => [r.repo, r.copies.map((c) => c.bytes)]), [["api", [null]], ["shop", [9, 5]]]);
  assert.deepEqual([totalOf(all), totalOf([row([])]), totalOf([])], [14, null, 0]);
});
