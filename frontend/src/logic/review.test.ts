import { test } from "node:test";
import assert from "node:assert/strict";
import type { Review, ReviewFile, ReviewLine } from "../../../shared/protocol.ts";
import { between, changedOf, commitsOf, committedText, doneText, forAll, groups, markNext, progress, shownFile, shownOf, total } from "./review.ts";

const file = (path: string, patch: Partial<ReviewFile> = {}): ReviewFile => ({ path, from: null, kind: "changed", additions: 1, deletions: 0, binary: false, secret: false, clash: false, version: path, ...patch });
const files = (names: string) => names.split("").map((n) => file(n));

test("a file accepted in part is not done yet", () => {
  assert.equal(progress({ open: files("abc"), accepted: [] }).words, "3 files to review");
  assert.deepEqual(progress({ open: files("abc"), accepted: files("cde") }), { done: 2, all: 5, words: "2 of 5 files accepted" });
  assert.equal(progress({ open: [], accepted: files("cde") }).words, "All 3 files are accepted");
  assert.equal(progress({ open: [], accepted: files("c") }).words, "The file is accepted");
});

test("an accepted file makes room for the next one, the last one for the one before", () => {
  const at = (open: string, accepted: string, picked: Parameters<typeof shownFile>[1], was = 0) => {
    const r = shownFile({ open: files(open), accepted: files(accepted) }, picked, was);
    return r && `${r.accepted ? "accepted" : "open"} ${r.path}`;
  };
  assert.equal(at("abc", "", null), "open a");
  assert.equal(at("acd", "b", { accepted: false, path: "b" }, 1), "open c");
  assert.equal(at("ab", "c", { accepted: false, path: "c" }, 2), "open b");
  assert.equal(at("ab", "bc", { accepted: true, path: "c" }), "accepted c");
  assert.equal(at("ab", "", { accepted: true, path: "c" }), "open a", "taken back");
  assert.equal(at("", "abc", { accepted: false, path: "c" }, 2), null);
});

test("marked lines: a range both ways, and only the different ones count", () => {
  const line = (at: number, block: number | null): ReviewLine => ({ kind: block === null ? "same" : "add", old: 1, now: 1, text: "", at, block });
  const lines = [line(3, null), line(4, 0), line(5, 0), line(6, null), line(-1, null), line(20, 1)];
  assert.deepEqual([...between(lines, 5, 3)], [3, 4, 5]);
  assert.deepEqual(changedOf(lines, between(lines, 5, 20)), [5, 20]);
  assert.deepEqual(groups(lines).map((g) => [g.block, g.lines.length]), [[null, 1], [0, 2], [null, 2], [1, 1]]);
});

test("“all” leaves out what the user has to look at, and says so", () => {
  const all = [file("a"), file("x/.env", { secret: true }), file("b", { clash: true })];
  assert.deepEqual(forAll(all).map((f) => f.path), ["a"]);
  assert.equal(doneText("accept", { files: 1, left: [] }), null, "what is seen needs no words");
  assert.equal(doneText("accept", { files: 1, left: [] }, all.slice(1))!.words, "1 file accepted. “.env” may hold passwords or keys, so it is left for you to decide. “b” was changed on both sides. Settle it first.");
  assert.deepEqual(doneText("reject", { files: 0, left: ["src/a.ts"] }), { words: "“a.ts” changed after it was shown, so nothing was done with it. Look once more.", bad: true });
});

const review = (open: ReviewFile[], accepted: ReviewFile[] = [], more: Partial<Review> = {}): Review => ({ head: "h", branch: "b", chatBranch: "b", more: 0, unsent: 0, going: null, inner: [], open, accepted, seen: { "": "s" }, rejected: null, ...more });

test("several repos: one line for all of them, and the next repo follows when one is done", () => {
  const repos = [{ id: "web", review: review(files("ab"), files("c")) }, { id: "api", review: null }, { id: "docs", review: review([]) }, { id: "jobs", review: review(files("xy")) }];
  assert.deepEqual(total(repos), { done: 1, all: 5, words: "5 files in 2 repos, 1 accepted" });
  assert.equal(total([repos[0]!]).words, "3 files in 1 repo, 1 accepted");
  assert.equal(total([{ id: "w", review: review([], files("ab")) }]).words, "2 files in 1 repo, all accepted");
  assert.equal(total([repos[1]!]).words, "Nothing to review");
  const at = (picked: Parameters<typeof shownOf>[1], list = repos) => {
    const r = shownOf(list, picked, 0);
    return r && `${r.repo} ${r.path}`;
  };
  assert.equal(at(null), "web a");
  assert.equal(at({ repo: "jobs", accepted: false, path: "y" }), "jobs y");
  assert.equal(at({ repo: "docs", accepted: false, path: "z" }), "jobs x", "nothing is left there, so the next repo");
  assert.equal(at({ repo: "gone", accepted: false, path: "z" }), "web a", "a repo that was disconnected");
  assert.equal(at({ repo: "docs", accepted: false, path: "z" }, repos.slice(1, 3)), null);
});

test("one commit for each repo, also for one inside another; what is in the way says why", () => {
  const inner = [{ path: "lib", head: "i", branch: "b", unsent: 2, going: null }];
  const commits = commitsOf({ id: "web", review: review([], [file("a"), file("lib/x"), file("lib/y")], { inner, seen: { "": "s", lib: "t" } }) });
  assert.deepEqual(commits.map((c) => [c.path, c.files, c.head, c.seen, c.unsent, c.not]), [["", 1, "h", "s", 0, null], ["lib", 2, "i", "t", 2, null]]);
  assert.deepEqual(commitsOf({ id: "web", review: review(files("ab")) }), [], "nothing is accepted and nothing to send");
  assert.equal(commitsOf({ id: "web", review: review([], [], { unsent: 3, chatBranch: null }) }).length, 0, "the user's own folder is not sent from here");
  assert.match(commitsOf({ id: "web", review: review([file("a", { clash: true })], files("b"), { going: "merge" }) })[0]!.not!, /Settle them first/);
  assert.match(commitsOf({ id: "web", review: review([], files("b"), { going: "rebase" }) })[0]!.not!, /not finished/);
  assert.deepEqual(commitsOf({ id: "web", review: review([], [], { going: "merge" }) }).map((c) => [c.files, c.merge, c.not]), [[0, true, null]]);
  assert.equal(committedText(["web", "api", "jobs"], []), "Committed in web, api and jobs.");
  assert.equal(committedText(["web"], ["api"]), "Committed in web. Not in api: it says there why.");
});

test("marks: Shift goes on from the first line, a finger does the same without it", () => {
  assert.deepEqual(markNext(null, 4, false, true), { from: 4, to: 4 });
  assert.deepEqual(markNext({ from: 4, to: 4 }, 9, false, true), { from: 4, to: 9 });
  assert.deepEqual(markNext({ from: 4, to: 9 }, 2, false, true), { from: 4, to: 2 }, "also upwards");
  assert.deepEqual(markNext({ from: 4, to: 4 }, 9, false, false), { from: 9, to: 9 }, "a mouse has Shift");
  assert.deepEqual(markNext({ from: 4, to: 4 }, 9, true, false), { from: 4, to: 9 });
  assert.equal(markNext({ from: 4, to: 4 }, 4, false, true), null);
  assert.equal(markNext({ from: 4, to: 4 }, 4, false, false), null);
});
