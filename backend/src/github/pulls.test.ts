import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { fakeGitHub, type FakeWorld } from "../test/fakeGitHub.ts";
import type { PullRef } from "./pullTypes.ts";

const REPO = { owner: "acme", name: "web-shop" };
const ref: PullRef = { host: "github.com", ...REPO, number: 7 };
const pull = (patch: Record<string, unknown> = {}) => ({ ...REPO, number: 7, title: "Export", author: "me", branch: "export", headSha: "s1", ...patch });

async function setup(t: TestContext, world: Partial<FakeWorld> = {}) {
  const hub = fakeGitHub(t, { accounts: [{ login: "me", repos: [REPO] }, { login: "work" }], pulls: [pull()], ...world });
  await hub.work.github.refresh();
  return { ...hub, pulls: hub.work.pulls, change: (patch: Partial<FakeWorld>) => hub.world({ ...hub.now(), ...patch }) };
}
const says = (words: RegExp) => (e: unknown) => e instanceof Error && words.test(e.message);
/** What was sent, on no command line. */
const writes = (calls: { args: string[] }[]) => calls.filter((c) => c.args.includes("-X")).length;

test("reads a pull request with its checks, and what is mine", async (t) => {
  const { pulls } = await setup(t, {
    pulls: [pull({ checks: [{ name: "Unit tests", state: "failed", required: true, runId: 5 }, { name: "Preview", state: "ok" }], blocked: true, styles: ["rebase", "squash"], review: "REVIEW_REQUIRED" }), pull({ number: 8, author: "sara", reviewers: ["me"] }), pull({ number: 9, state: "merged", mergedAt: "2026-12-20T10:00:00Z" }), pull({ number: 3, state: "merged", mergedAt: "2026-11-01T10:00:00Z" })],
  });
  const p = await pulls.get(ref);
  assert.deepEqual([p.state, p.checks, p.review, p.mergeable, p.styles, p.mayMerge], ["open", "failed", "needed", "no", ["rebase", "squash"], true]);
  assert.deepEqual(p.checkList.map((c) => [c.name, c.state, c.required, c.took, c.runId]), [["Unit tests", "failed", true, 38_000, 5], ["Preview", "ok", false, null, null]]);
  const mine = await pulls.mine({ host: "github.com", login: "me" }, "2026-12-01T00:00:00.000Z");
  assert.deepEqual([mine.own, mine.toReview, mine.merged].map((l) => l.map((x) => x.number)), [[7], [8], [9]]);
  assert.deepEqual(await pulls.failedLog(REPO as PullRef & typeof REPO, 5).catch(() => null), null, "a repo needs its host");
  assert.deepEqual(await pulls.failedLog(ref, 5), [{ job: "Unit tests", log: "Error: totals are wrong" }]);
  await assert.rejects(pulls.get({ ...ref, number: 99 }), says(/does not show this to me/));
});

test("comments of all kinds in order, only new ones when asked, bots marked", async (t) => {
  const c = (id: number, at: string, more = {}) => ({ id, body: `text ${id}`, user: { login: "omar", type: "User" }, created_at: at, updated_at: at, html_url: "u", ...more });
  const { pulls } = await setup(t, {
    pulls: [pull({ comments: [c(1, "2026-12-01T00:00:00Z"), c(4, "2026-12-04T00:00:00Z", { user: { login: "ci[bot]", type: "Bot" } })], lines: [c(2, "2026-12-02T00:00:00Z", { path: "a.ts", line: 4 }), c(5, "2026-12-05T00:00:00Z", { path: "a.ts", line: null, original_line: 4, in_reply_to_id: 2 })], reviews: [{ id: 3, body: "", state: "APPROVED", user: { login: "sara" }, submitted_at: "2026-12-03T00:00:00Z" }, { id: 6, body: "", state: "COMMENTED", user: { login: "sara" }, submitted_at: "2026-12-06T00:00:00Z" }] })],
  });
  const all = await pulls.comments(ref);
  assert.deepEqual(all.map((x) => [x.id, x.bot, x.verdict, x.replyTo]), [["talk:1", false, null, null], ["line:2", false, null, null], ["review:3", false, "approved", null], ["talk:4", true, null, null], ["line:5", false, null, "line:2"]]);
  assert.deepEqual((await pulls.comments(ref, "2026-12-04T00:00:00Z")).map((x) => x.id), ["talk:4", "line:5"]);
});

