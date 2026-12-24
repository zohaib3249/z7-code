import assert from "node:assert/strict";
import { test } from "node:test";
import { StepLines } from "./stepLines.ts";

test("a step Claude comes back to keeps the lines from before", async () => {
  let lines = 0;
  const told: Record<string, number> = {};
  const count = new StepLines({ treeOf: async () => String(lines), linesBetween: async (_folder, a, b) => Number(b) - Number(a) }, "/x", (step, n) => (told[step] = n));
  const work = async (step: string | null, more: number) => {
    count.look(step, false);
    await count.done();
    lines += more;
    count.look(step, true);
    await count.done();
  };
  await work("1", 10);
  await work("2", 5);
  await work("1", 3);
  await work(null, 0);
  assert.deepEqual(told, { 1: 13, 2: 5 });
});
