import { test } from "node:test";
import assert from "node:assert/strict";
import type { ToolCall } from "../types.ts";
import { Lineage } from "./lineage.ts";

const by = (id: string | null, name: string | null, callId: string, tool = "Agent"): ToolCall => ({ tool, input: {}, cwd: "/", helper: name, callId, ...(id === null ? {} : { helperId: id }) });

test("who is above a helper, and what it already started", async () => {
  const l = new Lineage(20);
  await l.place(by(null, null, "c1"));
  l.started("A", "c1");
  const start = await l.place(by("A", "coder", "c2"));
  assert.deepEqual([start.above, start.startedBy, start.before], [[], "c1", { mine: 0, inAnswer: 0 }]);
  l.started("B", "c2");
  assert.deepEqual((await l.place(by("B", "tester", "c3", "Read"))).above, ["coder"]);
  assert.deepEqual((await l.place(by("B", "tester", "c4"))).above, ["coder"]);
  l.started("C", "c4");
  assert.deepEqual((await l.place(by("C", "looker", "c5", "Read"))).above, ["tester", "coder"]);
});

test("many starts at once are counted one by one, and a refused one doesn't count", async () => {
  const l = new Lineage(20);
  await l.place(by(null, null, "c1"));
  l.started("A", "c1");
  const all = await Promise.all(["a", "b", "c"].map((c) => l.place(by("A", "coder", c))));
  assert.deepEqual(all.map((c) => c.before!.mine), [0, 1, 2]);
  l.refused(all[2]!);
  assert.deepEqual((await l.place(by("A", "coder", "d"))).before, { mine: 2, inAnswer: 2 });
  l.newAnswer();
  assert.deepEqual((await l.place(by("A", "coder", "e"))).before, { mine: 3, inAnswer: 0 });
});

test("a helper nobody has told of is waited for, then it is not known who started it", async () => {
  const l = new Lineage(30);
  await l.place(by(null, null, "c1"));
  const early = l.place(by("A", "coder", "x", "Read"));
  setTimeout(() => l.started("A", "c1"), 5);
  assert.deepEqual((await early).above, []);
  assert.equal((await l.place(by("Z", "coder", "y"))).above, null);
  l.started("Y", "a call we never saw");
  assert.equal((await l.place(by("Y", "coder", "z"))).above, null);
});