test("an answer goes out once: clicked twice, and when its confirmation got lost", async (t) => {
  const { pulls, now, change, calls, newWork } = await setup(t);
  const one = { text: "Yes, it does; `$HOME`", to: null, commandId: "c1" };
  const [a, b] = await Promise.all([pulls.reply(ref, one), pulls.reply(ref, one)]);
  assert.equal(a.id, b.id);
  assert.equal((await pulls.reply(ref, one)).id, a.id);
  assert.equal(writes(calls()), 1);
  assert.equal(calls().some((c) => c.args.join(" ").includes("it does")), false, "the text is on no command line");

  change({ cut: true });
  await assert.rejects(pulls.reply(ref, { ...one, text: "Second", commandId: "c2" }), says(/can't be reached/));
  const again = newWork(); // as after a restart
  assert.equal((await again.pulls.reply(ref, { ...one, text: "Second", commandId: "c2" })).text, "Second");
  assert.equal((now().pulls![0]!.comments as unknown[]).length, 2, "found on GitHub, not sent again");

  await pulls.reply(ref, { text: "On the line", to: { id: "line:5", kind: "line", replyTo: "line:2" }, commandId: "c3" });
  assert.equal((now().pulls![0]!.lines as { in_reply_to_id: number }[])[0]!.in_reply_to_id, 2);
  await assert.rejects(pulls.reply(ref, { text: " ", to: null, commandId: "c4" }), says(/Write something/));
});

test("opens one pull request per branch, and says why not", async (t) => {
  const { pulls, change, now } = await setup(t, { pulls: [] });
  const wanted = { branch: "-odd", base: "main", title: "Export", text: "why", draft: false };
  assert.deepEqual(await pulls.create(ref, wanted, "n1"), { ...ref, number: 1, existed: false });
  assert.deepEqual(await pulls.create(ref, wanted, "n2"), { ...ref, number: 1, existed: true });
  assert.deepEqual(await pulls.findOpen(ref, "-odd"), { ...ref, number: 1 });
  assert.equal(await pulls.findOpen(ref, "other"), null);
  change({ cut: true });
  await assert.rejects(pulls.create(ref, { ...wanted, branch: "b" }, "n3"));
  assert.deepEqual(await pulls.create(ref, { ...wanted, branch: "b" }, "n3"), { ...ref, number: 2, existed: false });
  assert.equal(now().pulls!.length, 2);
  change({ refuse: [{ call: "POST repos/acme/web-shop/pulls", say: "gh: Validation Failed (HTTP 422)", body: { errors: [{ message: "No commits between main and c" }] } }] });
  await assert.rejects(pulls.create(ref, { ...wanted, branch: "c" }, "n4"), says(/nothing in this branch that main/));
});

test("merges what the user saw, and explains a no", async (t) => {
  const { pulls, change } = await setup(t);
  const go = (patch: Record<string, unknown> | null, more = {}) => {
    if (patch) change({ pulls: [pull(patch)] });
    return pulls.merge(ref, { style: "squash", headSha: "s1", commandId: crypto.randomUUID(), ...more });
  };
  await assert.rejects(go({ headSha: "s2" }), says(/Something new was pushed/));
  await assert.rejects(go({ blocked: true }), says(/approve it first/));
  await assert.rejects(go({ styles: ["squash"] }, { style: "merge" }), says(/this way of merging/));
  await assert.rejects(go({ headSha: "s2", state: "closed" }), says(/was closed/));
  await assert.rejects(go({ mergeable: "CONFLICTING", blocked: true }), says(/changes the same lines as main/));
  assert.deepEqual(await go({ headSha: "s2", state: "merged" }), { sha: null }, "merged on GitHub meanwhile");
  change({ pulls: [pull()], cut: true });
  await assert.rejects(go(null, { commandId: "m1" }), says(/can't be reached/));
  assert.deepEqual(await go(null, { commandId: "m1" }), { sha: null });
});

test("sends a review with its comments, runs a failed check again", async (t) => {
  const { pulls, now, change } = await setup(t, { pulls: [pull({ author: "sara", checks: [{ name: "Tests", state: "failed", runId: 5 }] })] });
  await pulls.review(ref, { verdict: "changes", text: "One thing", comments: [{ path: "a.ts", line: 3, text: "Why?" }], headSha: "s1", commandId: "r1" });
  await pulls.review(ref, { verdict: "changes", text: "One thing", comments: [], headSha: "s1", commandId: "r1" });
  assert.deepEqual((now().pulls![0]!.reviews as { state: string; sent: unknown }[]).map((r) => [r.state, r.sent]), [["CHANGES_REQUESTED", [{ path: "a.ts", line: 3, side: "RIGHT", body: "Why?" }]]]);
  await pulls.rerun(ref, 5, "k1");
  assert.equal((await pulls.get(ref)).checks, "running");
  change({ refuse: [{ call: "POST", say: "gh: Unprocessable (HTTP 422)", body: { errors: ["Can not approve your own pull request"] } }] });
  await assert.rejects(pulls.review(ref, { verdict: "approve", text: "", comments: [], headSha: "s1", commandId: "r2" }), says(/your own pull request/));
});

test("another account helps out; a pause, an ended sign-in and no internet are told apart", async (t) => {
  const { pulls, change, now } = await setup(t, { accounts: [{ login: "a-first", fail: "gh: Not Found (HTTP 404)" }, { login: "me" }] });
  assert.equal((await pulls.get(ref)).title, "Export");
  const fail = async (text: string, words: RegExp) => {
    change({ accounts: now().accounts.map((a) => ({ ...a, fail: text })) });
    await assert.rejects(pulls.get(ref), says(words));
  };
  await fail("gh: API rate limit exceeded for user (HTTP 403)", /wants a pause/);
  await fail("gh: Bad credentials (HTTP 401)", /sign-in of a-first ended/);
  await fail("error connecting to api.github.com", /can't be reached/);
});
