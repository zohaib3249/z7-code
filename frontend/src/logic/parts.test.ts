import { test } from "node:test";
import assert from "node:assert/strict";
import type { PartLine, Thread } from "../../../shared/protocol.ts";
import { WITHOUT_REPO } from "../../../shared/withoutRepo.ts";
import type { Pull, PullTalk, PullView } from "../../../shared/team.ts";
import { firstChats, fitting, folderState, hasGit, inMergeOrder, newComments, orderText, partAgent, placesOf, pullRow, readAgent, tooEarly, wholeMark, wholePull } from "./parts.ts";
import { repoText, reposOf, worksOf } from "./pull.ts";

const part = (threadId: string, repo: string, more: Partial<PartLine> = {}): PartLine => ({ threadId, agent: true, repo, problem: null, projectId: "p", worktreeState: "ready", branch: "orders-total", title: "Add the total", runState: "idle", badge: null, order: null, given: [], helpers: [], ...more });
const pull = (more: Partial<Pull> = {}): Pull => ({ number: 7, title: "Total", state: "open", draft: false, mayMerge: true, mergeable: "yes", styles: ["squash"], checks: "ok", checkList: [], review: "approved", base: "main", ...more }) as Pull;
const view = (p: Pull | null, more: Partial<PullView> = {}): PullView => ({ not: null, branch: "b", base: "main", here: null, pull: p, comments: [], earlier: null, problem: null, inner: [], ...more }) as PullView;
const comment = (id: string, more: Partial<PullTalk> = {}): PullTalk => ({ id, replyTo: null, kind: "line", at: id, mine: false, reply: null, work: null, ...more }) as PullTalk;
const own = { threadId: "m", repo: "web-app", branch: "main" };

test("which goes first and why, and a word before a merge that comes too early", () => {
  const places = placesOf(own, [part("a", "api-server", { order: { first: "part", why: "web-app reads it." } }), part("d", "docs", { order: { first: "main", why: "" } }), part("x", "tools")]);
  assert.deepEqual(inMergeOrder(places).map((p) => p.repo), ["api-server", "web-app", "docs", "tools"]);
  assert.deepEqual(places.map((p) => orderText(p, places)), ["After api-server", "Before web-app: web-app reads it", "After web-app", null]);
  const views = { m: view(pull()), a: view(pull()), d: view(null) };
  assert.equal(tooEarly(places[0]!, places, views), "api-server should go in first and is not merged yet: web-app reads it.");
  assert.equal(tooEarly(places[1]!, places, views), null);
  assert.equal(tooEarly(places[2]!, places, views), "web-app should go in first and is not merged yet.");
  assert.equal(tooEarly(places[0]!, places, { ...views, a: view(pull({ state: "merged" })) }), null);
  assert.deepEqual(inMergeOrder(placesOf(null, [part("a", "api-server")])).map((p) => orderText(p, [])), [null], "a chat without a repo has nothing of its own to merge");
});

test("each pull request in words, and all of them together", () => {
  assert.deepEqual(pullRow(view(pull())), { words: "Ready to merge", tone: "good", more: ["Checks passed", "Approved"], needs: true });
  assert.deepEqual(pullRow(view(pull({ checks: "running", mergeable: "no", review: "needed" }))), { words: "Checks running", tone: "busy", more: ["Needs a review"], needs: false });
  assert.deepEqual(pullRow(view(null, { here: { commits: 2, unsaved: 0 } as PullView["here"] })), { words: "No pull request yet", tone: "quiet", more: [], needs: true });
  assert.deepEqual(pullRow(view(null, { here: { commits: 0, unsaved: 3 } as PullView["here"] })).more, ["The changes are not committed yet"]);
  assert.equal(newComments({ comments: [comment("1"), comment("2", { replyTo: "1", mine: true }), comment("3"), comment("4", { work: { state: "working", text: "" } })] }), 1);
  const places = placesOf(own, [part("a", "api-server")]);
  assert.equal(wholePull(places, {}), null);
  assert.equal(wholePull(places, { m: view(pull()), a: view(pull({ state: "merged" })) })?.text, "1 of 2 merged, 1 needs you");
  assert.equal(wholePull(places, { m: view(pull({ state: "merged" })), a: view(pull({ state: "merged" })) })?.text, "All merged");
});

