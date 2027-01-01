import assert from "node:assert/strict";
import { test } from "node:test";
import { fits, isNotNeeded } from "../parts.ts";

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
