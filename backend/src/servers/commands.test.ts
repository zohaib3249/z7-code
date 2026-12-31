import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../db.ts";
import { Changes } from "../lib/changes.ts";
import { Commands } from "./commands.ts";

test("the history comes page by page, with the beginning of each and all of the one that is opened", (t) => {
  const db = openDb(":memory:");
  t.after(() => db.close());
  const commands = new Commands(db, new Changes());
  for (let i = 1; i <= 650; i += 1) commands.add({ by: i % 100 === 1 ? "you" : "agent", place: "server:a", name: "Box", command: `step ${i}`, result: "ok", code: 0 });
  const long = `echo ${"x".repeat(2_000)}`;
  commands.add({ by: "you", place: "server:b", name: "Other", command: long, result: "y".repeat(4_000), code: 0 });

  const pages = [commands.past(null, "")];
  while (pages.at(-1)!.more) pages.push(commands.past(null, "", null, pages.at(-1)!.past.at(-1)!.id));
  assert.deepEqual(pages.map((p) => p.past.length), [300, 300, 51]);
  assert.equal(new Set(pages.flatMap((p) => p.past.map((x) => x.id))).size, 651);
  // The filter looks at all of them, not at what is loaded.
  assert.deepEqual(commands.past("server:a", "", "you").past.map((p) => p.command), [601, 501, 401, 301, 201, 101, 1].map((i) => `step ${i}`));

  const [row] = pages[0]!.past;
  assert.deepEqual([row!.command, row!.result!.length, row!.cut, pages[0]!.past[1]!.cut], [long.slice(0, 300), 300, true, false]);
  const whole = commands.pastOne(row!.id);
  assert.deepEqual([whole.command, whole.result!.length, whole.cut], [long, 4_000, false]);
  assert.throws(() => commands.pastOne(9_999), /not in the history any more/);
});
