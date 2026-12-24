import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { autoHome } from "../test/autoHome.ts";
import { until } from "../test/fakeClaude.ts";
import { Laters } from "./laters.ts";
import { programTools } from "./programTools.ts";
import { Running } from "./running.ts";
import { laterTool } from "./tool.ts";

let n = 0;

/** A chat on Auto in the middle of its work, that waits for something. */
async function home(t: TestContext) {
  let running: Running | undefined;
  const h = await autoHome(t, { byItself: true, later: { waits: (id) => running!.waits(id), lost: (id, since) => running!.lost(id, since) } });
  await h.work.branches.refresh(h.project.id);
  const { threadId } = await h.work.chats.start({ commandId: `w${++n}`, projectId: h.project.id, mode: "auto", agent: "lead", from: { new: "export-csv" }, text: "Add the export", attachments: [], stop: "needed" });
  let more = 0;
  const now = () => new Date(Date.now() + more);
  const laters = new Laters({ db: h.db, store: h.store, bus: h.bus, changes: h.team.changes, runs: () => h.runs, limits: { reached: () => null }, now });
  const make = () => new Running({ db: h.db, store: h.store, bus: h.bus, changes: h.team.changes, programs: h.work.programs, pythons: h.work.pythons, packages: h.work.packages, isCopy: (p) => h.work.branches.copyAt(p) !== null, guard: h.team.guard, laters, dataDir: h.dir, now });
  running = make();
  laters.start();
  running.start();
  t.after(async () => {
    laters.stop();
    running!.stop();
    await h.work.programs.close();
  });
  const a = await h.agent();
  await h.rounds().took(threadId, "code");
  const texts = () => (h.db.prepare("SELECT i.text FROM runs r JOIN items i ON i.id = r.user_item_id WHERE r.thread_id = ? ORDER BY r.ordinal").all(threadId) as { text: string }[]).map((r) => r.text).slice(1);
  return {
    ...h,
    threadId,
    laters,
    running: () => running!,
    texts,
    why: () => h.rounds().view(threadId).round!.why,
    start: (command: string, given: Record<string, unknown> = {}) => programTools(running!, threadId, [])[0]!.run({ command, name: "Import", why: "Imports", wake_on: ["end"], then: "Say how it went", ...given } as never),
    plan: (given: Record<string, unknown>) => laterTool(laters, threadId).run({ then: "Look again", why: "the deploy", ...given } as never),
    end: async () => {
      a.complete("I wait for it.", `m${++n}`);
      await until(() => h.db.prepare("SELECT 1 FROM runs WHERE thread_id = ? AND status = 'completed'").get(threadId) !== undefined, "the answer is over");
      await h.rounds().look(threadId);
      await h.rounds().look(threadId);
    },
    pass: (minutes: number) => {
      more += minutes * 60_000;
      running!.tick();
      laters.tick();
    },
    /** What the app looks at every few seconds. */
    next: async (words: RegExp) => {
      await until(() => {
        void h.rounds().look(threadId);
        return texts().length > 0;
      }, "it goes on", 8000);
      assert.equal(texts().length, 1);
      assert.match(texts()[0]!, words);
    },
    restart: () => {
      running!.stop();
      running = make();
      running.start();
    },
  };
}
const id = (h: Awaited<ReturnType<typeof home>>) => h.running().all(h.threadId)[0]!.id;

for (const [how, code] of [["ends", 0], ["fails", 1]] as const)
  test(`Auto waits for a program and goes on when it ${how}, with one message`, async (t) => {
    const h = await home(t);
    await h.start(`sleep 5; exit ${code}`);
    await h.end();
    assert.deepEqual(h.texts(), []);
    assert.equal(h.why(), "Waits until “Import” is over.");
    await h.next(/^Say how it went$/);
  });

test("the user stops the program: Auto goes on and says so", async (t) => {
  const h = await home(t);
  await h.start("sleep 300");
  await h.end();
  assert.deepEqual(h.texts(), []);
  await h.running().end(h.threadId, id(h));
  await h.next(/^Your program "Import" was stopped by the user\. Go on with the work/);
});

test("the app was closed: Auto goes on and says so", async (t) => {
  const h = await home(t);
  await h.start("sleep 300");
  await h.end();
  h.running().stop();
  await h.work.programs.close();
  assert.ok(h.running().waits(h.threadId));
  h.restart();
  await h.next(/^Your program "Import" was cut off, because the app was closed\. Go on with the work/);
});

test("its time is up before the text came: Auto goes on", async (t) => {
  const h = await home(t);
  await h.start("sleep 300", { wake_on: ["text"], text: "ready" });
  await h.end();
  assert.equal(h.why(), "Waits until “Import” writes “ready”.");
  h.pass(61);
  await h.next(/^Your program "Import" was ended, because its time was up\. Go on/);
});

test("a program that only has to keep running is not waited for", async (t) => {
  const h = await home(t);
  await h.start("sleep 300", { wake_on: ["failed"] });
  await h.end();
  await h.next(/^Go on with the work/);
});

test("Auto waits for the time Claude planned, and goes on when the user takes it out", async (t) => {
  const h = await home(t);
  await h.plan({ in_minutes: 20 });
  await h.end();
  assert.deepEqual(h.texts(), []);
  assert.match(h.why()!, /^Waits until .*, as Claude planned\.$/);
  h.pass(21);
  await h.next(/^Look again$/);

  const b = await home(t);
  await b.plan({ every_minutes: 5 });
  await b.end();
  assert.deepEqual(b.texts(), []);
  b.laters.remove(b.threadId, b.laters.list(b.threadId)[0]!.id);
  await b.next(/^Go on with the work/);
});

test("a look every morning is no pause in the work", async (t) => {
  const h = await home(t);
  await h.plan({ days: ["mon", "tue"], at: "09:00" });
  await h.end();
  await h.next(/^Go on with the work/);
});
