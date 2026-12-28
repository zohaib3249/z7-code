import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { notHere } from "../../../shared/notHere.ts";
import type { ChatFrom } from "../../../shared/work.ts";
import { WITHOUT_REPO } from "../../../shared/withoutRepo.ts";
import { offerRepoTool } from "../rules/mapTool.ts";
import { HelperDesk } from "../runs/helpers.ts";
import { RunManager } from "../runs/RunManager.ts";
import { until } from "../test/fakeClaude.ts";
import { fakeGitHub, runGit } from "../test/fakeGitHub.ts";
import { FakeProvider } from "../test/fakeProvider.ts";
import { MethodRegistry } from "../ws/methods.ts";
import { registerWorkMethods } from "./methods.ts";

async function setup(t: TestContext) {
  const s = fakeGitHub(t);
  const { work, team } = s;
  const provider = new FakeProvider();
  const runs = new RunManager({ db: s.db, store: s.store, stream: s.stream, provider, skillsFor: (th) => team.skillsFor(th), pageOf: () => null, folderFor: (th, text, sig) => work.chats.folderFor(th, text, sig), filesFor: (f) => work.attachments.forClaude(f), asks: work.asks, snapshots: work.snapshots, plans: work.plans });
  work.connect(runs);
  t.after(() => runs.shutdown());
  const registry = new MethodRegistry();
  registerWorkMethods(registry, work, { store: s.store, runs, team });
  team.settings.update({ workingFolder: s.working });
  const ask = async (method: string, params: unknown): Promise<string | Record<string, unknown>> => {
    const r = await registry.call(method, params);
    return r.ok ? (r.result as Record<string, unknown>) : r.error.message;
  };
  const web = s.clone(s.onHub("acme", "web"), "web");
  const { threadId } = await work.chats.start({ commandId: randomUUID(), projectId: WITHOUT_REPO, mode: "auto", agent: null, from: { new: null }, text: "How do totals work?", attachments: [] });
  const first = await provider.answering("How do totals work?");
  const connect = (projectId: string, from: ChatFrom, id = threadId) => ask("chat.connect", { threadId: id, projectId, from });
  const thread = () => s.store.getThread(threadId)!;
  const say = (text: string, id = threadId) => runs.dispatch({ commandId: randomUUID(), threadId: id, text });
  const done = (id = threadId) => until(() => s.store.getThread(id)!.runState === "finished", "the answer");
  const helpers = new HelperDesk({ db: s.db, store: s.store, bus: s.bus, changes: team.changes, rulesOf: () => 0, runs: () => runs });
  return { ...s, provider, runs, ask, web, threadId, first, connect, thread, say, done, parts: () => helpers.overview(threadId).parts };
}

test("a chat without a repo gets one: the same chat and conversation go on in its copy, after the answer that is running", async (t) => {
  const s = await setup(t);
  assert.equal(await s.connect(s.web.project.id, { new: "show-total" }), "Claude is answering. Connect the repo when the answer is done.");
  assert.equal(s.thread().projectId, WITHOUT_REPO);
  s.first.complete("They are added up.");
  await s.done();

  assert.deepEqual(await s.connect(s.web.project.id, { new: "show-total" }), { threadId: s.threadId });
  const { projectId, branch, worktreePath, mode, interactionMode, agentType, title } = s.thread();
  assert.deepEqual([projectId, branch, mode, interactionMode, agentType, title], [s.web.project.id, "show-total", "auto", "default", "lead", "How do totals work?"]);
  assert.ok(existsSync(join(worktreePath!, "README.md")), "its files are there before the next message");

  await s.say("Now show the total");
  const next = await s.provider.answering("Now show the total");
  assert.deepEqual([next.opts.cwd, next.opts.nativeSessionId, next.opts.resume], [worktreePath, s.first.opts.nativeSessionId, true], "Claude remembers what was said");
  assert.equal(next.opts.skills!.noRepo, undefined);
  assert.equal(next.opts.skills!.worksIn, true);
  assert.equal((await s.team.check(next.opts, { cwd: next.opts.cwd, helper: null, callId: "1", tool: "Bash", input: { command: "git push origin main" } })).decision, "block", "the guardrails of a repo hold from here on");
  next.complete("Done");
  await s.done();
  assert.equal(s.store.getSnapshot(s.threadId, { window: false })!.items.filter((i) => i.type === "user_message").length, 2);

  writeFileSync(join(worktreePath!, "total.ts"), "1\n");
  assert.match(String(await s.ask("chat.disconnect", { threadId: s.threadId })), /^1 file was changed in web, so it stays connected\. See Changes\./);
  runGit(worktreePath!, "clean", "-fq");
  assert.deepEqual(await s.ask("chat.disconnect", { threadId: s.threadId }), {});
  assert.deepEqual([s.thread().projectId, s.thread().branch, s.thread().interactionMode, existsSync(worktreePath!)], [WITHOUT_REPO, null, "plan", false]);
  await s.say("And again");
  assert.match((await s.provider.answering("And again")).opts.cwd, /plain-chats/);
  await s.ask("thread.delete", { threadId: s.threadId });
  assert.deepEqual(readdirSync(join(s.dir, "data/plain-chats")), []);
});

