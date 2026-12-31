import { test } from "node:test";
import assert from "node:assert/strict";
import { shouldReload } from "./oldPart.ts";

const box = () => {
  const all = new Map<string, string>();
  return { getItem: (k: string) => all.get(k) ?? null, setItem: (k: string, v: string) => void all.set(k, v) };
};
const yes = async () => true;

test("a part that is gone opens the new app once, and only when it is there", async () => {
  const store = box();
  assert.equal(await shouldReload(async () => false, store, 1e6), false);
  assert.equal(await shouldReload(() => Promise.reject(new Error("offline")), store, 1e6), false);
  assert.equal(await shouldReload(yes, store, 1e6), true);
  assert.equal(await shouldReload(yes, store, 1e6 + 5_000), false, "it did not help");
  assert.equal(await shouldReload(yes, store, 1e6 + 120_000), true, "the next update");
});

test("where nothing can be kept it never goes round", async () => {
  const full = { getItem: () => null, setItem: () => { throw new Error("full"); } };
  assert.equal(await shouldReload(yes, full, 1e6), false);
});
