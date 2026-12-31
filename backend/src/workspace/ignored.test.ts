import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runGit } from "../test/fakeGitHub.ts";
import { SeldomIgnored } from "./ignored.ts";

test("logs and builds of a running program are told seldom, all else at once; also in a repo inside", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "z7-ignored-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const at of ["", "be"]) {
    mkdirSync(join(root, at), { recursive: true });
    runGit(join(root, at), "init", "-q", "-b", "main");
  }
  writeFileSync(join(root, ".gitignore"), ".next\nbe\n");
  writeFileSync(join(root, "be/.gitignore"), "logs\n*.db\n");
  let told = 0;
  const seldom = new SeldomIgnored(() => told++, 2500);
  t.after(() => seldom.stop());
  const change = async (...names: string[]) => {
    await seldom.changed(new Map([[root, new Set(names)]]));
    return told;
  };
  assert.equal(await change("be/logs/requests.log", ".next/dev/trace"), 1, "the first at once");
  for (let i = 0; i < 5; i++) assert.equal(await change("be/logs/requests.log", "be/beat.db", `.next/dev/${i}`), 1);
  assert.equal(await change("be/logs/requests.log", "be/app.py"), 2, "a file of the project is among them");
  assert.equal(await change("page.ts"), 3);
  assert.equal(await change("be/logs/requests.log"), 3);
  await new Promise((r) => setTimeout(r, 2700));
  assert.equal(told, 4, "later it is told once");
  writeFileSync(join(root, "be/.gitignore"), "");
  assert.equal(await change("be/.gitignore"), 5);
  assert.equal(await change("be/logs/requests.log"), 6, "it is no longer left out");
  await seldom.changed(new Map([[root, null]]));
  assert.equal(told, 7);
});
