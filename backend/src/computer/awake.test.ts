import { test } from "node:test";
import assert from "node:assert/strict";
import { Awake } from "./awake.ts";

function setup() {
  const w = { now: 1_000_000, live: 0, most: 0, displays: [] as boolean[], kill: () => {} };
  const a = new Awake((display) => {
    w.live += 1;
    w.most = Math.max(w.most, w.live);
    w.displays.push(display);
    let end = () => {};
    const gone = new Promise<void>((r) => (end = () => ((w.live -= 1), (end = () => {}), r())));
    w.kill = () => end();
    return { end: () => setImmediate(() => end()), gone };
  }, () => w.now, () => {});
  // Rounds, not milliseconds: those are too short on a busy computer.
  const rest = async () => {
    for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r));
  };
  return { w, a, rest };
}

test("one at a time, also when the display is wanted too or it is switched quickly", async () => {
  const { w, a, rest } = setup();
  a.set(true, false);
  a.set(true, false);
  a.set(true, true);
  a.set(false, false);
  a.set(true, true);
  await rest();
  assert.deepEqual([w.live, w.most, w.displays, a.on], [1, 1, [false, true], true]);
  a.set(false, true);
  await rest();
  assert.deepEqual([w.live, a.on], [0, false]);
});

test("one that dies comes again, later each time, and after a few the user is told", async () => {
  const { w, a, rest } = setup();
  a.set(true, false);
  for (let i = 0; i < 3; i += 1) {
    w.kill();
    await rest();
    a.set(true, false);
    assert.equal(w.live, 0, "not at once");
    w.now += 5000 * 2 ** i;
    if (i === 2) assert.match(a.problem!, /can’t be kept awake/);
    a.set(true, false);
    assert.equal(w.live, 1);
  }
  w.now += 61_000;
  a.set(true, false);
  assert.equal(a.problem, null);
});

test("another system", () => {
  const a = new Awake(null, () => 0, () => {});
  a.set(true, true);
  assert.deepEqual([a.on, a.problem], [false, "The app can do this only on a Mac."]);
});
