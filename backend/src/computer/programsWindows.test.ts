import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { groupWindows, menuApps, readWinProcs, taskkillArgs, type WindowsHost, WindowsPrograms, winNameOf, WINDOWS_PROCS } from "./programsWindows.ts";

const MB = 1024 * 1024;
const proc = (pid: number, parent: number, path: string | null, more: Record<string, unknown> = {}) => ({ p: pid, u: parent, n: path === null ? "x.exe" : path.split("\\").at(-1), x: path, m: 50 * MB, c: pid * 10, t: 0, s: 1, w: null, l: null, ...more });
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const APP = "C:\\Users\\a\\AppData\\Local\\Programs\\Z7 Code\\Z7 Code.exe";
const said = JSON.stringify([
  proc(4, 0, null, { s: 0 }),
  proc(500, 4, "C:\\Windows\\explorer.exe", { w: "Windows Explorer" }),
  proc(600, 500, APP, { w: "Z7 Code" }),
  proc(610, 600, APP),
  proc(700, 600, "C:\\Users\\a\\AppData\\Local\\Programs\\Z7 Code\\resources\\node.exe", { n: "node.exe" }),
  proc(710, 700, "C:\\Program Files\\Git\\bin\\bash.exe"),
  proc(800, 500, CHROME, { w: "Google Chrome" }),
  proc(810, 800, CHROME),
  proc(900, 500, "C:\\Program Files\\nodejs\\node.exe", { l: '"C:\\Program Files\\nodejs\\node.exe" C:\\w\\server.js --token=secret' }),
  proc(950, 500, "C:\\Tools\\tiny.exe", { m: 1 * MB }),
  proc(960, 500, "C:\\Tools\\listens.exe", { m: 1 * MB }),
  proc(970, 4, "C:\\Program Files\\Svc\\svc.exe", { s: 0 }),
]);

test("PowerShell's list of processes is read, also one alone", () => {
  assert.equal(readWinProcs(said).length, 12);
  assert.deepEqual(readWinProcs(JSON.stringify(proc(5, 1, null))), [{ pid: 5, parent: 1, name: "x.exe", path: null, memory: 50 * MB, created: 50, time: 0, session: 1, window: null, line: null }]);
  assert.deepEqual(readWinProcs("nonsense"), []);
  assert.match(WINDOWS_PROCS, /-match '\^\(node\|python\[\\d\.\]\*\|/);
});

test("one row per app with its helpers, one per script, and Z7 Code, Windows and other sign-ins left out", () => {
  const rows = groupWindows(readWinProcs(said), 700, new Map([[960, [3000]]]), () => 1.25);
  const by = new Map(rows.map((r) => [r.name, r]));
  assert.deepEqual([...by.keys()].sort(), ["Google Chrome", "Z7 Code", "Z7 Code and its agents", "listens", "server.js (node)"]);
  assert.deepEqual(by.get("Google Chrome")!.procs.map((p) => p.pid), [800, 810]);
  assert.equal(by.get("Google Chrome")!.kind, "app");
  assert.equal(by.get("Google Chrome")!.cpu, 2.5);
  assert.equal(by.get("Google Chrome")!.locked, null);
  assert.match(by.get("Z7 Code")!.locked!, /close Z7 Code too/);
  assert.deepEqual(by.get("Z7 Code and its agents")!.procs.map((p) => p.pid), [700, 710]);
  assert.equal(by.get("server.js (node)")!.kind, "background");
  assert.deepEqual(by.get("listens")!.ports, [3000]);
  assert.doesNotMatch(JSON.stringify(rows.map(({ procs: _p, ...r }) => r)), /secret/);
});

test("a script's name, never what else is on its command line", () => {
  assert.equal(winNameOf({ name: "python.exe", line: "python.exe -m http.server 8000" }), "http.server (python)");
  assert.equal(winNameOf({ name: "node.exe", line: '"C:\\n\\node.exe" "C:\\my app\\index.mjs"' }), "index.mjs (node)");
  assert.equal(winNameOf({ name: "node.exe", line: null }), "node");
  assert.equal(winNameOf({ name: "Code.exe", line: null }), "Code");
});

test("taskkill: politely all at once, or at once with what they started", () => {
  assert.deepEqual(taskkillArgs([1, 2], false), ["/PID", "1", "/PID", "2"]);
  assert.deepEqual(taskkillArgs([1], true), ["/F", "/T", "/PID", "1"]);
});

const folder = mkdtempSync(join(tmpdir(), "z7-menu-"));
after(() => rmSync(folder, { recursive: true, force: true }));

test("apps come from the start menu, without those that remove a program", async () => {
  mkdirSync(join(folder, "Tools"));
  for (const f of ["Notepad++.lnk", "Tools/Uninstall Tools.lnk", "Tools/Tools.lnk", "readme.txt"]) writeFileSync(join(folder, f), "");
  assert.deepEqual((await menuApps([folder, join(folder, "gone")])).map((a) => a.name), ["Notepad++", "Tools"]);
});

test("quitting asks the windows of an app first, and only force ends it at once", async () => {
  const acted: string[][] = [];
  let alive = new Set([800, 810]);
  const host: WindowsHost = {
    read: async (c) => (c.endsWith("netstat.exe") ? "" : said),
    act: async (c, a) => (acted.push([c.split("\\").at(-1)!, ...a]), (alive = new Set()), true),
    alive: (pid) => alive.has(pid),
    wait: async () => {},
    menus: [folder],
  };
  const p = new WindowsPrograms(host, 700);
  const chrome = (await p.view()).programs.find((r) => r.name === "Google Chrome")!;
  assert.deepEqual(await p.end(chrome.id, false), { said: "Google Chrome is closed.", gone: true });
  assert.deepEqual(acted, [["taskkill.exe", "/PID", "800"]]);
  await assert.rejects(p.end((await p.view()).programs.find((r) => r.name === "Z7 Code")!.id, true), /close Z7 Code too/);
  assert.equal((await p.view()).volume, null);
  await assert.rejects(p.open("C:\\evil.lnk"), /not on the computer/);
});
