import { test } from "node:test";
import assert from "node:assert/strict";
import { endAway, execAway } from "./away.ts";
import { processesNow } from "./processTree.ts";

test("programs started beside: output, input, bytes, errors, time and size limits as before", async () => {
  const sh = (command: string, more = {}) => execAway("/bin/sh", ["-c", command], more);
  assert.deepEqual(await sh("echo hi; echo no >&2; exit 3"), { code: 3, stdout: "hi\n", stderr: "no\n", missing: false, timedOut: false });
  assert.equal((await sh("cat", { input: Buffer.from("given") })).stdout, "given");
  assert.equal((await sh("echo $A; pwd", { env: { A: "one" }, cwd: "/" })).stdout, "one\n/\n");
  assert.equal((await execAway("/no/such/program", [], {})).missing, true);
  assert.equal((await sh("sleep 20", { timeoutMs: 50 })).timedOut, true);
  assert.equal((await sh("yes | head -c 100000", { maxBytes: 1000 })).code, null);
  const all = await Promise.all(Array.from({ length: 30 }, (_, i) => sh(`echo ${i}`)));
  assert.deepEqual(all.map((r) => r.stdout.trim()), Array.from({ length: 30 }, (_, i) => String(i)));
});

test("the main thread is free meanwhile, and what runs ends with the app", async () => {
  const slow = execAway("/bin/sh", ["-c", "sleep 30"], {});
  assert.ok((await processesNow()).some((p) => p.pid === process.pid));
  const began = Date.now();
  await endAway(500);
  assert.equal((await slow).code, null);
  assert.ok(Date.now() - began < 5000);
  assert.equal((await execAway("/bin/echo", ["still"], {})).stdout, "still\n", "afterwards here");
});
