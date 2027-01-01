// Nothing here touches this Mac: `pmset` is a script that writes down what it was asked, and no password is asked.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exec } from "../lib/exec.ts";
import { until } from "../test/fakeClaude.ts";
import { lidBackScript, lidCalls, readLidAction, readScheme, ruleFor, startHold } from "./lid.ts";

const MAC = { skip: process.platform !== "darwin" };

function made(t: { after(f: () => void): void }, code = 0) {
  const dir = mkdtempSync(join(tmpdir(), "z7-lid-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [tool, log] = [join(dir, "pmset"), join(dir, "log")];
  writeFileSync(tool, `#!/bin/sh\necho "$1" >> '${log}'\nexit ${code}\n`);
  chmodSync(tool, 0o755);
  return { tool, said: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []) };
}

test("the permission is one line that sudo understands, with whole commands only", MAC, async (t) => {
  const { tool } = made(t);
  const rule = ruleFor(501);
  assert.doesNotMatch(rule, /[*?!\\]|ALL$/);
  writeFileSync(tool, `${rule}\n`, { mode: 0o440 });
  const r = await exec("/usr/sbin/visudo", ["-cf", tool]);
  assert.match(r.stdout + r.stderr, /parsed OK/);
});

test("sleep is off while it is held and on again afterwards", MAC, async (t) => {
  const { tool, said } = made(t);
  const h = startHold([tool])(false);
  await until(() => said().length === 1, "it holds");
  assert.deepEqual(said(), ["1"]);
  h.end();
  await h.gone;
  assert.deepEqual(said(), ["1", "0"]);
});

test("not allowed: it is gone at once", MAC, async (t) => {
  const { tool, said } = made(t, 1);
  await startHold([tool])(false).gone;
  assert.deepEqual(said(), ["1"]);
});

test("the app is killed: sleep is on again", MAC, async (t) => {
  const { tool, said } = made(t);
  const app = spawn(process.execPath, ["--input-type=module", "-e", `import { startHold } from ${JSON.stringify(new URL("./lid.ts", import.meta.url).href)}; startHold([${JSON.stringify(tool)}])(false); setInterval(() => {}, 1000);`], { stdio: "ignore" });
  await until(() => said().length === 1, "it holds");
  app.kill("SIGKILL");
  await until(() => said().length === 2, "it is put back");
  assert.deepEqual(said(), ["1", "0"]);
});

test("Windows: the power plan and what closing the lid does are read in any language, and put back as they were", () => {
  const plan = "381b4222-f694-41f0-9685-ff5bb260df2e";
  assert.equal(readScheme(`Power Scheme GUID: ${plan.toUpperCase()}  (Balanced)\r\n`), plan);
  assert.equal(readScheme("GUID du mode de gestion de l’alimentation : nothing"), null);
  const q = `Power Setting GUID: 5ca83367-6e45-459f-a27b-476b1d01c936  (Lid close action)\r\n  Possible Setting Index: 000\r\n  Possible Setting Friendly Name: Do nothing\r\n  Possible Setting Index: 001\r\n  Current AC Power Setting Index: 0x00000000\r\n  Current DC Power Setting Index: 0x00000001\r\n`;
  assert.deepEqual(readLidAction(plan, q), { scheme: plan, ac: 0, dc: 1 });
  assert.deepEqual(readLidAction(plan, q.replace("Current AC Power Setting Index", "Aktueller Index für Wechselstromeinstellung")), { scheme: plan, ac: 0, dc: 1 });
  assert.equal(readLidAction(plan, "Access is denied."), null);
  assert.equal(readLidAction(plan, "0x00000001 0x0000ffff"), null);
  assert.deepEqual(lidCalls({ scheme: plan, ac: 1, dc: 2 }), [["/setacvalueindex", plan, "SUB_BUTTONS", "LIDACTION", "1"], ["/setdcvalueindex", plan, "SUB_BUTTONS", "LIDACTION", "2"], ["/setactive", "SCHEME_CURRENT"]]);
  const script = lidBackScript({ scheme: plan, ac: 1, dc: 1 }, "C:\\Users\\o'neil\\z7\\lid-windows.json", "C:\\Windows\\System32\\powercfg.exe");
  assert.equal(script.split("\n")[0], "[void][Console]::In.ReadToEnd()");
  assert.match(script, /& 'C:\\Windows\\System32\\powercfg\.exe' \/setdcvalueindex 381b4222-f694-41f0-9685-ff5bb260df2e SUB_BUTTONS LIDACTION 1/);
  assert.match(script, /Remove-Item -LiteralPath 'C:\\Users\\o''neil\\z7\\lid-windows\.json'/);
});
