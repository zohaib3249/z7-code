import assert from "node:assert/strict";
import { test } from "node:test";
import { bend, layout, under } from "./codeTree.ts";

const files = ["lib/src/pay/a.ts", "lib/src/pay/b.ts", "lib/src/user.ts", "web/page.tsx", "web/row.tsx", "main.ts"].map((path, i) => ({ path, parts: i * 3 }));

test("every file has its place inside of its folders, and none lies over another", () => {
  const spots = layout(files);
  const of = new Map(spots.map((s) => [s.path, s]));
  assert.deepEqual(spots.filter((s) => s.files === null).map((s) => s.path).sort(), files.map((f) => f.path).sort());
  assert.equal(of.get("lib/src")!.name, "lib/src", "a folder with only one other in it is one with it");
  assert.equal(of.get("lib/src")!.files, 3);
  assert.equal(of.get("lib/src/pay")!.above, "lib/src");
  assert.equal(of.get("lib/src/pay/a.ts")!.group, of.get("lib/src/user.ts")!.group);
  assert.notEqual(of.get("web/row.tsx")!.group, of.get("lib/src/user.ts")!.group);
  assert.equal(of.get("main.ts")!.group, -1);
  for (const s of spots) if (s.above !== null) assert.ok(Math.hypot(s.x - of.get(s.above)!.x, s.y - of.get(s.above)!.y) + s.r <= of.get(s.above)!.r + 0.01, s.path);
  const dots = spots.filter((s) => s.files === null);
  for (const a of dots) for (const b of dots) if (a !== b) assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= a.r + b.r - 0.01);
  assert.deepEqual(layout([]), []);
});

test("a point finds the file, a small one also from beside it, else the innermost folder", () => {
  const spots = layout(files);
  const of = new Map(spots.map((s) => [s.path, s]));
  const a = of.get("lib/src/pay/a.ts")!;
  assert.equal(under(spots, a.x, a.y, 0)?.path, a.path);
  assert.equal(under(spots, a.x + a.r + 1, a.y, a.r + 2)?.files, null);
  assert.equal(under(spots, -50, -50, 0), null);
  assert.equal(bend(of, a, of.get("lib/src/user.ts")!)?.path, "lib/src");
  assert.equal(bend(of, a, of.get("web/row.tsx")!)?.path, "");
});