test("an agent of a part in the address, as many names as fit, and one mark for all of it", () => {
  const parts = [part("a", "api-server")];
  assert.deepEqual([partAgent("a", null), partAgent("a", "h1")], ["a", "a~h1"]);
  assert.deepEqual(readAgent("a~h1", parts), { part: parts[0], agent: "h1" });
  assert.deepEqual(readAgent("a", parts), { part: parts[0], agent: null });
  assert.deepEqual(readAgent("h9", parts), { part: null, agent: "h9" });
  const places = placesOf(own, [part("a", "api-server"), part("b", "tools")]);
  assert.deepEqual([0, 20, 46, 90].map((n) => fitting(places, n)), [0, 1, 2, 3]);
  const at = (runState: PartLine["runState"], badge: PartLine["badge"] = null) => ({ runState, badge });
  assert.equal(wholeMark(at("running"), [at("waiting")])?.text, "Needs you");
  assert.equal(wholeMark(at("finished"), [at("running")])?.text, "Working");
  assert.equal(wholeMark(at("finished"), [at("idle", "question")])?.text, "Question");
  assert.equal(wholeMark(at("running"), [at("failed")])?.text, "Working");
  assert.equal(wholeMark(at("finished"), [at("failed")])?.text, "Failed", "a part that failed is not hidden behind the chat's own end");
  assert.equal(wholeMark(at("finished", "ready"), [at("failed")])?.text, "Ready to merge");
});

test("a long list shows the first chats and each that needs the user, also when it is only a part that asks", () => {
  const chats = Array.from({ length: 9 }, (_, i) => ({ id: `c${i}`, runState: i === 7 ? "waiting" : "finished", badge: null }) as Thread);
  const parts = new Map([["c8", [{ chat: { id: "p", runState: "idle", badge: "question" } as Thread }]]]);
  assert.deepEqual([...firstChats(chats, parts, 6)].map((c) => c.id), ["c0", "c1", "c2", "c3", "c4", "c5", "c7", "c8"]);
});

test("repos inside the repo count: what is sent, what is merged, and what is still to send", () => {
  const repo = (path: string, more: Partial<PullView["inner"][number]> = {}) => ({ path, can: true, commits: 1, unsaved: 0, pull: null, ...more });
  const [fe, be] = [repo("fe", { pull: { number: 4, state: "merged" } }), repo("be", { unsaved: 2 })];
  const one = view(null, { inner: [be, fe, repo("tool", { commits: 0 }), repo("local", { can: false })] });
  assert.deepEqual(worksOf(one).map((r) => r.path), ["be", "fe"]);
  assert.deepEqual(reposOf(one).map(repoText), ["This repo", "be (1 commit, 2 not committed)", "fe (merged)", "tool", "local (1 commit)"]);
  assert.deepEqual(pullRow(one), { words: "1 of 2 merged", tone: "quiet", more: ["No pull request yet for be"], needs: true });
  assert.equal(pullRow(view(null, { inner: [fe] })).words, "Merged");
  assert.deepEqual(reposOf(view(null)), []);
});

test("the folder of a repo: on its way, waiting in line, failed with the reason, gone, or there", () => {
  const p = (more: Partial<PartLine>) => part("a", "api-server", more);
  const none = { state: "none" } as const;
  assert.deepEqual(folderState(p({ runState: "running", worktreeState: "none" }), none, { state: "cloning", percent: 43, problem: null }), { kind: "coming", words: "Getting it from GitHub, 43%", percent: 43 });
  assert.match(folderState(p({ runState: "queued", worktreeState: "none" }), none, { state: "waiting", percent: null, problem: null }).words!, /waits in line/);
  assert.equal(folderState(p({ worktreeState: "none" }), none, { state: "waiting", percent: null, problem: null }).kind, "empty", "nothing is on its way before the first message");
  assert.match(folderState(p({ runState: "queued", worktreeState: "none" }), none, null).words!, /waits in line/);
  assert.deepEqual(folderState(p({ worktreeState: "failed", problem: "There is no room left on this computer." }), none, null), { kind: "failed", words: "There is no room left on this computer." });
  assert.deepEqual(folderState(p({}), none, { state: "failed", percent: null, problem: { kind: "network", message: "GitHub can't be reached now." } }), { kind: "failed", words: "GitHub can't be reached now." });
  assert.equal(folderState(p({ worktreeState: "creating", runState: "running" }), none, null).kind, "coming");
  assert.equal(folderState(p({ worktreeState: "none" }), none, null).kind, "empty");
  assert.equal(folderState(p({}), { state: "missing" }, null).kind, "gone");
  assert.deepEqual(folderState(p({ runState: "running" }), { state: "ready" }, null), { kind: "ready", words: null });
  assert.match(folderState(p({ agent: false, worktreeState: "removed" }), none, null).words!, /deleted|made again/);
  assert.equal(folderState(p({ agent: false }), none, { state: "waiting", percent: null, problem: null }).kind, "coming", "one on the list is fetched at once");
  assert.deepEqual(placesOf(own, [p({}), p({ projectId: WITHOUT_REPO })]).map(hasGit), [true, true, false]);
  assert.equal(folderState(null, null, null).words, "Loading…");
  assert.equal(folderState(null, none, null).kind, "empty");
});
