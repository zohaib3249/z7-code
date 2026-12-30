import { test } from "node:test";
import assert from "node:assert/strict";
import { pullState } from "../../../shared/states.ts";
import type { InnerPull, Pull, PullCheck, PullTalk, RepoPulls } from "../../../shared/team.ts";
import { answered, askWords, careful, groupsOf, inOrder, isSeveral, inTheWay, pullPlaceText, readable, readPullPlace, revisionText, talks, tookText } from "./pull.ts";

const check = (name: string, state: PullCheck["state"], required = false): PullCheck => ({ name, state, required, took: null, url: null, runId: 1 });
const pull = (more: Partial<Pull> = {}) => ({ draft: false, mayMerge: true, mergeable: "yes", styles: ["squash"], base: "main", review: null, checkList: [], ...more }) as unknown as Pull;

test("times read like a person says them", () => {
  assert.deepEqual([null, 38_000, 60_000, 72_000, 3_900_000].map(tookText), ["", "38 s", "1 min", "1 min 12 s", "1 h 5 min"]);
});

test("what is in the way of a merge is said, the first reason first", () => {
  assert.equal(inTheWay(pull()), null);
  assert.match(inTheWay(pull({ draft: true, mergeable: "no" }))!.text, /draft/);
  assert.match(inTheWay(pull({ mayMerge: false }))!.text, /may not merge/);
  assert.equal(inTheWay(pull({ mergeable: "conflict" }))!.task, "main");
  assert.match(inTheWay(pull({ mergeable: "no", checkList: [check("Lint", "failed"), check("Tests", "failed", true)] }))!.text, /needs Tests to pass/);
  assert.match(inTheWay(pull({ mergeable: "no", review: "needed" }))!.text, /has to approve/);
  assert.match(inTheWay(pull({ styles: [] }))!.text, /no way of merging/);
});

test("the state in a word; a comment counts as answered once the user wrote below", () => {
  const said = (more: Partial<Pull>) => pullState(pull({ state: "open", checks: null, ...more })).words;
  assert.deepEqual([said({}), said({ state: "merged" }), said({ draft: true }), said({ mergeable: "conflict", checks: "failed" }), said({ checks: "running" }), said({ mergeable: "checking" })], ["Ready to merge", "Merged", "Draft", "Conflict", "Checks running", "Open"]);
  const c = (id: string, at: string, more: Partial<PullTalk> = {}) => ({ id, at, kind: "talk", mine: false, ...more }) as PullTalk;
  const [asked, mine, later, line] = [c("1", "1"), c("2", "2", { mine: true }), c("3", "3"), c("4", "1", { kind: "line" })];
  assert.deepEqual([asked, later, line].map((x) => answered([x], [asked, mine, later, line])), [true, false, false]);
});

test("a merge that leaves something out is asked again", () => {
  const here = { commits: 3, toPush: ["a"], more: 0, unsaved: 2, others: { count: 0, by: [] }, conflict: false, own: [] };
  assert.deepEqual(careful({ here, pull: pull({ checkList: [check("Lint", "failed"), check("Build", "running")] }) }), ["1 commit of this chat is not on GitHub, so it is not merged.", "2 changed files are in no commit, so they are not merged.", "Lint failed.", "Build is not finished."]);
  assert.deepEqual(careful({ here: null, pull: pull() }), []);
});

test("comments: answers stand under their line, hidden notes of programs are left out", () => {
  const c = (id: string, replyTo: string | null = null) => ({ id, replyTo }) as PullTalk;
  assert.deepEqual(talks([c("line:1"), c("talk:2"), c("line:3", "line:1"), c("line:4", "line:9")]).map((t) => t.map((x) => x.id)), [["line:1", "line:3"], ["talk:2"], ["line:4"]]);
  assert.equal(readable("<!-- bot:1 --><details><summary>Size</summary> +2 kB</details>"), "Size  +2 kB");
  assert.deepEqual(inOrder([check("a", "ok"), check("b", "failed"), check("c", "running")]).map((x) => x.name), ["b", "c", "a"]);
});

test("what the tab shows is kept in the address, and nonsense there shows the chat's own", () => {
  for (const text of ["all", "new", "new/feature/week", "23", "23/files", "23/commits/abc", "revisions/3", "commits"]) assert.equal(pullPlaceText(readPullPlace(text)), text);
  assert.deepEqual(readPullPlace("new/feature/week"), { at: "new", branch: "feature/week" });
  assert.equal(pullPlaceText(readPullPlace(null)), null);
  assert.deepEqual(readPullPlace(null), { at: "start" }, "all open ones");
  assert.deepEqual(readPullPlace("chat"), { at: "one", number: null, section: "overview", item: null });
  for (const text of ["", "x", "-1", "0", "files/x"]) assert.equal((readPullPlace(text) as { number: unknown }).number, null);
});

test("a revision says what happened, a question names only numbers", () => {
  const r = { n: 2, from: "a", to: "b", at: "", by: "p", forced: false, commits: [{ sha: "b", subject: "x" }] };
  assert.deepEqual([revisionText({ ...r, n: 1 }), revisionText(r), revisionText({ ...r, forced: true, commits: null }), revisionText({ ...r, commits: null })], ["Opened with 1 commit", "Added 1 commit", "Replaced the commits from before", "Added commits"]);
  assert.match(revisionText({ ...r, to: null }), /no longer says/);
  assert.match(askWords("problems", 23, { commit: "0123456789" }), /commit 0123456 of pull request 23/);
  assert.match(askWords("own", 23, { from: "a", to: "b" }, 4), /^About revision 4 of pull request 23.*: $/);
});

test("the start shows all open pull requests of every repo, and what this chat has in none", () => {
  const list = (name: string, ...numbers: number[]) => ({ repo: { host: "github.com", owner: "acme", name }, main: "main", open: numbers.map((number) => ({ number })), more: 0, mayPush: true, branches: [], moreBranches: 0, problem: null }) as unknown as RepoPulls;
  const repo = (path: string, commits: number, pull: InnerPull["pull"], can = true): InnerPull => ({ path, can, commits, unsaved: 0, pull });
  const repos = [repo("", 0, null), repo("be", 2, { number: 88, state: "merged" }), repo("fe", 1, { number: 95, state: "open" }), repo("docs", 3, null, false)];
  const groups = groupsOf(repos, { "": list("shop"), be: list("shop-be", 87, 86), fe: list("shop-fe", 94, 95), docs: list("docs", 1) });
  assert.deepEqual(groups.map((g) => [g.name, g.own?.pull?.number ?? null, g.open.map((p) => p.number)]), [["shop", null, []], ["shop-be", 88, [87, 86]], ["shop-fe", null, [94, 95]]]);
  assert.equal(isSeveral(groups), true);
  assert.equal(isSeveral(groupsOf([repo("", 1, { number: 5, state: "open" })], { "": list("shop", 5) })), false, "only its own: shown at once");
  assert.deepEqual(groupsOf([repo("", 4, null)], { "": list("shop", 5) })[0]!.own?.commits, 4, "still to be made");
  assert.deepEqual(groupsOf(repos, {}), []);
});
