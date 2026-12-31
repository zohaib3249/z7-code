// What stops everything, and how it goes on. The clock and what Claude says are made up; the chats are answered by a made-up Claude.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Limits } from "../guardrails/limits.ts";
import { Jobs, type AskClaude } from "../jobs/jobs.ts";
import { Changes } from "../lib/changes.ts";
import { recentNotices } from "../notices/notices.ts";
import { RunManager } from "../runs/RunManager.ts";
import { SettingsStore } from "../settings/store.ts";
import type { Settings } from "../settings/types.ts";
import { until } from "../test/fakeClaude.ts";
import { FakeProvider } from "../test/fakeProvider.ts";
import { newStore, seedThread } from "../test/fixtures.ts";
import type { Reading, Seen } from "./reading.ts";
import { type OutsideStop, Stops } from "./stops.ts";
import { limitsView } from "./view.ts";

const MIN = 60_000;
const HOUR = 60 * MIN;
const rest = (ms = 25) => new Promise((r) => setTimeout(r, ms));

function setup(t: TestContext, patch: Partial<Settings> = {}) {
  const base = newStore();
  const { db, store } = base;
  const changes = new Changes();
  const dir = mkdtempSync(join(tmpdir(), "z7-limits-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const settings = new SettingsStore(db, changes, dir);
  settings.update({ stopAtFiveHours: 90, ...patch });
  let moved = 0;
  const now = () => Date.now() + moved;
  const claude = { says: null as Reading | Error | null, asked: 0 };
  const outside: OutsideStop[] = [];
  const five = (percent: number, inMs = 2 * HOUR): Reading => ({ plan: true, windows: [{ id: "five_hour", name: "5-hour limit", percent, resetsAt: new Date(now() + inMs).toISOString() }] });
  const open = () => {
    const provider = new FakeProvider();
    const limits = new Limits(db, settings, now);
    const read = async () => {
      claude.asked += 1;
      if (claude.says === null || claude.says instanceof Error) throw claude.says ?? new Error("nothing");
      return claude.says;
    };
    const stops: Stops = new Stops({ db, store, settings, limits, changes, now, read, outside: () => outside, runs: () => runs });
    const runs: RunManager = new RunManager({ db, store, stream: base.stream, provider, limits: stops, atOnce: () => settings.get().agentsAtOnce, retryMs: 5, stopGraceMs: 30, stepMs: 80 });
    t.after(async () => {
      stops.stop();
      await runs.shutdown();
    });
    return { provider, limits, stops, runs };
  };
  const app = open();
  const log = console.error;
  console.error = () => {};
  t.after(() => (console.error = log));
  let n = 0;
  return {
    ...base,
    ...app,
    settings,
    changes,
    claude,
    outside,
    five,
    now,
    open,
    /** Move the clock. */
    pass: (ms: number) => void (moved += ms),
    chat: () => {
      n += 1;
      return seedThread(store, { title: `Chat ${n}`, worktreePath: join(dir) + `/../` + dir.split("/").at(-1)! + "/".repeat(n) }).id;
    },
    send: (runs: RunManager, threadId: string, text: string) => runs.dispatch({ commandId: `s${(n += 1)}`, threadId, text }),
    event: (stops: Stops, share: number, inMs = 2 * HOUR) => stops.heard({ status: "allowed", rateLimitType: "five_hour", utilization: share, resetsAt: Math.round((now() + inMs) / 1000) }),
    last: (threadId: string) => store.getSnapshot(threadId, { window: false })!.runs.at(-1)!,
    runsOf: (threadId: string) => store.getSnapshot(threadId, { window: false })!.runs,
    notices: () => (db.prepare("SELECT title FROM limit_notices ORDER BY rowid").all() as { title: string }[]).map((r) => r.title),
  };
}
const isLimited = (r: { status: string; errorClass: string | null }) => r.status === "failed" && r.errorClass === "usage_limit";

test("off from the start: nobody's agents stop from an update alone", async (t) => {
  const h = setup(t, { stopAtFiveHours: null });
  h.event(h.stops, 0.99);
  assert.deepEqual([h.stops.hold(), h.notices()], [null, []]);
});

test("shortly before the mark it says so once for each window, at the mark everything stops", async (t) => {
  const h = setup(t);
  h.event(h.stops, 0.84);
  assert.deepEqual(h.notices(), []);
  h.event(h.stops, 0.86);
  // The same end, told a little different.
  h.event(h.stops, 0.88, 2 * HOUR + 40_000);
  assert.deepEqual(h.notices(), ["86% of Claude’s 5-hour limit is used"]);
  h.event(h.stops, 0.9);
  assert.match(h.stops.hold()!.text, /^Stopped at 90% of Claude’s 5-hour limit, as you set it\.$/);
  assert.equal(h.notices().at(-1), "All agents stopped");
  h.pass(3 * HOUR);
  h.claude.says = h.five(87, 5 * HOUR);
  await h.stops.tick();
  h.settings.update({ stopAtFiveHours: 90 });
  h.stops.look();
  assert.deepEqual([h.stops.hold(), h.notices().slice(2)], [null, ["The agents go on", "87% of Claude’s 5-hour limit is used"]]);
  assert.equal(recentNotices(h.db, h.now()).filter((n) => "page" in n.open).length, 2);
});

test("a running chat stops after its step, keeps what it said, and goes on once where it was", async (t) => {
  const h = setup(t);
  const id = h.chat();
  await h.send(h.runs, id, "one");
  const s = await h.provider.answering("one");
  s.say("half of it");
  s.emit("event", { type: "tool.started", toolUseId: "t1", name: "Edit", input: { file_path: "a.ts" } });
  h.event(h.stops, 0.95);
  await rest(20);
  assert.deepEqual([s.interrupts, h.last(id).status], [0, "running"], "the file is written to its end");
  // The next call waits, and does not keep it from ending.
  const next = h.runs.before(id, "t2");
  s.emit("event", { type: "tool.started", toolUseId: "t2", name: "Bash", input: { command: "ls" } });
  s.emit("event", { type: "tool.done", toolUseId: "t1", output: "ok", isError: false });
  await until(() => isLimited(h.last(id)), "it stops");
  assert.equal((await next)?.decision, "block");
  assert.equal(h.last(id).stopRequestedAt, null);
  assert.equal(h.store.getThread(id)!.runState, "limited");
  assert.ok(h.store.getSnapshot(id)!.items.some((i) => i.text === "half of it"));

  h.runs.checkLimits(h.now());
  assert.equal(h.runsOf(id).length, 1, "not before the reset");
  h.pass(2 * HOUR + MIN);
  h.claude.says = h.five(3);
  await h.stops.tick();
  await h.stops.tick();
  h.runs.checkLimits(h.now());
  h.runs.checkLimits(h.now());
  await until(() => h.runsOf(id).length === 2 && h.last(id).status === "running", "it goes on");
  assert.equal(h.last(id).source, "limit_resume");
  h.provider.sessions.at(-1)!.complete("done", "m2");
  await until(() => h.last(id).status === "completed", "the end");
  h.runs.checkLimits(h.now());
  await rest();
  assert.equal(h.runsOf(id).length, 2, "and never twice");
});

test("a step that doesn't end is cut off after a while; the helper of a chat is not waited for", async (t) => {
  const h = setup(t);
  const [a, b] = [h.chat(), h.chat()];
  await h.send(h.runs, a, "one");
  await h.send(h.runs, b, "two");
  (await h.provider.answering("one")).emit("event", { type: "tool.started", toolUseId: "t1", name: "Bash", input: { command: "sleep 999" } });
  (await h.provider.answering("two")).emit("event", { type: "tool.started", toolUseId: "h1", name: "Agent", input: {} });
  h.stops.stopAll();
  await until(() => isLimited(h.last(b)), "b");
  assert.equal(h.last(a).status, "running");
  await until(() => isLimited(h.last(a)), "a");
});

test("a chat that waits for an answer keeps its question, and stops after it", async (t) => {
  const h = setup(t);
  const id = h.chat();
  await h.send(h.runs, id, "one");
  const s = await h.provider.answering("one");
  s.emit("event", { type: "tool.started", toolUseId: "t1", name: "Bash", input: { command: "touch x" } });
  s.askFor("r1");
  h.stops.stopAll();
  await rest(120);
  assert.deepEqual([s.interrupts, h.last(id).status], [0, "waiting"]);
  const card = h.store.getSnapshot(id)!.items.find((i) => i.type === "approval_request")!;
  await h.runs.answerApproval(id, card.id, { choice: "once" });
  assert.equal(s.interrupts, 0);
  s.emit("event", { type: "tool.done", toolUseId: "t1", output: "", isError: false });
  await until(() => isLimited(h.last(id)), "it stops after the step");
});

test("new and waiting messages are kept, also one Claude did not have yet; they go on in order and as many as fit", async (t) => {
  const h = setup(t, { agentsAtOnce: 1 });
  const [a, b, c] = [h.chat(), h.chat(), h.chat()];
  let let_ = () => {};
  h.provider.beforeOpen = () => new Promise<void>((r) => (let_ = r));
  await h.send(h.runs, a, "one");
  await rest();
  h.event(h.stops, 0.95);
  let_();
  h.provider.beforeOpen = null;
  await until(() => h.last(a).status === "queued", "it waits");
  assert.equal((await h.send(h.runs, b, "two")).kind, "queued");
  await h.runs.dispatch({ commandId: "later:x:1", threadId: c, text: "three", source: "schedule" });
  h.runs.startWaiting();
  await rest();
  assert.equal(h.provider.sessions.filter((s) => s.current).length, 0);
  await assert.rejects(h.runs.sendWaitingNow(b, h.last(b).id), /All agents are stopped/);

  h.pass(3 * HOUR);
  h.claude.says = h.five(1);
  await h.stops.tick();
  for (const text of ["one", "two", "three"]) {
    const s = await h.provider.answering(text);
    assert.equal(h.runs.working(), 1);
    s.complete(text);
    await rest(10);
  }
});

test("several stopped chats go on in the order they began, no more at once than allowed", async (t) => {
  const h = setup(t, { agentsAtOnce: 3 });
  const ids = [h.chat(), h.chat(), h.chat()];
  for (const [i, id] of ids.entries()) {
    await h.send(h.runs, id, `m${i}`);
    await h.provider.answering(`m${i}`);
  }
  h.stops.stopAll();
  await until(() => ids.every((id) => isLimited(h.last(id))), "all stop");
  h.settings.update({ agentsAtOnce: 1 });
  h.stops.letGo();
  const order: string[] = [];
  for (let i = 0; i < 3; i++) {
    const busy = () => h.provider.sessions.filter((s) => s.current && !s.closed);
    await until(() => busy().some((s) => !order.includes(s.threadId)), "the next one goes on");
    assert.equal(busy().length, 1, "one at a time");
    const s = busy()[0]!;
    order.push(s.threadId);
    s.complete("ok", "m9");
    await rest();
  }
  assert.deepEqual(order, ids);
});

test("a chat the user stopped, archived or deleted meanwhile stays so", async (t) => {
  const h = setup(t);
  const ids = [h.chat(), h.chat(), h.chat()] as const;
  for (const [i, id] of ids.entries()) {
    await h.send(h.runs, id, `m${i}`);
    await h.provider.answering(`m${i}`);
  }
  h.event(h.stops, 0.95);
  await until(() => ids.every((id) => isLimited(h.last(id))), "all stop");
  await h.runs.stop(ids[0]);
  await h.runs.archive(ids[1], true);
  await h.runs.archive(ids[1], false);
  await h.runs.remove(ids[2]);
  h.pass(3 * HOUR);
  h.claude.says = h.five(1);
  await h.stops.tick();
  h.runs.checkLimits(h.now());
  await rest(40);
  assert.equal(h.provider.sessions.filter((s) => s.current && !s.closed).length, 0);
});

test("a Stop while it is about to stop counts as the user's", async (t) => {
  const h = setup(t);
  const id = h.chat();
  await h.send(h.runs, id, "one");
  (await h.provider.answering("one")).emit("event", { type: "tool.started", toolUseId: "t1", name: "Bash", input: {} });
  h.stops.stopAll();
  await h.runs.stop(id);
  await until(() => h.last(id).completedAt !== null, "the end");
  assert.equal(h.last(id).status, "interrupted");
  h.stops.letGo();
  await rest();
  assert.equal(h.runsOf(id).length, 1);
});

test("let go on before the step was over: it never stopped", async (t) => {
  const h = setup(t);
  const id = h.chat();
  await h.send(h.runs, id, "one");
  const s = await h.provider.answering("one");
  s.emit("event", { type: "tool.started", toolUseId: "t1", name: "Bash", input: {} });
  h.stops.stopAll();
  const next = h.runs.before(id, "t2");
  h.stops.letGo();
  assert.equal(await next, null);
  s.emit("event", { type: "tool.done", toolUseId: "t1", output: "", isError: false });
  await rest(120);
  assert.equal(s.interrupts, 0);
  s.complete("ok");
  await until(() => h.last(id).status === "completed", "the end");
});

test("closed and started again in the middle: it stays stopped, and goes on once when it is over", async (t) => {
  const h = setup(t);
  const [a, b] = [h.chat(), h.chat()];
  await h.send(h.runs, a, "one");
  await h.provider.answering("one");
  await h.send(h.runs, b, "two");
  const s = await h.provider.answering("two");
  s.emit("event", { type: "tool.started", toolUseId: "t1", name: "Bash", input: {} });
  h.event(h.stops, 0.95);
  await until(() => isLimited(h.last(a)), "a stops");
  h.stops.stop();
  await h.runs.shutdown();
  assert.equal(h.last(b).status, "running", "cut off with the app");

  const next = h.open();
  next.runs.recover();
  next.stops.start();
  await rest();
  assert.equal(next.provider.sessions.length, 0);
  assert.deepEqual([h.last(a).source, h.last(b).source, h.last(b).status], ["user", "restart_continue", "queued"]);
  // The computer slept through the reset, and Claude can't be asked.
  h.pass(40 * HOUR);
  for (let i = 0; i < 2; i++) await next.stops.tick();
  assert.notEqual(next.stops.hold(), null, "it asks a few times first");
  await next.stops.tick();
  next.runs.checkLimits(h.now());
  await until(() => next.provider.sessions.filter((x) => x.current).length === 2, "both go on");
  assert.deepEqual([h.runsOf(a).length, h.runsOf(b).length], [2, 2]);
});

test("a new window that is full from the start doesn't hold them: the percent was for once", async (t) => {
  const h = setup(t);
  const id = h.chat();
  await h.send(h.runs, id, "one");
  await h.provider.answering("one");
  h.event(h.stops, 0.95);
  await until(() => isLimited(h.last(id)), "it stops");
  h.pass(3 * HOUR);
  h.claude.says = h.five(97, 4 * HOUR);
  await h.stops.tick();
  await until(() => h.runsOf(id).length === 2, "it goes on");
  assert.deepEqual([h.stops.hold(), h.settings.get().stopAtFiveHours], [null, null]);
});

test("Claude still counts the old window when its time has come: it waits for the end Claude says", async (t) => {
  const h = setup(t);
  h.event(h.stops, 0.95);
  h.pass(2 * HOUR + MIN);
  h.claude.says = h.five(96, 5 * MIN);
  await h.stops.tick();
  assert.equal(h.stops.hold()!.until, (h.claude.says as { windows: Seen[] }).windows[0]!.resetsAt);
});

test("Claude itself is asked while a mark stops everything: a clock that was set back doesn't keep them waiting", async (t) => {
  const h = setup(t);
  h.event(h.stops, 0.95);
  h.pass(-5 * HOUR);
  h.claude.says = h.five(2);
  await h.stops.tick();
  assert.equal(h.stops.hold(), null);
});

test("the button waits for the user, not for a reset; one chat may go on alone, until the button is pressed again", async (t) => {
  const h = setup(t);
  const [a, b] = [h.chat(), h.chat()];
  for (const id of [a, b]) {
    await h.send(h.runs, id, id);
    await h.provider.answering(id);
  }
  h.stops.stopAll();
  await until(() => isLimited(h.last(a)) && isLimited(h.last(b)), "both stop");
  h.pass(100 * HOUR);
  await h.stops.tick();
  h.runs.checkLimits(h.now());
  await rest();
  assert.deepEqual([h.stops.hold()?.waits, h.runsOf(a).length], [true, 1]);
  await h.stops.goOn(a);
  await until(() => h.last(a).status === "running", "a goes on");
  assert.deepEqual([h.runsOf(b).length, h.stops.hold(a), h.stops.hold(b)?.why], [1, null, "you"]);
  h.stops.stopAll();
  await until(() => isLimited(h.last(a)), "a stops too");
  h.stops.letGo();
  await until(() => h.last(a).status === "running" && h.last(b).status === "running", "all go on");
});

const WEEK = { id: "seven_day", name: "Weekly limit" };
const marks = (h: ReturnType<typeof setup>) => [h.settings.get().stopAtFiveHours, h.settings.get().stopAtWeek];

test("a percent counts once: reached, it is empty again in the same step, and stops nothing any more", async (t) => {
  const h = setup(t);
  let told = 0;
  h.changes.listen((what) => void (what === "settings" && (told += 1)));
  h.event(h.stops, 0.95);
  assert.deepEqual([marks(h), h.stops.all().map((s) => s.why), told], [[null, null], ["five_hour"], 1]);
  assert.deepEqual(h.stops.last().map(({ at, ...l }) => [l, Math.abs(Date.parse(at) - Date.parse(h.stops.hold()!.since)) < 1000]), [[{ why: "five_hour", mark: 90 }, true]]);
  // More of the same window, at the same moment and later.
  h.event(h.stops, 0.96);
  h.event(h.stops, 0.97);
  h.stops.look(true);
  assert.equal(h.notices().filter((n) => n === "All agents stopped").length, 1);
  h.pass(3 * HOUR);
  h.claude.says = h.five(1, 4 * HOUR);
  await h.stops.tick();
  assert.equal(h.stops.hold(), null);
  h.event(h.stops, 0.99, 4 * HOUR);
  await h.stops.tick();
  assert.deepEqual([h.stops.hold(), marks(h), h.stops.last()[0]!.mark], [null, [null, null], 90], "not in the next window either");
});

test("let go on earlier doesn't bring it back; only a new one stops again, also below what is used", async (t) => {
  const h = setup(t);
  h.event(h.stops, 0.95);
  h.stops.letGo();
  h.event(h.stops, 0.97);
  h.stops.look(true);
  assert.deepEqual([h.stops.hold(), marks(h)], [null, [null, null]]);
  h.settings.update({ stopAtFiveHours: 96 });
  h.stops.look(true);
  assert.deepEqual([h.stops.hold()?.text, marks(h)], ["Stopped at 96% of Claude’s 5-hour limit, as you set it.", [null, null]]);
  // A new one while it is stopped: the stop is the newer one, and there is still one.
  h.settings.update({ stopAtFiveHours: 50 });
  h.stops.look(true);
  assert.deepEqual([h.stops.all().map((s) => s.text), marks(h)], [["Stopped at 50% of Claude’s 5-hour limit, as you set it."], [null, null]]);
  // One that is not reached yet stays for later, and doesn't end the stop.
  h.settings.update({ stopAtFiveHours: 99 });
  h.stops.look(true);
  assert.deepEqual([h.stops.all().length, marks(h)], [1, [99, null]]);
});

test("a percent that was not reached stays when the limit starts again", async (t) => {
  const h = setup(t);
  h.event(h.stops, 0.7);
  h.pass(3 * HOUR);
  h.claude.says = h.five(2, 5 * HOUR);
  await h.stops.ask();
  assert.deepEqual([h.stops.hold(), marks(h)], [null, [90, null]]);
  h.event(h.stops, 0.9, 5 * HOUR);
  assert.deepEqual([h.stops.hold()?.why, marks(h)], ["five_hour", [null, null]]);
});

test("both limits: only the one that is reached is emptied; both at once are both emptied and one stop doesn't outlast the other", async (t) => {
  const h = setup(t, { stopAtWeek: 80 });
  const ends = new Date(h.now() + 50 * HOUR).toISOString();
  const both = (five: number, week: number): Reading => ({ plan: true, windows: [...(h.five(five) as { windows: Seen[] }).windows, { ...WEEK, percent: week, resetsAt: ends }] });
  h.claude.says = both(95, 79);
  await h.stops.ask();
  assert.deepEqual([h.stops.all().map((s) => s.why), marks(h)], [["five_hour"], [null, 80]]);
  h.stops.letGo();
  h.settings.update({ stopAtFiveHours: 90 });
  h.claude.says = both(95, 81);
  await h.stops.ask();
  assert.deepEqual([h.stops.all().map((s) => s.why).sort(), marks(h), h.stops.last().length], [["five_hour", "seven_day"], [null, null], 2]);
  h.pass(3 * HOUR);
  h.claude.says = both(1, 81);
  await h.stops.tick();
  assert.deepEqual(h.stops.all().map((s) => s.why), ["seven_day"], "the week still holds them");
});

test("once also across a restart: the stop stays, the percent stays empty, and nothing stops again after it", async (t) => {
  const h = setup(t);
  const id = h.chat();
  await h.send(h.runs, id, "one");
  await h.provider.answering("one");
  h.event(h.stops, 0.95);
  await until(() => isLimited(h.last(id)), "it stops");
  h.stops.stop();
  await h.runs.shutdown();
  const next = h.open();
  next.runs.recover();
  next.stops.start();
  assert.deepEqual([next.stops.hold()?.why, marks(h)], ["five_hour", [null, null]]);
  h.pass(3 * HOUR);
  h.claude.says = h.five(1, 5 * HOUR);
  await next.stops.tick();
  await until(() => h.runsOf(id).length === 2, "it goes on");
  h.event(next.stops, 0.99, 5 * HOUR);
  await rest(40);
  assert.deepEqual([next.stops.hold(), h.runsOf(id).length, h.last(id).status, h.notices().filter((n) => n === "All agents stopped").length], [null, 2, "running", 1]);
});

test("switched off that it goes on by itself: it waits for a click, also what Claude itself refused", async (t) => {
  const h = setup(t, { goOnAfterReset: false });
  const [a, b] = [h.chat(), h.chat()];
  await h.send(h.runs, b, "two");
  (await h.provider.answering("two")).end({ status: "failed", failure: { kind: "usage_limit", message: "limit", resetAt: new Date(Date.now() + HOUR).toISOString() } });
  await h.send(h.runs, a, "one");
  await h.provider.answering("one");
  h.event(h.stops, 0.95);
  await until(() => isLimited(h.last(a)) && isLimited(h.last(b)), "both stop");
  h.pass(3 * HOUR);
  h.claude.says = h.five(1);
  await h.stops.tick();
  h.runs.checkLimits(h.now());
  await rest();
  assert.deepEqual([h.stops.hold()?.waits, h.stops.hold()?.until, h.runsOf(a).length, h.runsOf(b).length], [true, null, 1, 1]);
  h.stops.letGo();
  await until(() => h.runsOf(a).length === 2 && h.runsOf(b).length === 2, "both go on");
});

test("one chat goes on after Claude's limit because the user said so, also where that is switched off, or after they said no", async (t) => {
  const h = setup(t, { goOnAfterReset: false });
  const [a, b] = [h.chat(), h.chat()];
  const resetAt = new Date(Date.now() + HOUR).toISOString();
  for (const [id, text] of [[a, "one"], [b, "two"]] as const) {
    await h.send(h.runs, id, text);
    (await h.provider.answering(text)).end({ status: "failed", failure: { kind: "usage_limit", message: "limit", resetAt } });
    await until(() => isLimited(h.last(id)), "it stops");
  }
  await h.send(h.runs, a, "and then this");
  await h.runs.stop(a);
  assert.equal(h.last(a).queueHeld, true);
  await h.stops.resume(a);
  assert.deepEqual([h.runsOf(a)[0]!.goesOn, h.runsOf(a)[0]!.stopRequestedAt, h.last(a).queueHeld], [true, null, false]);
  h.runs.checkLimits(Date.now() + HOUR - 1000);
  await rest();
  assert.equal(h.runsOf(a).length, 2, "not before the reset");
  h.runs.checkLimits(Date.now() + HOUR + 1000);
  await until(() => h.runsOf(a).length === 3, "it goes on");
  await rest();
  assert.equal(h.runsOf(b).length, 1, "the other one waits for the user");
  await assert.rejects(h.stops.resume(h.chat()), /no longer waits for a limit/);
});

test("money stops nobody, however much it is", async (t) => {
  const h = setup(t);
  h.limits.spent("x", 100_000);
  h.stops.look();
  await h.stops.tick();
  assert.deepEqual([h.stops.hold(), h.notices(), h.limits.today()], [null, [], 100_000]);
});

test("no plan, no answer, and an old number: it says so, and stops nobody", async (t) => {
  const h = setup(t);
  h.claude.says = new Error("the method is gone");
  await h.stops.ask();
  assert.match(h.stops.windows().problem!, /didn’t say how much/);
  h.event(h.stops, 0.4);
  await h.stops.ask();
  assert.deepEqual([h.stops.windows().windows[0]!.percent, h.stops.hold()], [40, null], "what it said last stays, with its age");
  h.pass(3 * HOUR);
  assert.deepEqual([h.stops.windows().windows[0]!.percent, h.stops.windows().windows[0]!.resetsAt], [null, null], "it began anew");
  h.event(h.stops, 0.95);
  assert.notEqual(h.stops.hold(), null);
  // One may still be on its way.
  await h.stops.ask();
  h.claude.says = { plan: false };
  await h.stops.ask();
  assert.deepEqual([h.stops.hold(), h.stops.windows().windows], [null, []], "another sign-in has no such limit");
  assert.match(h.stops.windows().problem!, /can’t work with this sign-in/);
  assert.equal(h.stops.windows().works, false);
});

test("it is asked now and then only while a mark is set and somebody works", async (t) => {
  const h = setup(t);
  h.claude.says = h.five(10);
  await h.stops.tick();
  assert.equal(h.claude.asked, 0);
  await h.send(h.runs, h.chat(), "one");
  await h.provider.answering("one");
  await h.stops.tick();
  await h.stops.tick();
  assert.equal(h.claude.asked, 1);
  h.pass(4 * MIN);
  await h.stops.tick();
  assert.equal(h.claude.asked, 2);
});

test("questions to Claude outside of the chats: new ones are refused with the reason, one on its way is asked again when it goes on", async (t) => {
  const h = setup(t);
  const asked: string[] = [];
  const ask = ((i) => {
    asked.push(i.prompt);
    return new Promise((yes, no) => {
      i.signal!.addEventListener("abort", () => no(new Error("cut off")));
      if (asked.length > 1) yes("answer" as never);
    });
  }) as AskClaude;
  const jobs = new Jobs(h.db, h.changes, h.limits, ask);
  jobs.gate = h.stops;
  const job = (commandId: string) => jobs.start({ commandId, kind: "agent", projectId: null, asked: {}, costs: "x", work: (a) => a({ system: "", prompt: "p", schema: {} }) });
  const j = job("c1");
  await rest(5);
  h.stops.stopAll();
  await rest(5);
  assert.deepEqual([asked.length, jobs.get(j.id).status], [1, "running"]);
  assert.throws(() => job("c2"), /You stopped all agents\. Everything that uses Claude waits\. Open Limits/);
  await assert.rejects(jobs.asker("db", new AbortController().signal)({ system: "", prompt: "p", schema: {} }), /You stopped all agents/);
  h.stops.letGo();
  assert.equal((await jobs.ended(j.id)).result, "answer");
});

test("the page: who is stopped and until when, who used the most, and nothing about the user's own terminal programs", async (t) => {
  const h = setup(t);
  const [a, b] = [h.chat(), h.chat()];
  await h.send(h.runs, a, "one");
  await h.provider.answering("one");
  h.event(h.stops, 0.95);
  await until(() => isLimited(h.last(a)) && h.runs.working() === 0, "a stops");
  await h.send(h.runs, b, "two");
  h.db.prepare("UPDATE runs SET cost_usd = 2 WHERE thread_id = ?").run(a);
  const v = limitsView({ db: h.db, limits: h.limits, stops: h.stops, runs: h.runs });
  const at = h.stops.hold()!.until;
  assert.deepEqual(v.held.map((c) => [c.threadId, c.state, c.goesOnAt]).sort(), [[a, "Stopped", at], [b, "A message waits", at]].sort());
  assert.deepEqual([v.working, v.works, v.windows[0]!.percent, v.last.map((l) => [l.why, l.mark])], [0, true, 95, [["five_hour", 90]]]);
});

test("a reason of this computer beside a limit: each ends by itself, and what waited goes on once when the last one is over", async (t) => {
  const h = setup(t, { goOnAfterReset: false });
  const id = h.chat();
  await h.send(h.runs, id, "one");
  await h.provider.answering("one");
  h.outside.push({ why: "offline", text: "No connection.", ends: "the connection is back", until: null });
  h.stops.look();
  await until(() => isLimited(h.last(id)), "it stops");
  assert.match(h.stops.refusal()!, /No connection\. Everything that uses Claude waits until the connection is back\./);
  assert.deepEqual([h.stops.hold()?.waits, h.stops.hold()?.ends], [false, "the connection is back"]);
  h.event(h.stops, 0.95);
  h.outside.length = 0;
  h.stops.look();
  assert.deepEqual([h.stops.hold()?.why, h.runsOf(id).length], ["five_hour", 1]);
  h.stops.letGo();
  await until(() => h.runsOf(id).length === 2, "it goes on");
  h.stops.look();
  await rest();
  assert.equal(h.runsOf(id).length, 2);
  // Let go, it counts again only after it was over once.
  h.outside.push({ why: "offline", text: "No connection.", ends: "x", until: null });
  h.stops.look();
  h.stops.letGo();
  h.stops.look();
  assert.equal(h.stops.hold(), null);
  h.outside.length = 0;
  h.stops.look();
  h.outside.push({ why: "offline", text: "No connection.", ends: "x", until: null });
  h.stops.look();
  assert.equal(h.stops.hold()?.why, "offline");
});

test("a limit is one account's: a chat with another one goes on, and one that was stopped goes on when it gets another", async (t) => {
  const h = setup(t);
  const accounts = new Map<string, string>();
  let usual = "main";
  const stops: Stops = new Stops({ db: h.db, store: h.store, settings: h.settings, limits: h.limits, changes: h.changes, now: h.now, read: async () => ({ plan: false }), runs: () => runs, accountOf: (id) => accounts.get(id ?? "") ?? usual });
  const provider = new FakeProvider();
  const runs: RunManager = new RunManager({ db: h.db, store: h.store, stream: h.stream, provider, limits: stops, atOnce: () => 4, retryMs: 5, stopGraceMs: 30, stepMs: 80 });
  t.after(async () => (stops.stop(), await runs.shutdown()));
  const [a, b] = [h.chat(), h.chat()];
  accounts.set(b, "two");
  await h.send(runs, a, "go");
  await provider.answering("go");
  h.event(stops, 0.95);
  assert.deepEqual([stops.hold(a)?.why, stops.hold(b), stops.hold()?.why], ["five_hour", null, "five_hour"]);
  await until(() => isLimited(h.last(a)), "stopped");
  accounts.set(a, "two");
  stops.moved([a]);
  await until(() => h.runsOf(a).length === 2, "goes on with the other account");
  usual = "two";
  assert.equal(stops.hold(), null);
  // The numbers of the two are kept apart.
  assert.deepEqual([stops.known("main").map((w) => w.percent), stops.known("two")], [[95], []]);
});
