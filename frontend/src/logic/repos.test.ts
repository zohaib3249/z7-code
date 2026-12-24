import assert from "node:assert/strict";
import { test } from "node:test";
import { byRepo, repoOf } from "./repos.ts";

test("a file belongs to the innermost repo it lies in", () => {
  const inner = [{ path: "fe", branch: "main" }, { path: "fe/parts/ui", branch: null }];
  assert.deepEqual(["fe/a.ts", "fe/parts/ui/b.ts", "feed/c.ts", "d.ts"].map((p) => repoOf(p, inner)), ["fe", "fe/parts/ui", "", ""]);
  assert.deepEqual(byRepo([{ path: "fe/a.ts" }, { path: "d.ts" }], inner).map((r) => [r.path, r.files.length]), [["", 1], ["fe", 1]]);
});
