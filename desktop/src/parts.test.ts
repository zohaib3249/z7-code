import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fits, flatLayoutFaults, isNotNeeded } from "../parts.ts";

const win = { os: "win32", cpu: "x64" } as const;
const mac = { os: "darwin", cpu: "arm64" } as const;
const pty = "/s/node_modules/.pnpm/node-pty@1.1.0/node_modules/node-pty";

test("a package for one kind of computer goes only into the app for that one", () => {
  assert.equal(fits({ os: ["win32"], cpu: ["x64"] }, win), true);
  assert.equal(fits({ os: ["win32"], cpu: ["arm64"] }, win), false);
  assert.equal(fits({ os: ["linux"], cpu: ["x64"] }, win), false);
  assert.equal(fits({ os: ["darwin"], cpu: ["arm64"] }, mac), true);
  assert.equal(fits({ os: ["!win32"] }, win), false);
  assert.equal(fits({ os: ["!win32"] }, mac), true);
  assert.equal(fits({}, win), true);
});

test("the Windows app keeps node-pty's ready-made program for Windows and nothing else", () => {
  assert.equal(isNotNeeded(`${pty}/prebuilds/win32-x64`, win), false);
  assert.equal(isNotNeeded(`${pty}/prebuilds/win32-x64/pty.node`, win), false);
  assert.equal(isNotNeeded(`${pty}/prebuilds/win32-x64/pty.pdb`, win), true);
  assert.equal(isNotNeeded(`${pty}/prebuilds/darwin-arm64`, win), true);
  assert.equal(isNotNeeded(`${pty}/prebuilds/win32-arm64`, win), true);
  assert.equal(isNotNeeded(`${pty}/src`, win), true);
});

test("the Mac app keeps what it kept before", () => {
  assert.equal(isNotNeeded(`${pty}/prebuilds/darwin-arm64`, mac), false);
  assert.equal(isNotNeeded(`${pty}/prebuilds/win32-x64`, mac), true);
  assert.equal(isNotNeeded(`${pty}/lib/index.js`, mac), false);
  assert.equal(isNotNeeded("/s/x/index.js.map", mac), true);
});

test("the Windows folder is refused with a link left in it, or with a package whose own packages are not found", () => {
  const z7 = mkdtempSync(join(tmpdir(), "z7-flat-"));
  try {
    const pkg = (at: string, dependencies: Record<string, string> = {}) => {
      mkdirSync(join(z7, at), { recursive: true });
      writeFileSync(join(z7, at, "package.json"), JSON.stringify({ dependencies }));
    };
    pkg("node_modules/rolldown", { "@rolldown/pluginutils": "1" });
    pkg("node_modules/@rolldown/pluginutils");
    pkg("node_modules/a/node_modules/b", { c: "1" });
    pkg("node_modules/c");
    assert.deepEqual(flatLayoutFaults(z7), []);
    rmSync(join(z7, "node_modules/@rolldown"), { recursive: true });
    assert.deepEqual(flatLayoutFaults(z7), ["node_modules/rolldown needs @rolldown/pluginutils, which is not there"]);
    pkg("node_modules/@rolldown/pluginutils");
    symlinkSync(join(z7, "node_modules/c"), join(z7, "node_modules/d"));
    assert.deepEqual(flatLayoutFaults(z7), ["a link is left at node_modules/d"]);
  } finally {
    rmSync(z7, { recursive: true, force: true });
  }
});
