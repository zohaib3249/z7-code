import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { laterLine, type Repeat, type Until } from "../../../shared/later.ts";
import { autoHome } from "../test/autoHome.ts";
import { until } from "../test/fakeClaude.ts";
import { Laters } from "./laters.ts";
import { laterTool } from "./tool.ts";
import { nextSlot } from "./when.ts";

const MIN = 60_000;
const every = (n: number, end: Until = { kind: "times", n: 10 }): { repeat: Repeat; until: Until } => ({ repeat: { kind: "every", n, unit: "minutes" }, until: end });
let n = 0;

/** A chat that answered once, and a clock the test moves. */
async function home(t: TestContext) {
  const h = await autoHome(t);
  const { threadId } = await h.work.chats.start({ commandId: `l${++n}`, projectId: h.project.id, mode: "investigate", agent: null, from: { new: null }, text: "Hello", attachments: [] });
  (await h.agent()).complete("Hi.");
  const idle = () => until(() => h.store.getThread(threadId)!.runState === "finished" || h.store.getThread(threadId)!.runState === "failed", "the chat is free");
  await idle();
  let at = new Date(2026, 11, 23, 12, 0).getTime();
  const reached: { now: ReturnType<typeof h.team.guard.limits.reached> } = { now: null };
  const make = () => new Laters({ db: h.db, store: h.store, bus: h.bus, changes: h.team.changes, runs: () => h.runs, limits: { reached: () => reached.now }, now: () => new Date(at) });
  let laters = make();
  laters.start();
  t.after(() => laters.stop());
  const messages = () => (h.db.prepare("SELECT i.text FROM runs r JOIN items i ON i.id = r.user_item_id WHERE r.thread_id = ? ORDER BY r.ordinal").all(threadId) as { text: string }[]).map((r) => r.text).slice(1);
  const notices = () => (h.db.prepare("SELECT text FROM items WHERE thread_id = ? AND type = 'notice' ORDER BY position").all(threadId) as { text: string }[]).map((r) => r.text).filter((x) => /^“/.test(x));
  const settle = () => new Promise((r) => setTimeout(r, 30));
  return {
    ...h,
    threadId,
    reached,
    messages,
    notices,
    idle,
    settle,
    laters: () => laters,
    list: () => laters.list(threadId),
    add: (when: unknown, text = "Look", by: "you" | "agent" = "you") => laters.add({ id: `m${++n}`, threadId, by, text, why: by === "agent" ? "the deploy" : null, when }),
    in: (minutes: number) => ({ at: new Date(at + minutes * MIN).toISOString() }),
    /** As the app does it: a look every few seconds. */
    go: async (minutes: number) => {
      for (let i = 0; i < minutes * 2; i++) {
        at += MIN / 2;
        laters.tick();
      }
      await settle();
    },
    /** Nobody looks meanwhile: the Mac sleeps, or its clock is set. */
    jump: (minutes: number) => (at += minutes * MIN),
    tick: async () => {
      laters.tick();
      await settle();
    },
    restart: async () => {
      laters.stop();
      laters = make();
      laters.start();
      await settle();
    },
    answer: async (text = "Nothing new.") => {
      const { id } = h.db.prepare("SELECT id FROM runs WHERE thread_id = ? AND status <> 'queued' ORDER BY ordinal DESC LIMIT 1").get(threadId) as { id: string };
      (await h.agent()).complete(text, `m${++n}`);
      await until(() => h.store.getRun(id)!.status === "completed", "the answer is over");
      await settle();
    },
    fail: async () => {
      (await h.agent()).end({ status: "failed", failure: { kind: "provider_error", message: "Broken" } } as never);
      await idle();
      await settle();
    },
  };
}

test("once: it goes at its time and is gone from the list, also when the app starts again right after", async (t) => {
  const h = await home(t);
  h.add(h.in(10));
  assert.equal(laterLine(h.list()[0]!, h.laters().now()), "Goes at 12:10");
  await h.go(9);
  assert.deepEqual(h.messages(), []);
  await h.go(1);
  assert.deepEqual([h.messages(), h.list()], [["Look"], []]);
  await h.restart();
  await h.answer("Done.");
  await h.go(5);
  assert.deepEqual(h.messages(), ["Look"]);
});

test("cut off between sending and writing it down: it is not sent twice", async (t) => {
  const h = await home(t);
  const { id } = h.add(h.in(1));
  const row = h.db.prepare("SELECT * FROM laters WHERE id = ?").get(id) as Record<string, string>;
  await h.go(1);
  await h.answer();
  h.db.prepare(`INSERT INTO laters (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`).run(...Object.values(row));
  await h.restart();
  assert.deepEqual([h.messages(), h.list()], [["Look"], []]);
});

