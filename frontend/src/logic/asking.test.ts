import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { Asker, chatOf, isAbout, sameOnWay } from "./asking.ts";

/** Each question is answered by hand. */
function asking(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const asked: { own: boolean; answer: (ok?: boolean) => Promise<void> }[] = [];
  const asker = new Asker((own) => new Promise((r) => asked.push({ own, answer: async (ok = true) => (r(ok), void (await new Promise((n) => setImmediate(n)))) })));
  return { asker, asked, wait: (ms: number) => t.mock.timers.tick(ms) };
}

test("a change is asked about at once, those close after it once more, also the last one", async (t) => {
  const { asker, asked, wait } = asking(t);
  asker.changed();
  assert.equal(asked.length, 1);
  await asked[0]!.answer();
  for (let i = 0; i < 5; i++) (wait(100), asker.changed());
  assert.equal(asked.length, 1);
  wait(500);
  assert.equal(asked.length, 2);
  await asked[1]!.answer();
  wait(5000);
  assert.equal(asked.length, 2, "nothing new, nothing asked");
});

test("never while the same is asked: what changed meanwhile is asked after it, as its answer may be from before", async (t) => {
  const { asker, asked, wait } = asking(t);
  asker.now();
  asker.changed();
  asker.changed();
  wait(3000);
  assert.equal(asked.length, 1);
  await asked[0]!.answer();
  assert.deepEqual(asked.map((a) => a.own), [true, false]);
});

test("the user's own act asks at once, whatever is on its way or not seen, and stands for the changes before it", async (t) => {
  const { asker, asked, wait } = asking(t);
  asker.now();
  asker.see(false);
  asker.changed();
  asker.now();
  assert.equal(asked.length, 2);
  await asked[0]!.answer();
  await asked[1]!.answer();
  asker.see(true);
  wait(5000);
  assert.equal(asked.length, 2);
});

test("nobody sees it: asked once when it is seen again, and only if something changed", async (t) => {
  const { asker, asked, wait } = asking(t);
  asker.now();
  await asked[0]!.answer();
  asker.see(false);
  for (let i = 0; i < 4; i++) (asker.changed(), wait(2000));
  assert.equal(asked.length, 1);
  asker.see(true);
  assert.equal(asked.length, 2);
  await asked[1]!.answer();
  asker.see(false);
  asker.see(true);
  wait(5000);
  assert.equal(asked.length, 2);
});

test("back at the page: only an answer that is old, or none, is asked for again", async (t) => {
  const { asker, asked, wait } = asking(t);
  asker.now();
  asker.back();
  await asked[0]!.answer();
  wait(9000);
  asker.back();
  assert.equal(asked.length, 1);
  wait(2000);
  asker.back();
  assert.equal(asked.length, 2);
  await asked[1]!.answer(false);
  wait(4000);
  asker.back();
  assert.equal(asked.length, 3, "the last one failed");
});

test("a slow answer gets a longer pause, one that never comes holds nothing up for good, and stopped is stopped", async (t) => {
  const { asker, asked, wait } = asking(t);
  asker.changed();
  wait(1500);
  await asked[0]!.answer();
  asker.changed();
  wait(1400);
  assert.equal(asked.length, 1);
  wait(200);
  assert.equal(asked.length, 2);
  asker.changed();
  wait(29_000);
  assert.equal(asked.length, 2);
  wait(1000);
  assert.equal(asked.length, 3);
  asker.changed();
  asker.stop();
  await asked[2]!.answer();
  asker.now();
  wait(60_000);
  assert.equal(asked.length, 3);
});

test("a change of one chat is about what is asked of it, and about what names no chat", () => {
  assert.equal(chatOf({ threadId: "a" }), "a");
  assert.deepEqual([chatOf({ threadId: null }), chatOf({}), chatOf(null)], [null, null, null]);
  assert.equal(isAbout("files", ["a"], ["files"], "a"), true);
  assert.equal(isAbout("files", ["a"], ["files"], "b"), false);
  assert.equal(isAbout("files", ["a"], ["files"], null), true);
  assert.equal(isAbout("files", undefined, ["files"], "b"), true, "an older server names none");
  assert.equal(isAbout("rules", undefined, ["files"], "b"), false);
  assert.equal(isAbout(null, undefined, ["files"], "b"), false);
});

test("the same question of several places is one request, but not for the user's own act and not after a change", async () => {
  const same = sameOnWay();
  let n = 0;
  const ends: (() => void)[] = [];
  const ask = () => (n++, new Promise<number>((r) => ends.push(() => r(n))));
  const [a, b] = [same("k", "1", true, ask), same("k", "1", true, ask)];
  assert.equal(a, b);
  await null;
  assert.equal(same("k", "1", false, ask), a, "nothing changed since");
  assert.equal(n, 1);
  assert.notEqual(same("k", "1", true, ask), a);
  assert.notEqual(same("k", "2", false, ask), a);
  assert.notEqual(same("other", "2", false, ask), a);
  assert.equal(n, 4);
  const last = same("k", "2", false, ask);
  assert.equal(n, 4);
  for (const end of ends) end();
  await last.answer;
  await new Promise((r) => setImmediate(r));
  same("k", "2", false, ask);
  assert.equal(n, 5, "an answer that is there is not shared any more");
});
