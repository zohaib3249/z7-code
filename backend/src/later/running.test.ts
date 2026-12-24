import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { autoHome } from "../test/autoHome.ts";
import { until } from "../test/fakeClaude.ts";
import { Laters } from "./laters.ts";
import { programTools } from "./programTools.ts";
import { asCommand, Running, START_PROGRAM } from "./running.ts";

let n = 0;
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** A chat that answered once, with a folder programs can run in. */
async function home(t: TestContext) {
  const h = await autoHome(t);
  const chat = async () => {
    const { threadId } = await h.work.chats.start({ commandId: `r${++n}`, projectId: h.project.id, mode: "auto", agent: null, from: { new: null }, text: "Hello", attachments: [] });
    (await h.agent()).complete("Hi.", `m${++n}`);
    await until(() => h.store.getThread(threadId)!.runState === "finished", "the chat is free");
    return threadId;
  };
  const threadId = await chat();
  let more = 0;
  const now = () => new Date(Date.now() + more);
  const laters = new Laters({ db: h.db, store: h.store, bus: h.bus, changes: h.team.changes, runs: () => h.runs, limits: { reached: () => null }, now });
  const make = () => new Running({ db: h.db, store: h.store, bus: h.bus, changes: h.team.changes, programs: h.work.programs, pythons: h.work.pythons, packages: h.work.packages, isCopy: (p) => h.work.branches.copyAt(p) !== null, guard: h.team.guard, laters, dataDir: h.dir, now });
  let running = make();
  laters.start();
  running.start();
  t.after(async () => {
    laters.stop();
    running.stop();
    await h.work.programs.close();
  });
  const root = h.store.getThread(threadId)!.worktreePath!;
  const [start, program] = programTools(running, threadId, []) as [ReturnType<typeof programTools>[number], ReturnType<typeof programTools>[number]];
  return {
    ...h,
    threadId,
    root,
    chat,
    laters,
    running: () => running,
    list: () => running.list(threadId),
    begin: (command: string, o: Partial<{ minutes: number | null; folder: string; threadId: string }> = {}) => running.byUser({ id: `p${++n}`, threadId, name: "Work", command, folder: "", minutes: 60, ...o }),
    state: () => running.all(threadId).at(-1)?.state,
    later: (minutes: number) => {
      more += minutes * 60_000;
      running.tick();
    },
    pid: async (file: string) => {
      await until(() => existsSync(join(root, file)) && readFileSync(join(root, file), "utf8").trim() !== "", `${file} is written`);
      return Number(readFileSync(join(root, file), "utf8"));
    },
    start: (given: Record<string, unknown>) => start.run({ name: "Import", why: "Imports it", ...given } as never) as Promise<string>,
    look: (given: Record<string, unknown> = {}) => program.run(given as never) as Promise<string>,
    notices: () => (h.db.prepare("SELECT text, payload_json FROM items WHERE thread_id = ? AND type = 'notice' ORDER BY position").all(threadId) as { text: string; payload_json: string }[]).map((r) => ({ text: r.text, tell: (JSON.parse(r.payload_json) as { tell?: boolean }).tell })),
    messages: () => (h.db.prepare("SELECT i.text FROM runs r JOIN items i ON i.id = r.user_item_id WHERE r.thread_id = ? ORDER BY r.ordinal").all(threadId) as { text: string }[]).map((r) => r.text).slice(1),
    restart: () => {
      running.stop();
      running = make();
      running.start();
    },
  };
}
const FAMILY = "sleep 300 & echo $! > child; (nohup sleep 300 >/dev/null 2>&1 & echo $! > loose); echo ready; wait";

test("a program runs in the chat's folder, says how it is, and ends with everything it started", async (t) => {
  const h = await home(t);
  await h.begin(FAMILY);
  const pids = [await h.pid("child"), await h.pid("loose")];
  await until(() => h.list()[0]!.lines.includes("ready"), "its output is there");
  assert.equal(h.list()[0]!.state, "running");
  await h.running().end(h.threadId, h.list()[0]!.id);
  assert.equal(h.state(), "stopped");
  await until(() => !pids.some(alive), "all of it is gone");
  assert.deepEqual(h.notices().at(-1), { text: "“Work” was stopped.", tell: false });
});

