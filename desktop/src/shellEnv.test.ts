import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { joinEnv, readEnv, shellEnv } from "./shellEnv.ts";

test("reads what stands between the marks, whatever else the shell says", () => {
  const out = "Welcome!\n__Z7_ENV__PATH=/a:/b\0WORDS=one=two\nthree\0PWD=/x\0ELECTRON_RUN_AS_NODE=1\0__Z7_ENV__bye";
  assert.deepEqual(readEnv(out), { PATH: "/a:/b", WORDS: "one=two\nthree" });
  assert.equal(readEnv("__Z7_ENV__PATH=/a"), null, "cut off in the middle");
  assert.equal(readEnv(""), null);
});

test("the shell's PATH counts, the usual folders come after it, the app's own settings stay", () => {
  const there = (path: string) => path === "/opt/homebrew/bin" || path === "/bin";
  const env = joinEnv({ PATH: "/bin", HOME: "/h", Z7_HOME: "/given" }, { PATH: "/mine:/bin", Z7_HOME: "/shell", KEY: "k" }, there);
  assert.deepEqual([env.PATH, env.Z7_HOME, env.KEY, env.LC_CTYPE], ["/mine:/bin:/opt/homebrew/bin", "/given", "k", "en_US.UTF-8"]);
  assert.equal(joinEnv({ PATH: "/bin", HOME: "/h" }, null, there).PATH, "/bin:/opt/homebrew/bin");
});

test("asks a shell that leaves something running, and one that is not there", async () => {
  const dir = mkdtempSync(join(tmpdir(), "shell-"));
  const shell = join(dir, "sh");
  writeFileSync(shell, '#!/bin/sh\necho hello\nsleep 30 &\nexport PATH="/from/rc:$PATH"\nexec /bin/sh -c "$2"\n');
  chmodSync(shell, 0o755);
  const started = Date.now();
  assert.match((await shellEnv({ SHELL: shell, PATH: "/usr/bin:/bin" })).PATH!, /^\/from\/rc:/);
  assert.ok(Date.now() - started < 5000);
  assert.match((await shellEnv({ SHELL: "/nope", PATH: "/usr/bin" })).PATH!, /^\/usr\/bin/);
  rmSync(dir, { recursive: true, force: true });
});
