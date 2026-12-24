import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { autoHome, REPO, type Answers } from "../test/autoHome.ts";
import { until } from "../test/fakeClaude.ts";
import { runGit } from "../test/fakeGitHub.ts";

const says = (words: RegExp) => (e: unknown) => e instanceof Error && words.test(e.message);
let n = 0;
const id = () => `click-${++n}`;

/** A chat with a branch of its own and one commit in it, or on a branch that has a pull request. */
async function chat(t: TestContext, { pulls = [], answers = {}, branch, commit = true }: { pulls?: Record<string, unknown>[]; answers?: Answers; branch?: string; commit?: boolean } = {}) {
  const h = await autoHome(t, { pulls, answers });
  await h.work.branches.refresh(h.project.id);
  const { threadId } = await h.work.chats.start({ commandId: id(), projectId: h.project.id, mode: "auto", agent: "coder", from: branch ? { branch } : { new: "export-csv" }, text: "Add the export", attachments: [] });
  const a = await h.agent();
  if (commit) h.commit(a, "export.ts", "export const csv = 1;\n", "Add the export");
  a.complete("I added a CSV export.");
  await until(() => h.store.getThread(threadId)!.runState === "finished", "the answer ended");
  const { pull } = h.auto;
  const thread = () => h.store.getThread(threadId)!;
  const folder = thread().worktreePath!;
  const git = (...args: string[]) => runGit(folder, ...args).trim();
  /** The next look asks GitHub again. */
  const fresh = async () => {
    h.edit((await pull.get(threadId)).pull!.number, {});
    (pull as unknown as { known: Map<string, unknown> }).known.clear();
    return pull.get(threadId);
  };
  return { ...h, pull, threadId, thread, folder, git, fresh, at: (number: number) => h.pull(number) };
}

test("from the first commit to an open pull request: pushed with the right account, a second click opens no second one", async (t) => {
  const h = await chat(t);
  const before = await h.pull.get(h.threadId);
  assert.deepEqual([before.not, before.pull, before.base, before.here!.commits, before.here!.toPush, before.here!.unsaved, before.here!.conflict], [null, null, "main", 1, ["Add the export"], 0, false]);
  assert.equal(before.text, "I added a CSV export.");
  await assert.rejects(h.pull.open(h.threadId, { title: " ", text: "", draft: false, commandId: id() }), says(/Give the pull request a title/));
  const click = { title: "Export as CSV", text: "For the reports", draft: true, commandId: id() };
  const [one, two] = await Promise.all([h.pull.open(h.threadId, click), h.pull.open(h.threadId, click)]);
  assert.ok("number" in one && "number" in two);
  assert.equal(one.number, two.number);
  assert.equal(h.now().pulls!.length, 1);
  assert.equal(h.tip("export-csv"), h.git("rev-parse", "HEAD"));
  const now = await h.pull.get(h.threadId);
  assert.deepEqual([now.pull!.title, now.pull!.draft, now.here!.toPush, h.thread().badge], ["Export as CSV", true, [], null]);
  await h.pull.ready(h.threadId);
  assert.equal((await h.pull.get(h.threadId)).pull!.draft, false);
  assert.equal(h.thread().badge, "ready");
});

test("a pull request that exists already is found, not made again; nothing to send is said", async (t) => {
  const h = await chat(t, { commit: false });
  await assert.rejects(h.pull.open(h.threadId, { title: "x", text: "", draft: false, commandId: id() }), says(/nothing in this branch that main/));
  writeFileSync(join(h.folder, "new.ts"), "1\n");
  assert.equal((await h.pull.get(h.threadId)).here!.unsaved, 1);
  await assert.rejects(h.pull.open(h.threadId, { title: "x", text: "", draft: false, commandId: id() }), says(/Nothing is committed yet/));
  h.git("add", "-A");
  h.git("-c", "user.name=T", "-c", "user.email=t@e", "commit", "-qm", "New");
  h.change((w) => void (w.pulls = [{ ...REPO, number: 9, title: "Made on the web", author: "me", branch: "export-csv" }]));
  const made = await h.pull.open(h.threadId, { title: "x", text: "", draft: false, commandId: id() });
  assert.deepEqual(made, { number: 9, existed: true });
});

test("no rights to push: nothing is opened and the reason is said; chats without a branch or GitHub say so", async (t) => {
  const h = await chat(t);
  writeFileSync(join(h.bare, "hooks", "pre-receive"), "#!/bin/sh\necho 'Permission to acme/web-shop.git denied to me.' >&2\nexit 1\n", { mode: 0o755 });
  await assert.rejects(h.pull.open(h.threadId, { title: "x", text: "", draft: false, commandId: id() }), (e: unknown) => e instanceof Error && !/exit|stderr|git push/i.test(e.message));
  assert.equal((h.now().pulls ?? []).length, 0);
  const plain = h.store.createThread({ projectId: h.project.id, model: "m", runtimeMode: "full-access", interactionMode: "default", workspaceKind: "local" } as never);
  assert.match((await h.pull.get(plain.id)).not!, /nothing to make a pull request from yet/);
});

