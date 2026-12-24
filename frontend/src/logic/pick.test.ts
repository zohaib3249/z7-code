import assert from "node:assert/strict";
import { test } from "node:test";
import { searched } from "./pick.ts";

const all = [
  { value: "1", label: "demo-partner-reports" },
  { value: "2", label: "rewards-old" },
  { value: "3", label: "demo-rewards", note: "acme" },
  { value: "4", label: "Zoo", note: "rewards of the zoo" },
];
const names = (typed: string) => searched(all, typed).map((c) => c.value);

test("nothing typed shows all, as they were", () => assert.deepEqual(names("  "), ["1", "2", "3", "4"]));
test("what begins with it comes first, then what has it in the name, then in the note", () => assert.deepEqual(names("REWARDS"), ["2", "3", "4"]));
test("words in any order, over name and note", () => {
  assert.deepEqual(names("reports demo"), ["1"]);
  assert.deepEqual(names("acme rew"), ["3"]);
  assert.deepEqual(names("nothing"), []);
});