test("another repo goes on the list of the chat, also one that is only on GitHub; the same place is not taken twice", async (t) => {
  const s = await setup(t);
  s.first.complete("ok");
  await s.done();
  await s.connect(s.web.project.id, { here: true });
  assert.deepEqual([s.thread().workspaceKind, s.thread().worktreePath], ["existing", s.web.path]);
  assert.match(String(await s.connect(s.web.project.id, { here: true })), /works there already/);

  s.onHub("acme", "api");
  const got = (await s.connect(notHere({ host: "github.com", owner: "acme", name: "api" }), { new: "send-total" })) as { threadId: string };
  assert.notEqual(got.threadId, s.threadId);
  const part = s.store.getThread(got.threadId)!;
  assert.deepEqual([part.partOf, part.branch, part.runState], [s.threadId, "send-total", "idle"]);
  assert.deepEqual(s.parts().map((p) => [p.repo, p.branch, p.given]), [["api", "send-total", []]]);
  assert.deepEqual(await s.connect(part.projectId, { branch: "send-total" }), got, "twice is once");
  assert.match(s.team.skillsFor(s.thread()).instructions, /# Folders of this chat[^]*api \(branch send-total\): /);
  assert.match(String(await s.connect(s.web.project.id, { new: "x" }, got.threadId)), /part of another chat/);

  // What is written beside it goes to the chat's own agent, once the repo is here.
  await s.say("Send it", got.threadId);
  const there = await s.provider.answering("Send it");
  assert.deepEqual([there.opts.threadId, there.opts.cwd], [s.threadId, s.web.path]);
  const folder = s.store.getThread(got.threadId)!.worktreePath!;
  assert.ok(existsSync(join(folder, "README.md")), "it came from GitHub first");
  there.complete("ok");
  await s.done();
  assert.match(String(await s.ask("chat.disconnect", { threadId: s.threadId })), /Take them off first, web last/);
  assert.deepEqual(await s.ask("chat.disconnect", { threadId: got.threadId }), {});
  assert.deepEqual([s.store.getThread(got.threadId)?.deletedAt ?? null, s.parts(), existsSync(folder)], [null, [], true]);

  // Any folder, as it is. With the chat it goes off the list, and stays.
  mkdirSync(join(s.dir, "notes"));
  const notes = (await s.ask("chat.connect", { threadId: s.threadId, folder: join(s.dir, "notes") })) as { threadId: string };
  assert.deepEqual(s.parts().map((p) => [p.repo, p.projectId]), [["notes", WITHOUT_REPO]]);
  await s.ask("thread.delete", { threadId: s.threadId });
  assert.deepEqual([s.store.getThread(notes.threadId), existsSync(join(s.dir, "notes"))], [null, true]);
});

test("Claude can only offer to connect a repo", async (t) => {
  const s = await setup(t);
  assert.match(s.first.opts.skills!.instructions, /mcp__user__offer_repo/);
  assert.equal(s.first.opts.skills!.worksIn, false, "it changes nothing, so it has no list");
  assert.match(String(await offerRepoTool((repo) => s.work.elsewhere.find(repo)).run({ repo: "web", why: "show the total" })), /sees a button to connect web/);
  assert.equal(s.thread().projectId, WITHOUT_REPO);
});