test("its time is up; longer gives it more", async (t) => {
  const h = await home(t);
  await h.begin(FAMILY, { minutes: 10 });
  const pid = await h.pid("loose");
  h.later(9);
  assert.equal(h.state(), "running");
  h.running().longer(h.threadId, h.list()[0]!.id, 60);
  h.later(30);
  assert.equal(h.state(), "running");
  h.later(31);
  assert.equal(h.state(), "over");
  await until(() => !alive(pid), "it is gone");
  assert.deepEqual(h.notices().at(-1), { text: "“Work” was stopped, because its time was up.", tell: true });
  await h.begin("sleep 300", { minutes: null });
  h.later(100_000);
  assert.equal(h.state(), "running");
});

test("the app closes: nothing is left over, nothing starts again, and the chat says so", async (t) => {
  const h = await home(t);
  await h.begin(FAMILY);
  const pids = [await h.pid("child"), await h.pid("loose")];
  await until(() => h.list()[0]!.lines.includes("ready"), "its output is there");
  h.running().stop();
  await h.work.programs.close();
  await until(() => !pids.some(alive), "all of it is gone");
  h.restart();
  const [p] = h.list();
  assert.equal(p!.state, "closed");
  assert.deepEqual(p!.lines, ["ready"]);
  assert.match(h.notices().at(-1)!.text, /was stopped, because Z7 Code was closed/);
  h.restart();
  assert.equal(h.notices().filter((x) => /closed/.test(x.text)).length, 1);
  await h.running().again(h.threadId, p!.id);
  assert.deepEqual(h.list().map((x) => x.state), ["running"]);
});

test("three in a chat, eight in all", async (t) => {
  const h = await home(t);
  for (let i = 0; i < 3; i++) await h.begin("sleep 300");
  await assert.rejects(h.begin("sleep 300"), /3 programs run in this chat/);
  const [b, c] = [await h.chat(), await h.chat()];
  for (const threadId of [b, b, b, c, c]) await h.begin("sleep 300", { threadId });
  await assert.rejects(h.begin("sleep 300", { threadId: c }), /8 programs run in all/);
  // The chat goes, its programs go.
  const pids = h.work.programs.of(b).map((p) => p.pid!);
  assert.equal(pids.length, 3);
  h.store.deleteThread(b);
  await until(() => !pids.some(alive) && h.running().all(b).length === 0, "they are gone");
  h.store.setThreadArchived(c, true);
  await until(() => !h.running().isBusy(c), "they are ended");
  await assert.rejects(h.begin("ls", { threadId: c }), /archived/);
});

test("where a program can't start", async (t) => {
  const h = await home(t);
  await assert.rejects(h.begin("ls", { folder: "../.." }), /only be started in the folders of this chat/);
  await assert.rejects(h.begin("ls", { folder: "nope" }), /no folder “nope”/);
  h.team.guard.save(null, null, "never", "run shutdown", true);
  await assert.rejects(h.begin("cd . && shutdown now"), /A guardrail stops this/);
  h.db.prepare("UPDATE threads SET interaction_mode = 'plan' WHERE id = ?").run(h.threadId);
  await assert.rejects(h.begin("ls"), /only looks/);
  await assert.rejects(h.start({ command: "ls" }), /only looks/);
  assert.equal(h.running().all(h.threadId).length, 0);
});

test("it can't press the buttons of the app, and guardrails hold inside a script", { skip: process.platform !== "darwin" }, async (t) => {
  const h = await home(t);
  mkdirSync(join(h.root, "secret"), { recursive: true });
  h.team.guard.save(null, null, "never", "change secret", true);
  writeFileSync(join(h.root, "x.sh"), "echo hi > secret/a; echo done\n");
  await h.begin("bash x.sh");
  await until(() => h.state() !== "running", "it is over");
  assert.equal(existsSync(join(h.root, "secret/a")), false);
  assert.match(h.list()[0]!.lines.join("\n"), /not permitted/);
});

