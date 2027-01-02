import { test } from "node:test";
import assert from "node:assert/strict";
import { hostOs, installHelp, keyName, mainKey, osOf, terminalKey } from "./os.ts";

test("the kind of computer, from what the browser says", () => {
  assert.deepEqual(["MacIntel", "iPhone", "iPad", "macOS", "Win32", "Windows", "Linux x86_64", "Linux armv8l", ""].map(osOf), ["mac", "mac", "mac", "mac", "windows", "windows", "linux", "linux", "linux"]);
});

test("the computer it runs on: what the backend said, else the page's own only on that computer", () => {
  assert.equal(hostOs("windows", true, "mac"), "windows");
  assert.equal(hostOs(undefined, true, "windows"), "windows");
  assert.equal(hostOs(undefined, false, "windows"), null, "a phone says nothing about the computer");
});

test("keys are ⌘ on a Mac and Ctrl elsewhere", () => {
  assert.deepEqual([keyName("⌘S", "Ctrl+S", true), keyName("⌘S", "Ctrl+S", false)], ["⌘S", "Ctrl+S"]);
  const cmd = { metaKey: true, ctrlKey: false };
  const ctrl = { metaKey: false, ctrlKey: true };
  assert.deepEqual([mainKey(cmd, true), mainKey(ctrl, true), mainKey(cmd, false), mainKey(ctrl, false)], [true, false, false, true]);
});

test("copy, paste and clear in a terminal, as each computer has them", () => {
  const key = (k: string, ...holds: ("ctrl" | "shift" | "alt" | "meta")[]) => ({ key: k, type: "keydown", ctrlKey: holds.includes("ctrl"), shiftKey: holds.includes("shift"), altKey: holds.includes("alt"), metaKey: holds.includes("meta") });
  assert.equal(terminalKey(key("k", "meta"), "mac", false), "clear");
  assert.equal(terminalKey(key("c", "ctrl"), "mac", true), null, "Ctrl+C stops the program on a Mac");
  assert.equal(terminalKey(key("k", "ctrl"), "windows", false), null, "Ctrl+K is the shell's");
  assert.equal(terminalKey(key("C", "ctrl", "shift"), "linux", true), "copy");
  assert.equal(terminalKey(key("C", "ctrl", "shift"), "linux", false), null);
  assert.equal(terminalKey(key("V", "ctrl", "shift"), "linux", false), "browser");
  assert.equal(terminalKey(key("v", "ctrl"), "linux", false), null, "Ctrl+V is the program's on Linux");
  assert.equal(terminalKey(key("v", "ctrl"), "windows", false), "browser");
  assert.equal(terminalKey(key("c", "ctrl"), "windows", true), "browser", "copies what is marked");
  assert.equal(terminalKey(key("c", "ctrl"), "windows", false), null, "stops the program when nothing is marked");
  assert.equal(terminalKey({ ...key("v", "ctrl"), type: "keyup" }, "windows", false), null);
});

test("how to install Git and GitHub's program on each computer", () => {
  assert.equal(installHelp("git", "mac").command, "xcode-select --install");
  assert.equal(installHelp("gh", null).command, "brew install gh", "not known: as it always said");
  assert.equal(installHelp("git", "windows").command, "winget install --id Git.Git -e");
  assert.match(installHelp("gh", "windows").text, /PowerShell.*open it again/);
  assert.equal(installHelp("gh", "linux").command, null);
  for (const os of ["mac", "windows", "linux", null] as const) for (const what of ["git", "gh"] as const) assert.doesNotMatch(installHelp(what, os).text, /undefined/);
});

test("the backend's word on its computer counts before the page's own guess, also on a phone", () => {
  const windows = { id: "windows" as const, name: "Windows", fileManager: "File Explorer" };
  assert.equal(hostOs(undefined, false, "mac", windows), "windows");
  assert.equal(hostOs(undefined, true, "mac", windows), "windows");
  assert.equal(hostOs("linux", true, "mac", windows), "linux", "a method's own answer first");
  assert.equal(hostOs(undefined, false, "mac", null), null);
});
