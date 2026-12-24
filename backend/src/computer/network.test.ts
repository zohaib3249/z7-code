import { test } from "node:test";
import assert from "node:assert/strict";
import { Network } from "./network.ts";
import type { Place } from "./senses.ts";

const [CLAUDE, OTHER] = [{ host: "claude", port: 443 }, { host: "github", port: 443 }];
function setup({ claude = CLAUDE as Place | null, other = OTHER as Place | null, addresses = "10.0.0.2" } = {}) {
  const w = { now: 1_000_000_000, addresses, up: { claude: true, github: true } as Record<string, boolean>, knocks: 0, changes: [] as string[] };
  const n: Network = new Network({ senses: { addresses: () => w.addresses, reach: async ({ host }) => ((w.knocks += 1), w.up[host] ?? false) }, claude, other, now: () => w.now, changed: () => w.changes.push(n.view().state) });
  const pass = async (seconds: number) => {
    for (let s = 0; s < seconds; s += 5) {
      w.now += 5000;
      await n.tick();
    }
  };
  const settle = () => new Promise((r) => setImmediate(r));
  const cut = (all = true) => Object.assign(w.up, { claude: false, ...(all ? { github: false } : {}) });
  const back = () => Object.assign(w.up, { claude: true, github: true });
  return { w, n, pass, settle, cut, back };
}

test("as long as everything works nobody is asked, but once after Claude answered", async () => {
  const h = setup();
  await h.pass(3600);
  assert.equal(h.w.knocks, 0);
  for (let i = 0; i < 5; i += 1) h.n.worked();
  await h.pass(3600);
  assert.equal(h.w.knocks, 1);
  assert.deepEqual(h.w.changes, []);
});

test("a drop of a few seconds is not told", async () => {
  const h = setup();
  h.n.worked();
  await h.settle();
  h.cut();
  h.n.failed(true);
  await h.pass(5);
  h.back();
  await h.pass(60);
  assert.deepEqual([h.w.changes, h.n.stops], [[], false]);
});

test("offline, or only Claude; it is over after two answers in a row, and it is looked rarely meanwhile", async () => {
  for (const [all, state] of [[true, "offline"], [false, "claude"]] as const) {
    const h = setup();
    h.n.worked();
    await h.settle();
    h.cut(all);
    h.n.failed(true);
    await h.pass(20);
    assert.deepEqual([h.n.view().state, h.n.stops, h.w.changes], [state, true, [state]]);
    const before = h.w.knocks;
    await h.pass(3600);
    assert.ok(h.w.knocks - before <= 160, `${h.w.knocks - before} knocks in an hour`);
    assert.deepEqual(h.w.changes, [state]);
    h.back();
    await h.pass(60);
    h.w.up.claude = true;
    await h.pass(10);
    assert.deepEqual(h.w.changes, [state, "ok"]);
  }
});

test("one lucky knock is not enough", async () => {
  const h = setup();
  h.n.worked();
  await h.settle();
  h.cut();
  h.n.failed(true);
  await h.pass(20);
  // Every other time.
  const { up } = h.w;
  let n = 0;
  Object.defineProperty(up, "claude", { get: () => (n += 1) % 2 === 1 });
  await h.pass(200);
  assert.deepEqual(h.w.changes, ["offline"]);
});

test("no network at all needs no knock; it goes on in the next one", async () => {
  const h = setup();
  h.w.addresses = "";
  await h.pass(5);
  assert.equal(h.n.stops, false);
  await h.pass(20);
  assert.deepEqual([h.n.view().state, h.n.stops, h.w.knocks], ["offline", true, 0]);
  h.w.addresses = "192.168.0.7";
  await h.pass(10);
  assert.deepEqual([h.n.stops, h.w.changes], [false, ["offline", "ok"]]);
});

test("waking up without a network for a moment says nothing", async () => {
  const h = setup();
  h.w.addresses = "";
  await h.pass(5);
  h.w.now += 8 * 3600_000;
  await h.n.tick(true);
  await h.pass(5);
  h.w.addresses = "10.0.0.2";
  await h.pass(30);
  assert.deepEqual(h.w.changes, []);
});

test("Claude on this computer needs no network", async () => {
  const h = setup({ claude: { host: "127.0.0.1", port: 9 }, other: null, addresses: "" });
  await h.pass(120);
  assert.equal(h.n.stops, false);
});

test("where knocking tells nothing, because Claude is reached another way, it is never called offline by it", async () => {
  const h = setup();
  h.cut();
  h.n.worked();
  await h.settle();
  h.n.failed(true);
  await h.pass(120);
  h.n.failed(false);
  await h.pass(120);
  assert.deepEqual(h.w.changes, []);
  // Only a real failure of minutes counts, and then the work itself tries again: later each time, and not for ever.
  const waits: number[] = [];
  while (await h.n.lost()) {
    const until = h.n.view().until!;
    waits.push(Math.round((until - h.w.now) / 60_000));
    await h.pass((until - h.w.now) / 1000);
    assert.equal(h.n.stops, false);
  }
  assert.deepEqual(waits, [1, 5, 15, 30, 30, 30]);
  h.n.worked();
  assert.equal(await h.n.lost(), true, "it counts anew once Claude answered");
});

test("nobody knows where Claude is: the same", async () => {
  const h = setup({ claude: null, other: null });
  h.n.failed(true);
  await h.pass(60);
  assert.deepEqual([h.w.knocks, h.n.stops], [0, false]);
  assert.equal(await h.n.lost(), true);
});

test("offline before Claude ever answered: the work tries now and then, and a knock that works ends it at once", async () => {
  const h = setup();
  h.cut();
  h.n.failed(true);
  await h.pass(20);
  assert.equal(h.n.stops, true);
  await h.pass(60);
  assert.equal(h.n.stops, false, "tried after a minute");
  assert.equal(await h.n.lost(), true);
  h.back();
  await h.pass(35);
  assert.equal(h.n.stops, false);
});

test("GitHub can't be reached: nothing stops for that, only looks wait when everything is gone, and not for long", async () => {
  const h = setup();
  h.w.up.github = false;
  h.n.failed(false);
  await h.pass(60);
  assert.deepEqual(h.w.changes, []);
  h.cut();
  h.n.failed(false);
  await h.pass(20);
  assert.deepEqual([h.n.view().state, h.n.stops], ["offline", false]);
  h.n.failed(true);
  assert.equal(h.n.stops, true, "Claude can't either");
  const other = setup();
  other.cut();
  other.n.failed(false);
  await other.pass(20);
  await other.pass(300);
  assert.equal(other.n.view().state, "ok");
});

test("Claude answers although it was said to be away", async () => {
  const h = setup();
  h.n.worked();
  await h.settle();
  h.cut();
  h.n.failed(true);
  await h.pass(20);
  h.n.worked();
  await h.settle();
  assert.equal(h.n.stops, false);
  h.n.failed(true);
  await h.pass(60);
  assert.equal(h.n.stops, false, "knocking is not believed in this network any more");
});
