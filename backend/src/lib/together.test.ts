import { test } from "node:test";
import assert from "node:assert/strict";
import { Together } from "./together.ts";

test("who asks before it begins shares it; who asks later gets a new one, never two at once", async () => {
  const all = new Together<number>();
  let [n, now, most] = [0, 0, 0];
  const work = async () => {
    most = Math.max(most, ++now);
    const mine = ++n;
    await new Promise((r) => setTimeout(r, 10));
    now--;
    return mine;
  };
  const first = [all.run("a", work), all.run("a", work)];
  assert.equal(all.waits("a"), true);
  const other = all.run("b", async () => 7);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(all.waits("a"), false);
  const later = [all.run("a", work), all.run("a", work)];
  assert.deepEqual([await Promise.all(first), await Promise.all(later), await other], [[1, 1], [2, 2], 7]);
  assert.equal(most, 1);
  assert.equal(await all.run("a", work), 3);
});

test("one that fails is told to those who asked for it, the next one goes on", async () => {
  const all = new Together<number>();
  const bad = [1, 2].map(() => all.run("a", () => Promise.reject(new Error("no"))));
  for (const b of bad) await assert.rejects(b, /no/);
  const thrown = all.run("a", () => { throw new Error("at once"); });
  const good = thrown.catch(() => all.run("a", async () => 1));
  assert.equal(await good, 1);
});