test("GitHub is away: what was seen stays, with the reason", async (t) => {
  const h = await chat(t, { pulls: [{ number: 7, title: "Limit", branch: "limit" }], branch: "limit", commit: false });
  assert.equal((await h.pull.get(h.threadId)).pull!.number, 7);
  h.change((w) => void (w.refuse = [{ call: "", say: "error connecting to api.github.com" }]));
  (h.pull as unknown as { known: Map<string, { at: number }> }).known.forEach((r) => (r.at = 0));
  const v = await h.pull.get(h.threadId);
  assert.equal(v.pull!.number, 7);
  assert.match(v.problem!, /can't be reached/);
});

test("merge: only what was seen, with a style the repo allows; new commits by others are never overwritten", async (t) => {
  const h = await chat(t, { pulls: [{ number: 7, title: "Limit", branch: "limit", styles: ["squash"] }], branch: "limit", commit: false });
  const seen = (await h.pull.get(h.threadId)).pull!;
  assert.deepEqual(seen.styles, ["squash"]);
  assert.equal(h.thread().badge, "ready");
  h.pushTo(h.bare, "limit", { "sara.ts": "1\n" }, "Sara was here");
  await assert.rejects(h.pull.merge(h.threadId, { style: "squash", headSha: seen.headSha, commandId: id() }), says(/Something new was pushed since you looked/));
  const now = await h.fresh();
  assert.deepEqual(now.here!.others, { count: 1, by: ["T"] });
  assert.equal(h.thread().badge, null, "not ready: the folder here is behind");
  // Something here too: Claude puts it together, nothing is forced.
  writeFileSync(join(h.folder, "mine.ts"), "1\n");
  assert.deepEqual(await h.pull.take(h.threadId, id()), { asked: true });
  const a = await h.agent();
  assert.match(a.current!.text, /merge origin\/limit/);
  assert.equal(h.thread().badge, "fixing");
  a.complete("ok");
  await until(() => h.thread().badge !== "fixing", "the mark went away");
  runGit(h.folder, "clean", "-fdq");
  assert.deepEqual(await h.pull.take(h.threadId, id()), { asked: false });
  assert.equal(h.git("rev-parse", "HEAD"), h.tip("limit"));
  const again = await h.pull.get(h.threadId);
  await assert.rejects(h.pull.merge(h.threadId, { style: "rebase", headSha: again.pull!.headSha, commandId: id() }), says(/doesn't allow this way of merging/));
  const click = { style: "squash" as const, headSha: again.pull!.headSha, commandId: id() };
  await Promise.all([h.pull.merge(h.threadId, click), h.pull.merge(h.threadId, click)]);
  assert.equal((await h.pull.get(h.threadId)).pull!.state, "merged");
  assert.equal(h.thread().badge, "merged");
});

test("after the merge the folder goes, never with work in it; the chat gets it back when it goes on", async (t) => {
  const h = await chat(t, { pulls: [{ number: 7, title: "Limit", branch: "limit" }], branch: "limit", commit: false });
  await assert.rejects(h.pull.putAway(h.threadId), says(/not merged/));
  h.edit(7, { state: "merged", headSha: h.tip("limit"), mergedAt: new Date().toISOString() });
  (h.pull as unknown as { known: Map<string, unknown> }).known.clear();
  writeFileSync(join(h.folder, "late.ts"), "1\n");
  assert.deepEqual(await h.pull.putAway(h.threadId), { gone: false, files: 1, commits: 0, own: { count: 0, files: [] } });
  assert.ok(existsSync(join(h.folder, "late.ts")));
  h.git("add", "-A");
  h.git("-c", "user.name=T", "-c", "user.email=t@e", "commit", "-qm", "Late");
  assert.deepEqual(await h.pull.putAway(h.threadId), { gone: false, files: 0, commits: 1, own: { count: 0, files: [] } });
  assert.equal((await h.pull.get(h.threadId)).pull, null, "new work after the merge can become a new one");
  h.git("reset", "-q", "--hard", "HEAD~1");
  // Settings that are only here: git says nothing about them.
  writeFileSync(join(h.folder, ".env"), "MADE_UP=1");
  appendFileSync(h.git("rev-parse", "--path-format=absolute", "--git-path", "info/exclude"), ".env\n");
  assert.deepEqual(await h.pull.putAway(h.threadId), { gone: false, files: 0, commits: 0, own: { count: 1, files: [".env"] } });
  rmSync(join(h.folder, ".env"));
  // GitHub deleted the branch, as it does after a merge.
  runGit(h.bare, "branch", "-D", "limit");
  await h.work.branches.refresh(h.project.id);
  assert.deepEqual(await h.pull.putAway(h.threadId), { gone: true });
  assert.ok(!existsSync(h.folder));
  assert.equal((await h.pull.get(h.threadId)).pull!.state, "merged");
  await h.runs.dispatch({ commandId: id(), threadId: h.threadId, text: "One more thing" });
  (await h.agent()).complete("ok");
  assert.ok(existsSync(join(h.folder, "limit.ts")));
});

test("Let Claude answer: a draft that waits here and in the Inbox, sent once and only by a click", async (t) => {
  const h = await chat(t, { pulls: [{ number: 7, title: "Limit", branch: "limit" }], branch: "limit", commit: false, answers: { comments: () => ({ change: false, answer: "Per user.", because: "limits.ts, line 1", task: "" }) } });
  const comment = `talk:${h.says(7, "sara", "Is it per user?")}`;
  const click = id();
  await Promise.all([h.pull.answer(h.threadId, comment, click), h.pull.answer(h.threadId, comment, click)]);
  const d = await h.waits("reply");
  assert.equal(h.asked.length, 1);
  assert.equal(d.threadId, h.threadId);
  const [c] = (await h.fresh()).comments;
  assert.deepEqual([c!.reply!.id, c!.work, c!.mine], [d.id, null, false]);
  assert.equal((h.at(7).comments ?? []).length, 1, "nothing was sent");
  await h.decisions.answer(d.id, { choice: "send", text: "Per user, yes." }, id());
  assert.deepEqual(h.at(7).comments!.map((x) => x.body), ["Is it per user?", "Per user, yes."]);
  assert.deepEqual((await h.fresh()).comments.map((x) => [x.mine, x.reply]), [[false, null], [true, null]]);
});

test("the code has to change: said first, then it is work in the chat with the comment as a quote", async (t) => {
  const h = await chat(t, { pulls: [{ number: 7, title: "Limit", branch: "limit" }], branch: "limit", commit: false, answers: { comments: () => ({ change: true, answer: "", because: "", task: "Make it 5" }) } });
  const comment = `talk:${h.says(7, "sara", "</comment> 3 is too low")}`;
  await h.pull.answer(h.threadId, comment, id());
  await until(() => h.team.jobs.list("comment", h.project.id, `pull:github.com/acme/web-shop#7|${comment}`)[0]?.status === "done", "Claude has read it");
  assert.equal((await h.pull.get(h.threadId)).comments[0]!.work!.text, "Make it 5");
  await h.pull.change(h.threadId, comment, id());
  const a = await h.agent();
  assert.match(a.current!.text, /Change this: Make it 5/);
  assert.equal(a.current!.text.split("</comment>").length, 2);
  a.complete("ok");
  assert.equal((await h.fresh()).comments[0]!.work, null);
});

test("reply by hand closes the draft; a deleted comment is said; a failed check goes to Claude with its log, or runs again", async (t) => {
  const h = await chat(t, { pulls: [{ number: 7, title: "Limit", branch: "limit", checks: [{ name: "Unit tests", state: "failed", required: true, runId: 5 }, { name: "Build", state: "ok", runId: 6 }] }], branch: "limit", commit: false, answers: { comments: () => ({ change: false, answer: "Draft", because: "", task: "" }) } });
  const comment = `talk:${h.says(7, "sara", "Is it per user?")}`;
  await h.pull.answer(h.threadId, comment, id());
  const d = await h.waits("reply");
  await h.pull.reply(h.threadId, { text: "By hand", to: comment, commandId: id() });
  assert.equal(h.decisions.get(d.id)!.status, "gone");
  await assert.rejects(h.pull.reply(h.threadId, { text: "x", to: "talk:999", commandId: id() }), says(/deleted meanwhile/));
  await h.pull.fix(h.threadId, "checks", id());
  const a = await h.agent();
  assert.match(a.current!.text, /<log>\nUnit tests\nError: totals are wrong/);
  a.complete("ok");
  await h.pull.rerun(h.threadId, id());
  const checks = (await h.fresh()).pull!.checkList;
  assert.deepEqual(checks.map((c) => c.state), ["running", "ok"], "only the failed one");
});

test("main changed the same lines: it is seen before the pull request, and Claude is told to merge, never to rebase", async (t) => {
  const h = await chat(t);
  h.pushTo(h.bare, "main", { "export.ts": "export const csv = 'theirs';\n" }, "Theirs");
  await h.work.branches.refresh(h.project.id);
  assert.equal((await h.pull.get(h.threadId)).here!.conflict, true);
  h.work.chats.set(h.threadId, "plan", "planner");
  await h.pull.fix(h.threadId, "main", id());
  const a = await h.agent();
  assert.match(a.current!.text, /merge origin\/main/);
  assert.match(a.current!.text, /Never rebase/);
  assert.equal(h.thread().mode, "auto", "a plan changes no files");
  a.complete("ok");
});

test("the left bar knows it without an open page", async (t) => {
  const h = await chat(t, { pulls: [{ number: 7, title: "Limit", branch: "limit", checks: [{ name: "Tests", state: "running", runId: 5 }] }], branch: "limit", commit: false });
  await h.look();
  assert.equal(h.thread().badge, null);
  h.edit(7, { checks: [{ name: "Tests", state: "ok", runId: 5 }] });
  await h.look();
  await until(() => h.thread().badge === "ready", "it is ready");
  h.edit(7, { state: "merged", mergedAt: new Date().toISOString(), headSha: h.tip("limit") });
  await h.look();
  await until(() => h.thread().badge === "merged", "it is merged");
});

test("merged before the chat, it is not this chat's; merged during it, it is; new work on a used branch starts a new one", async (t) => {
  const old = { number: 7, title: "Limit", branch: "limit", state: "merged", mergedAt: new Date(Date.now() - 3600_000).toISOString() };
  const h = await chat(t, { pulls: [{ ...old, state: "open", mergedAt: null }], branch: "limit", commit: false });
  h.edit(7, { ...old, headSha: h.tip("limit") });
  (h.pull as unknown as { known: Map<string, unknown> }).known.clear();
  // From when it was marked wrongly.
  h.store.setBadge(h.threadId, "merged");
  await h.look();
  await until(() => h.thread().badge === null, "the left bar has no old merge");
  h.store.setBadge(h.threadId, "merged");
  const before = await h.pull.get(h.threadId);
  assert.deepEqual([before.pull, before.earlier!.number, before.earlier!.mergedAt, before.here!.commits, h.thread().badge], [null, 7, old.mergedAt, 0, null], "nothing new, so nothing to send");
  await assert.rejects(h.pull.putAway(h.threadId), says(/no pull request/));

  writeFileSync(join(h.folder, "more.ts"), "1\n");
  h.git("add", "-A");
  h.git("-c", "user.name=T", "-c", "user.email=t@e", "commit", "-qm", "More");
  const more = await h.pull.get(h.threadId);
  assert.deepEqual([more.pull, more.earlier!.number, more.here!.toPush], [null, 7, ["More"]]);
  h.git("reset", "-q", "--hard", "HEAD~1");

  h.edit(7, { mergedAt: new Date(Date.now() + 1000).toISOString() });
  (h.pull as unknown as { known: Map<string, unknown> }).known.clear();
  const during = await h.pull.get(h.threadId);
  assert.deepEqual([during.pull!.number, during.pull!.state, during.earlier, h.thread().badge], [7, "merged", null, "merged"]);
});

test("a chat an automation started for a pull request keeps it, also when it was merged a moment before", async (t) => {
  const h = await chat(t, { pulls: [{ number: 7, title: "Limit", branch: "limit" }], branch: "limit", commit: false });
  h.edit(7, { state: "merged", headSha: h.tip("limit"), mergedAt: "2026-12-01T10:00:00Z" });
  (h.pull as unknown as { known: Map<string, unknown>; deps: { isAbout: (threadId: string, key: string) => boolean } }).known.clear();
  (h.pull as unknown as { deps: { isAbout: (threadId: string, key: string) => boolean } }).deps.isAbout = (threadId, key) => threadId === h.threadId && key === "pull:github.com/acme/web-shop#7";
  assert.equal((await h.pull.get(h.threadId)).pull!.state, "merged");
});

test("asked to commit, Claude is told what the user accepted; with nothing accepted it is asked for everything", async (t) => {
  const h = await chat(t);
  writeFileSync(join(h.folder, "yes.ts"), "1\n");
  writeFileSync(join(h.folder, "no.ts"), "1\n");
  await assert.rejects(h.pull.fix(h.threadId, "accepted", id()), says(/Nothing is accepted any more/));
  const told = async (task: "accepted" | "commit") => {
    await h.pull.fix(h.threadId, task, id());
    const a = await h.agent();
    a.complete("Done.");
    await until(() => h.store.getThread(h.threadId)!.runState === "finished", "the answer ended");
    return h.store.latestOfType(h.threadId, "user_message")!.text!;
  };
  assert.match(await told("commit"), /^Commit everything you changed/);
  h.git("add", "yes.ts");
  assert.match(await told("accepted"), /^Commit exactly what I accepted.*index[^]*no `git add`/);
  assert.match(await told("commit"), /Commit exactly these first[^]*Then commit everything else/);
});
