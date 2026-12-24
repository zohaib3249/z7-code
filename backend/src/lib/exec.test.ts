import { test } from "node:test";
import assert from "node:assert/strict";
import { endAll, exec } from "./exec.ts";

test("when the app closes, nothing it started is left: asked first, then ended", async () => {
  const tidy = exec("sh", ["-c", "trap 'echo tidied; exit 0' TERM; echo up >&2; while :; do sleep 0.05; done"], { onStderr: () => ready() });
  const deaf = exec("sh", ["-c", "trap '' TERM; while :; do sleep 0.05; done"], { apart: true });
  let ready = () => {};
  await new Promise<void>((r) => (ready = r));
  await endAll(300);
  assert.equal((await tidy).stdout, "tidied\n");
  assert.equal((await deaf).code, null);
  await endAll(300);
});
