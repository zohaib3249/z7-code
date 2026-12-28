// This computer is made up: its battery, network, disk and memory are set by the test, and so is the clock. The chats and what stops them are real.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Limits } from "../guardrails/limits.ts";
import { Changes } from "../lib/changes.ts";
import { Stops } from "../limits/stops.ts";
import { recentNotices } from "../notices/notices.ts";
import { RunManager } from "../runs/RunManager.ts";
import { SettingsStore } from "../settings/store.ts";
import type { Settings } from "../settings/types.ts";
import { until } from "../test/fakeClaude.ts";
import { FakeProvider } from "../test/fakeProvider.ts";
import { newStore, seedThread } from "../test/fixtures.ts";
import { Computer } from "./computer.ts";
import { noNewCopy, takesRoom } from "./room.ts";
import type { Power } from "./senses.ts";

const MIN = 60_000;
const rest = (ms = 25) => new Promise((r) => setTimeout(r, ms));

async function setup(t: TestContext, patch: Partial<Settings> = {}, power: Power | null = { percent: 80, onPower: false, lowPower: false }) {
  const base = newStore();
  const { db, store } = base;
  const changes = new Changes();
  const dir = mkdtempSync(join(tmpdir(), "z7-computer-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const settings = new SettingsStore(db, changes, dir);
  settings.update(patch);
  let moved = 0;
  const now = () => Date.now() + moved;
  const mac = { power, pressure: 1 as number | null, free: 100e9 as number | null, addresses: "10.0.0.2", up: true, broken: false, reads: 0, holds: 0, started: 0 };
  const lid = { allowed: false, refuses: false, holds: 0, tidied: 0 };
  const read = <T>(what: T): Promise<T> => ((mac.reads += 1), mac.broken ? Promise.reject(new Error("broken")) : Promise.resolve(what));
  const open = async () => {
    const provider = new FakeProvider();
    const limits = new Limits(db, settings, now);
    const computer: Computer = new Computer({
      db,
      settings,
      changes,
      now,
      env: {},
      folders: () => [dir],
      senses: { power: () => read(mac.power), pressure: () => read(mac.pressure), free: () => read(mac.free), addresses: () => mac.addresses, reach: async () => mac.up },
      startHolder: () => {
        mac.holds += 1;
        mac.started += 1;
        let end = () => {};
        const gone = new Promise<void>((r) => (end = () => ((mac.holds -= 1), (end = () => {}), r())));
        return { end: () => end(), gone };
      },
      lid: {
        allowed: () => lid.allowed,
        ask: async () => {
          if (lid.refuses) throw new Error("no");
          lid.allowed = true;
        },
        giveBack: async () => {
          assert.equal(lid.holds, 0, "it still needs the permission");
          lid.allowed = false;
        },
        tidy: async () => void (lid.tidied += 1),
        hold: () => {
          lid.holds += 1;
          let end = () => {};
          const gone = new Promise<void>((r) => (end = () => ((lid.holds -= 1), (end = () => {}), r())));
          return { end: () => setImmediate(() => end()), gone };
        },
      },
      stops: () => stops,
      runs: () => runs,
    });
    const stops: Stops = new Stops({ db, store, settings, limits, changes, now, read: () => Promise.reject(new Error("not asked")), outside: () => computer.outside(), runs: () => runs });
    const runs: RunManager = new RunManager({ db, store, stream: base.stream, provider, limits: stops, atOnce: () => computer.atOnce(settings.get().agentsAtOnce), unreachable: () => computer.network.lost(), retryMs: 5, stopGraceMs: 30, stepMs: 80 });
    await computer.start();
    runs.recover();
    stops.start();
    computer.follow();
    const close = async () => {
      stops.stop();
      computer.stop();
      await runs.shutdown();
    };
    t.after(close);
    return { provider, computer, stops, runs, close };
  };
  const log = console.error;
  console.error = () => {};
  t.after(() => (console.error = log));
  const app = await open();
  let n = 0;
  return {
    ...base,
    app,
    open,
    settings,
    mac,
    lid,
    now,
    /** Time goes by, a look every few seconds. */
    pass: async (seconds: number, on = app) => {
      for (let s = 0; s < seconds; s += 5) {
        moved += 5000;
        await on.computer.tick();
      }
      await rest(5);
    },
    sleep: (ms: number) => void (moved += ms),
    chat: () => {
      n += 1;
      return seedThread(store, { title: `Chat ${n}`, worktreePath: dir + "/".repeat(n) }).id;
    },
    send: (threadId: string, text: string, on = app) => on.runs.dispatch({ commandId: `s${(n += 1)}`, threadId, text }),
    last: (threadId: string) => store.getSnapshot(threadId, { window: false })!.runs.at(-1)!,
    count: (threadId: string) => store.getSnapshot(threadId, { window: false })!.runs.length,
    titles: () => (db.prepare("SELECT title FROM limit_notices ORDER BY rowid").all() as { title: string }[]).map((r) => r.title),
  };
}
const waits = (r: { status: string; errorClass: string | null }) => r.status === "failed" && r.errorClass === "usage_limit";
const battery = (percent: number, onPower = false): Power => ({ percent, onPower, lowPower: false });

test("low battery: a word before, then everything waits after its step, and goes on once on power", async (t) => {
  const h = await setup(t);
  const [a, b] = [h.chat(), h.chat()];
  await h.send(a, "one");
  const s = await h.app.provider.answering("one");
  s.emit("event", { type: "tool.started", toolUseId: "t1", name: "Edit", input: { file_path: "a.ts" } });
  h.mac.power = battery(17);
  await h.pass(120);
  assert.deepEqual([h.titles(), h.app.stops.hold()], [["The battery is at 17%"], null]);
  h.mac.power = battery(14);
  await h.pass(120);
  assert.equal(h.app.stops.hold()?.why, "battery");
  assert.equal(h.last(a).status, "running", "the file is written to its end");
  s.emit("event", { type: "tool.done", toolUseId: "t1", output: "ok", isError: false });
  await until(() => waits(h.last(a)), "it stops");
  await h.send(b, "two");
  assert.equal(h.last(b).status, "queued");
  assert.match(h.app.computer.view().line!.text, /^This Mac runs on battery and is below your mark of 15%\. Agents wait and go on by themselves once it has power again\.$/);

  // Around the mark nothing begins and stops again and again.
  for (const p of [15, 14, 16, 15, 19, 14]) {
    h.mac.power = battery(p);
    await h.pass(65);
    assert.equal(h.app.stops.hold()?.why, "battery", `at ${p}%`);
  }
  assert.equal(h.titles().filter((x) => x === "All agents stopped").length, 1);
  h.mac.power = battery(14, true);
  await h.pass(10);
  await until(() => h.count(a) === 2 && h.last(b).status === "running", "both go on");
  await h.pass(120);
  assert.deepEqual([h.count(a), h.last(a).source, h.app.stops.hold()], [2, "limit_resume", null]);
  assert.equal(h.titles().at(-1), "The agents go on");
  assert.ok(recentNotices(h.db, h.now()).some((n) => "page" in n.open && n.open.page === "computer"));
});

test("on power, without a battery, with the mark off, or when it can't be read, nothing stops", async (t) => {
  for (const [patch, power] of [[{}, battery(1, true)], [{}, null], [{ stopAtBattery: null }, battery(2)]] as const) {
    const h = await setup(t, patch, power);
    await h.pass(600);
    assert.equal(h.app.stops.hold(), null);
  }
  const h = await setup(t, {}, battery(12));
  assert.equal(h.app.stops.hold()?.why, "battery");
  h.mac.broken = true;
  await h.pass(30);
  assert.equal(h.app.stops.hold()?.why, "battery", "once can happen");
  await h.pass(65);
  assert.deepEqual([h.app.stops.hold(), h.app.computer.view().battery], [null, null]);
});

test("go on anyway holds until the battery was charged once; the switch about limits changes nothing here", async (t) => {
  const h = await setup(t, { goOnAfterReset: false }, battery(12));
  h.app.stops.letGo();
  await h.pass(130);
  assert.equal(h.app.stops.hold(), null);
  h.mac.power = battery(30, true);
  await h.pass(65);
  h.mac.power = battery(12);
  await h.pass(305);
  assert.deepEqual([h.app.stops.hold()?.why, h.app.stops.hold()?.waits], ["battery", false]);
  h.mac.power = battery(20);
  await h.pass(65);
  assert.equal(h.app.stops.hold(), null, "clearly above the mark");
});

test("battery and a stop of the user at once: it goes on when both are over; what the user stopped stays stopped", async (t) => {
  const h = await setup(t);
  const [a, b] = [h.chat(), h.chat()];
  await h.send(a, "one");
  await h.send(b, "two");
  await h.app.provider.answering("one");
  await h.app.provider.answering("two");
  h.mac.power = battery(5);
  await h.pass(65);
  await until(() => waits(h.last(a)) && waits(h.last(b)), "both stop");
  h.app.stops.stopAll();
  await h.app.runs.stop(b);
  h.mac.power = battery(5, true);
  await h.pass(65);
  assert.deepEqual([h.app.stops.hold()?.why, h.count(a)], ["you", 1]);
  h.app.stops.letGo();
  await until(() => h.count(a) === 2, "a goes on");
  await h.pass(65);
  assert.equal(h.count(b), 1);
});

test("closed while the battery was low: after the start it still waits, and goes on once when there is power", async (t) => {
  const h = await setup(t);
  const a = h.chat();
  await h.send(a, "one");
  await h.app.provider.answering("one");
  h.mac.power = battery(10);
  await h.pass(65);
  await until(() => waits(h.last(a)), "it stops");
  await h.app.close();
  h.mac.power = battery(17);
  const again = await h.open();
  await h.pass(65, again);
  assert.deepEqual([again.stops.hold()?.why, h.count(a)], ["battery", 1], "17% is not clearly above");
  await again.close();
  h.mac.power = battery(17, true);
  const third = await h.open();
  await until(() => h.count(a) === 2, "it goes on");
  await h.pass(65, third);
  assert.equal(h.count(a), 2);
});

test("an answer broke off without a connection: it waits, new messages wait, and it goes on once", async (t) => {
  const h = await setup(t);
  const [a, b] = [h.chat(), h.chat()];
  h.app.computer.network.worked();
  await rest(5);
  await h.send(a, "one");
  const s = await h.app.provider.answering("one");
  h.mac.up = false;
  s.end({ status: "failed", failure: { kind: "unreachable", message: "x" } });
  await until(() => waits(h.last(a)), "it waits");
  assert.equal(h.store.getThread(a)!.runState, "limited");
  assert.match(h.last(a).errorText!, /internet can’t be reached/);
  await h.send(b, "two");
  assert.equal(h.last(b).status, "queued");
  assert.equal(h.app.computer.isOffline(), true);
  await h.pass(600);
  assert.equal(h.count(a), 1);
  h.mac.up = true;
  await h.pass(70);
  await until(() => h.count(a) === 2 && h.last(b).status === "running", "both go on");
  await h.pass(60);
  assert.deepEqual([h.count(a), h.app.computer.isOffline()], [2, false]);
});

test("Claude says it is not reached while it tries again: all wait before anything has failed", async (t) => {
  const h = await setup(t);
  const a = h.chat();
  h.app.computer.network.worked();
  await rest(5);
  await h.send(a, "one");
  await h.app.provider.answering("one");
  h.mac.up = false;
  h.app.computer.network.failed(true);
  await h.pass(20);
  await until(() => waits(h.last(a)), "it waits");
  assert.ok(h.titles().includes("This computer is offline"));
  // The user doesn't want it any more.
  await h.app.runs.stop(a);
  h.mac.up = true;
  await h.pass(70);
  assert.deepEqual([h.count(a), h.app.stops.hold()], [1, null]);
});

test("the Mac stays awake while something works and a minute longer, never two at once, and not for what waits", async (t) => {
  const h = await setup(t);
  await h.pass(60);
  assert.equal(h.mac.started, 0);
  const a = h.chat();
  await h.send(a, "one");
  const s = await h.app.provider.answering("one");
  await h.pass(300);
  assert.deepEqual([h.mac.holds, h.mac.started, h.app.computer.view().awake.why], [1, 1, "1 agent works"]);
  s.complete("done");
  await until(() => h.app.runs.working() === 0, "the end");
  await h.pass(40);
  await h.send(a, "two");
  const s2 = await h.app.provider.answering("two");
  await h.pass(60);
  assert.equal(h.mac.started, 1, "no pause between two answers");
  // It asks: nothing works until the user answers.
  s2.askFor("r1");
  await until(() => h.app.runs.working() === 0, "it asks");
  await h.pass(70);
  assert.equal(h.mac.holds, 0);
  h.settings.update({ stayAwake: "always", displayToo: true });
  await rest(5);
  assert.equal(h.mac.holds, 1);
  h.settings.update({ stayAwake: "never" });
  await rest(5);
  assert.equal(h.mac.holds, 0);
  h.settings.update({ stayAwake: "always" });
  h.mac.power = battery(14);
  await h.pass(65);
  assert.equal(h.mac.holds, 0, "not on a low battery");
});

test("with the lid closed too: only with the permission, only while it is kept awake, and given back at the end", async (t) => {
  const h = await setup(t, { stayAwake: "always" });
  const { computer } = h.app;
  h.lid.refuses = true;
  await assert.rejects(computer.setLid(true));
  assert.deepEqual([h.settings.get().lidToo, h.lid.holds, computer.view().awake.lid?.on], [false, 0, false]);
  h.lid.refuses = false;
  await computer.setLid(true);
  assert.deepEqual([h.lid.holds, computer.view().awake.lid], [1, { on: true, problem: null }]);
  h.settings.update({ stayAwake: "never" });
  await rest();
  assert.equal(h.lid.holds, 0);
  h.settings.update({ stayAwake: "always" });
  await rest();
  assert.equal(h.lid.holds, 1);
  h.mac.power = battery(14);
  await h.pass(65);
  await rest();
  assert.equal(h.lid.holds, 0, "not on a low battery");
  h.mac.power = battery(80);
  await h.pass(65);
  assert.equal(h.lid.holds, 1);
  await computer.setLid(false);
  assert.deepEqual([h.lid.holds, h.lid.allowed, h.settings.get().lidToo], [0, false, false]);
});

test("awake for a program of a chat and for what is planned soon, not for what is due later or stuck", async (t) => {
  const h = await setup(t);
  const a = h.chat();
  const at = (min: number) => new Date(h.now() + min * MIN).toISOString();
  const plan = (id: string, next: string) => h.db.prepare("INSERT INTO laters (id, thread_id, by, text, attachments_json, comments_json, next_at, created_at) VALUES (?, ?, 'you', 'x', '[]', '[]', ?, ?)").run(id, a, next, at(0));
  plan("far", at(120));
  plan("stuck", at(-60));
  await h.pass(10);
  assert.equal(h.mac.holds, 0);
  plan("soon", at(20));
  await h.pass(10);
  assert.equal(h.mac.holds, 1);
  assert.match(h.app.computer.view().awake.why!, /^Something is planned for /);
  h.app.stops.stopAll();
  await h.pass(70);
  assert.equal(h.mac.holds, 0, "it would only wait");
  h.db.prepare("INSERT INTO chat_programs (id, thread_id, by, name, command, folder, state, started_at) VALUES ('p', ?, 'you', 'dev', 'x', '', 'running', ?)").run(a, at(0));
  await h.pass(10);
  assert.equal(h.mac.holds, 1);
});

test("short of memory: those at work go on, no further ones start, also after one odd number; the user can start them anyway", async (t) => {
  const h = await setup(t);
  const [a, b, c] = [h.chat(), h.chat(), h.chat()];
  await h.send(a, "one");
  await h.app.provider.answering("one");
  h.mac.pressure = 4;
  await h.pass(35);
  h.mac.pressure = 2;
  await h.pass(65);
  assert.equal(h.app.computer.view().memory, "tight");
  h.mac.pressure = 4;
  await h.pass(65);
  await h.send(b, "two");
  assert.deepEqual([h.last(a).status, h.last(b).status, h.app.computer.view().line?.past], ["running", "queued", "memory"]);
  h.app.computer.goOnWithShortMemory();
  await until(() => h.last(b).status === "running", "anyway");
  h.mac.pressure = 1;
  await h.pass(65);
  h.mac.pressure = 4;
  await h.pass(65);
  await h.send(c, "three");
  assert.equal(h.last(c).status, "queued", "it counts again");
  h.mac.pressure = null;
  await h.pass(100);
  await until(() => h.last(c).status === "running", "not known is no reason");
});

test("a disk that is almost full: no new copy, those that exist go on; it is said once", async (t) => {
  const h = await setup(t);
  h.mac.free = 9e9;
  await h.pass(65);
  h.mac.free = 10.5e9;
  await h.pass(65);
  h.mac.free = 9.9e9;
  await h.pass(65);
  assert.deepEqual([h.titles(), h.app.computer.view().disk?.level, h.app.computer.view().line], [["The disk is getting full"], "low", null]);
  assert.equal(await h.app.computer.noRoom("x"), null);
  h.mac.free = 2e9;
  h.sleep(11_000);
  await assert.rejects(noNewCopy({ workspaceKind: "new", worktreePath: "/not/there" }, h.app.computer), /Only 2 GB are free on this disk, so no new copy of the repo is made\. Free some space/);
  await noNewCopy({ workspaceKind: "new", worktreePath: tmpdir() }, h.app.computer);
  await noNewCopy({ workspaceKind: "existing", worktreePath: null }, h.app.computer);
  await h.pass(65);
  assert.match(h.app.computer.view().line!.text, /^Only 2 GB are free/);
  h.mac.free = null;
  await h.pass(65);
  assert.deepEqual([h.app.computer.view().disk, h.app.computer.view().line], [null, null]);
});

test("which commands take room", () => {
  for (const c of ["npm install", "cd a && pnpm i", "yarn", "pip3 install x", "uv pip install x", "git clone https://x", "git -C a worktree add ../b", "brew install jq"]) assert.equal(takesRoom(c), true, c);
  for (const c of ["npm test", "git status", "ls install", "yarn test", "git commit -m 'add x'", "npm run add-user"]) assert.equal(takesRoom(c), false, c);
});

test("fewer agents at once while the battery gets low or the Mac saves power, never more than the setting", async (t) => {
  const h = await setup(t, { agentsAtOnce: 6 }, battery(24));
  assert.equal(h.app.computer.atOnce(6), 2);
  h.mac.power = { percent: 90, onPower: false, lowPower: true };
  await h.pass(65);
  assert.deepEqual([h.app.computer.atOnce(6), h.app.computer.atOnce(1)], [2, 1]);
  h.mac.power = battery(24, true);
  await h.pass(65);
  assert.equal(h.app.computer.atOnce(6), 6);
});

test("after sleep everything is read anew before anything is decided", async (t) => {
  const h = await setup(t, {}, battery(60));
  h.mac.power = battery(9);
  h.sleep(8 * 60 * MIN);
  await h.app.computer.tick();
  assert.equal(h.app.stops.hold()?.why, "battery");
});

test("idle, it reads the battery twelve times an hour and the memory never", async (t) => {
  const h = await setup(t, {}, battery(80, true));
  h.mac.reads = 0;
  await h.pass(3600);
  // One look at the disk each minute is a call to the system, no program.
  assert.ok(h.mac.reads <= 12 + 61, String(h.mac.reads));
});

test("a tool that hangs holds up neither the start nor the rest", async (t) => {
  const h = await setup(t);
  const never = new Computer({ db: h.db, settings: h.settings, changes: new Changes(), env: {}, folders: () => [], startHolder: null, senses: { power: () => new Promise(() => {}), pressure: async () => null, free: async () => null, addresses: () => null, reach: async () => true }, stops: () => h.app.stops, runs: () => h.app.runs });
  const began = Date.now();
  await never.start();
  assert.ok(Date.now() - began < 4000);
  assert.deepEqual([never.outside(), never.atOnce(4), never.view().battery], [[], 4, null]);
  never.stop();
});