test("again and again until its end, which it says; a woken answer knows why and what was said last time", async (t) => {
  const h = await home(t);
  h.add(every(30, { kind: "times", n: 2 }), "Look at the deploy", "agent");
  await h.go(30);
  const note = () => h.laters().note(h.store.getRun((h.db.prepare("SELECT id FROM runs WHERE thread_id = ? ORDER BY ordinal DESC LIMIT 1").get(h.threadId) as { id: string }).id)!)!;
  const first = note();
  assert.match(first, /You set it today at 12:00, because: the deploy\. It repeats: every 30 minutes, this is number 1 of 2\./);
  assert.doesNotMatch(first, /last time:/);
  await h.answer("The deploy is at step 3.");
  assert.equal(laterLine(h.list()[0]!, h.laters().now()), "Every 30 minutes, next at 13:00, 1 of 2");
  await h.go(30);
  assert.match(note(), /<last_time>\nThe deploy is at step 3\.\n<\/last_time>/);
  assert.match(laterLine(h.list()[0]!, h.laters().now()), /this was the last one, 2 of 2/);
  await h.answer();
  assert.deepEqual([h.list(), h.notices()], [[], ["“Every 30 minutes” has ended: it was sent 2 times."]]);
  await h.go(60);
  assert.equal(h.messages().length, 2);
});

test("the chat still works: it waits for the end, and one waits at most", async (t) => {
  const h = await home(t);
  h.add(every(10));
  await h.go(10);
  await h.go(45);
  assert.equal(h.messages().length, 1);
  assert.equal(h.list()[0]!.state, "due");
  await h.answer();
  assert.equal(h.messages().length, 2, "right after the answer");
  assert.equal(laterLine(h.list()[0]!, h.laters().now()), "Every 10 minutes, next at 13:00, 2 of 10");
  // The user's own message goes before.
  await h.runs.dispatch({ commandId: "mine", threadId: h.threadId, text: "Mine" });
  await h.go(10);
  await h.answer();
  assert.deepEqual(h.messages(), ["Look", "Look", "Mine"]);
  await h.answer();
  assert.deepEqual(h.messages(), ["Look", "Look", "Mine", "Look"]);
});

test("three failures in a row end it, one good answer in between starts the count again", async (t) => {
  const h = await home(t);
  h.add(every(5));
  for (const good of [false, false, true, false, false, false]) {
    await h.go(5);
    await (good ? h.answer() : h.fail());
  }
  assert.deepEqual([h.messages().length, h.list(), h.notices()], [6, [], ["“Every 5 minutes” has stopped: it went wrong 3 times in a row. Look at the last answer, then set it again."]]);
});

test("the chat's own limit ends it", async (t) => {
  const h = await home(t);
  h.add(every(5));
  h.reached.now = { what: "time", limit: 60, used: 60 };
  await h.go(5);
  assert.deepEqual([h.messages(), h.list()], [[], []]);
  assert.match(h.notices()[0]!, /reached its limit of time/);
});

test("the app was off: less than a day late goes once, older waits for the user, and one that repeats makes up for nothing", async (t) => {
  const h = await home(t);
  h.add(h.in(10), "Late");
  h.add(every(10), "Again");
  h.jump(5 * 60);
  await h.restart();
  assert.deepEqual(h.messages(), ["Late"]);
  assert.match(laterLine(h.list()[0]!, h.laters().now()), /next at 17:10, 0 of 10/);
  await h.answer();
  h.laters().remove(h.threadId, h.list()[0]!.id);
  const { id } = h.add(h.in(10), "Old");
  h.jump(26 * 60);
  await h.restart();
  assert.deepEqual([h.messages(), h.list()[0]!.state], [["Late"], "missed"]);
  await h.laters().sendNow(h.threadId, id);
  assert.deepEqual([h.messages(), h.list()], [["Late", "Old"], []]);
});

test("the Mac slept: the same", async (t) => {
  const h = await home(t);
  h.add(every(10));
  await h.go(1);
  h.jump(5 * 60);
  await h.tick();
  assert.deepEqual(h.messages(), []);
  await h.go(10);
  assert.equal(h.messages().length, 1);
});

test("the clock is set back: nothing goes twice, and minutes don't wait for hours", async (t) => {
  const h = await home(t);
  h.add({ repeat: { kind: "weekdays", days: [3, 4, 5], at: "12:30" }, until: { kind: "times", n: 10 } }, "Day");
  await h.go(30);
  await h.answer();
  h.jump(-120);
  h.add(every(10), "Minutes");
  await h.go(130);
  assert.deepEqual(h.messages(), ["Day", "Minutes"]);
  await h.answer();
  h.jump(-600);
  await h.go(11);
  assert.deepEqual(h.messages(), ["Day", "Minutes", "Minutes"]);
});