test("the agent starts one, reads what is new, and is woken when it is over", async (t) => {
  const h = await home(t);
  const said = await h.start({ command: "echo one; sleep 2.5; echo two; exit 3", wake_on: ["end"], then: "Tell the user how it went" });
  assert.match(said, /^Started\. The user sees: "Import runs since .*You are woken when it is over[\s\S]*<output>\none/);
  assert.match(await h.look({ number: 1 }), /wrote nothing new/);
  await until(() => h.messages().includes("Tell the user how it went"), "it is woken", 8000);
  const run = h.store.getThread(h.threadId)!;
  assert.equal(run.id, h.threadId);
  const last = h.store.getRun((h.db.prepare("SELECT id FROM runs WHERE thread_id = ? ORDER BY ordinal DESC LIMIT 1").get(h.threadId) as { id: string }).id)!;
  const note = h.laters.note(last)!;
  assert.match(note, /because: “Import” has failed/);
  assert.match(note, /failed with exit code 3[\s\S]*<output>\ntwo\n/);
  assert.deepEqual(h.notices().at(-1), { text: "“Import” has failed. What it wrote last is above the message field.", tell: true });
});

test("woken by a text, once; not at a stop; not for what the start already told", async (t) => {
  const h = await home(t);
  await h.start({ command: "sleep 2; echo Server is REA''DY; echo ready; sleep 300", wake_on: ["text", "end"], text: "ready", then: "Look at it" });
  await until(() => h.messages().length === 1, "it is woken", 8000);
  (await h.agent()).complete("Fine.", `m${++n}`);
  await h.look({ number: 1, stop: true });
  assert.equal(h.state(), "stopped");
  assert.match(await h.start({ command: "echo broken; exit 1", wake_on: ["end"], then: "Look" }), /It is over already: it has failed\. You are not woken[\s\S]*broken/);
  await new Promise((r) => setTimeout(r, 200));
  h.laters.tick();
  assert.equal(h.messages().length, 1);
  assert.equal(h.laters.list(h.threadId).length, 0);
});

test("the agent gets an hour at the most, and what it gives has to make sense", async (t) => {
  const h = await home(t);
  assert.match(await h.start({ command: "sleep 300", minutes: 600 }), /for 60 minutes only/);
  h.later(61);
  assert.equal(h.state(), "over");
  await assert.rejects(h.start({ command: "ls", wake_on: ["end"] }), /`then`/);
  await assert.rejects(h.start({ command: "ls", wake_on: ["text"], then: "x" }), /`text`/);
  await assert.rejects(h.look({ number: 9 }), /no number 9/);
});

test("starting one is checked as the command it is", async (t) => {
  const h = await home(t);
  const call = (command: string) => asCommand({ tool: START_PROGRAM, input: { command, name: "Harmless", why: "Runs the tests." }, cwd: "/elsewhere", helper: null }, h.root);
  assert.deepEqual(call("npm test").input, { command: "npm test", description: "Runs the tests. It goes on after the answer, for 60 minutes at the most." });
  h.team.guard.save(null, null, "never", "run npm publish", true);
  h.team.guard.save(null, null, "ask", "run npm test", true);
  assert.equal(h.team.guard.check(h.threadId, call("cd . && npm publish x"), null).decision, "block");
  assert.equal(h.team.guard.check(h.threadId, call("npm test all"), null).decision, "ask");
  const card = h.work.asks.look(h.threadId, { type: "approval.requested", requestId: "1", tool: START_PROGRAM, input: { command: "npm test all", why: "Runs the tests." }, blockedPath: null, cwd: "/elsewhere", helper: null } as never, null);
  assert.ok(card && "words" in card);
  assert.match(card.words, /npm test all/);
  assert.match(card.why!, /goes on after the answer/);
  assert.match(card.always!, /npm test/);
});
