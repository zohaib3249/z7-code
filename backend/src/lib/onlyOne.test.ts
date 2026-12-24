import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { letGo, onlyOne } from "./onlyOne.ts";

const dir = mkdtempSync(join(tmpdir(), "only-one-"));
after(() => (letGo(), rmSync(dir, { recursive: true, force: true })));

test("a second one is told so in plain words, and may start when the first is gone, even if it was killed", async () => {
  const first = spawn(process.execPath, ["--input-type=module-typescript", "-e", `import { onlyOne } from ${JSON.stringify(new URL("./onlyOne.ts", import.meta.url).href)}; onlyOne(${JSON.stringify(dir)}); console.log("has it"); setInterval(() => {}, 1000);`], { stdio: ["ignore", "pipe", "inherit"] });
  await once(first.stdout, "data");
  assert.throws(() => onlyOne(dir, 50), /already running with these chats/);
  first.kill("SIGKILL");
  await once(first, "exit");
  onlyOne(dir, 50);
});