test("a day with 23 or 25 hours has one of it", () => {
  const zone = process.env.TZ;
  process.env.TZ = "Europe/Berlin";
  try {
    const walk = (at: string, from: Date, days: number) => {
      const out: string[] = [];
      let slot = nextSlot({ kind: "days", n: 1, at }, from, null);
      for (; slot.at.getTime() < from.getTime() + days * 24 * 60 * MIN; slot = nextSlot({ kind: "days", n: 1, at }, slot.at, slot)) out.push(slot.at.toISOString());
      return out;
    };
    assert.deepEqual(walk("02:30", new Date("2027-03-27T00:00:00Z"), 3), ["2027-03-27T01:30:00.000Z", "2027-03-28T01:30:00.000Z", "2027-03-29T00:30:00.000Z"]);
    assert.deepEqual(walk("02:30", new Date("2027-10-30T00:00:00Z"), 3), ["2027-10-30T00:30:00.000Z", "2027-10-31T00:30:00.000Z", "2027-11-01T01:30:00.000Z"]);
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
});

test("removed, archived or deleted: nothing goes", async (t) => {
  const h = await home(t);
  h.laters().remove(h.threadId, h.add(h.in(1)).id);
  h.add(h.in(2));
  await h.runs.archive(h.threadId, true);
  await h.go(3);
  assert.deepEqual([h.messages(), h.list().map((l) => l.state)], [[], ["missed"]]);
  await h.runs.remove(h.threadId);
  assert.equal((h.db.prepare("SELECT COUNT(*) AS n FROM laters").get() as { n: number }).n, 0);
});

test("changed: other words keep the time, another time starts from now; what makes no sense is refused in plain words", async (t) => {
  const h = await home(t);
  const { id } = h.add(every(30));
  await h.go(10);
  h.laters().change(h.threadId, id, "Other", every(30, { kind: "times", n: 3 }));
  assert.equal(laterLine(h.list()[0]!, h.laters().now()), "Every 30 minutes, next at 12:30, 0 of 3");
  h.laters().change(h.threadId, id, "Other", every(20));
  assert.equal(laterLine(h.list()[0]!, h.laters().now()), "Every 20 minutes, next at 12:30, 0 of 10");
  assert.throws(() => h.add(every(4)), /shortest is every 5 minutes/);
  assert.throws(() => h.add({ repeat: every(10).repeat }), /needs an end/);
  assert.throws(() => h.add(h.in(-5)), /time is over/);
  assert.throws(() => h.add(h.in(5), "  "), /Type a message/);
});

test("the agent's tool: three at most, the shortest gap holds, and it can take out only its own", async (t) => {
  const h = await home(t);
  const tool = laterTool(h.laters(), h.threadId);
  const call = (given: object) => tool.run(given as never) as Promise<string>;
  h.add(h.in(60), "The user's");
  assert.match(await call({ then: "Look", why: "the deploy", in_minutes: 20 }), /The user sees: "Goes at 12:20"/);
  await assert.rejects(call({ then: "Look", why: "x", every_minutes: 1 }), /shortest is every 5/);
  await assert.rejects(call({ then: "Look", why: "x" }), /Give one of these/);
  await call({ then: "Look", why: "x", every_minutes: 120, times: 2 });
  assert.match(await call({ then: "Look", why: "x", days: ["mon", "tue"], at: "09:00", last_day: "2026-12-30" }), /Every Monday and Tuesday at 09:00, next Monday 28 December at 09:00, until Wednesday 30 December/);
  await assert.rejects(call({ then: "Look", why: "x", in_minutes: 5 }), /3 are set already/);
  assert.match(await call({}), /^1\. Goes at 12:20.*\nSet by the user: Goes at 13:00.*\n2\. Every 2 hours/);
  await call({ remove: 2 });
  assert.deepEqual(h.list().map((l) => [l.by, l.repeat?.kind ?? null]), [["agent", null], ["you", null], ["agent", "weekdays"]]);
});

test("/loop with a time: the task comes again by itself, once however often it was sent", async (t) => {
  const h = await home(t);
  h.laters().loop(h.threadId, "c1", "/loop 10m look at the deploy");
  h.laters().loop(h.threadId, "c1", "/loop 10m look at the deploy");
  h.laters().loop(h.threadId, "c2", "/loop until the tests pass");
  h.laters().loop(h.threadId, "c3", "just a message");
  assert.deepEqual(h.list().map((l) => [l.text, l.repeat, l.until]), [["look at the deploy", { kind: "every", n: 10, unit: "minutes" }, { kind: "times", n: 50 }]]);
  await h.go(10);
  assert.deepEqual(h.messages(), ["look at the deploy"]);
});
