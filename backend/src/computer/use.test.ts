import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { readMemory, Use } from "./use.ts";

const APP = "/Applications/Z7 Code.app/Contents";
const PS = `
    1     0  0.0  1000 /sbin/launchd
    5     1 10.0  9000 /Applications/Other.app/Contents/MacOS/Other
   10     1  1.0  1000 ${APP}/MacOS/Z7 Code
   11    10  2.0  2000 ${APP}/Frameworks/Z7 Code Helper (Renderer).app/Contents/MacOS/Z7 Code Helper (Renderer)
   20    10  3.0  3000 ${APP}/Resources/node
   21    20  0.0   100 git
   30    20  4.0  4000 /x/claude
   31    30  1.0   500 npm run test
   32    20  1.0   700 /x/codex
   40    20  0.0   300 /x/claude
   50     1  5.0  5000 node
   60    20  0.0   200 -zsh
   61    60  0.0    50 vim
`;
const use = (over = {}) =>
  new Use({
    dataDir: tmpdir(),
    copiesFolder: () => "/elsewhere",
    copies: async () => ({ bytes: 5000, measuring: false }),
    titleOf: (id) => (id === "a" ? "Fix the cart" : null),
    ours: () => ({ agents: [{ pid: 30, threadId: "a" }, { pid: 32, threadId: "a" }, { pid: 40, threadId: null }], programs: [50], terminals: [60] }),
    read: async (command) => (command.endsWith("ps") ? PS : command.endsWith("du") ? "7\t/data\n" : ""),
    me: 20,
    ...over,
  });

test("what Z7 Code uses, by what it is for, and nothing of other programs", async () => {
  const { parts, cpu, memory } = await use().view();
  assert.deepEqual(parts.map((p) => [p.kind, p.chat?.title ?? null, p.memory / 1024]), [
    ["agent", "Fix the cart", 5200],
    ["programs", null, 5000],
    ["app", null, 3100],
    ["window", null, 3000],
    ["asking", null, 300],
    ["terminals", null, 250],
  ]);
  assert.ok(cpu.ours < cpu.all && cpu.ours > 0);
  assert.equal(memory.ours, 16850 * 1024);
  assert.ok(memory.used <= memory.total);
});

test("the disk is measured beside it, and said as soon as it is known", async () => {
  const u = use();
  assert.equal((await u.view()).disk!.ours, null);
  await new Promise((r) => setTimeout(r, 1600));
  assert.deepEqual((await u.view()).disk!.ours, { copies: 5000, data: 7 * 1024, measuring: false });
});

test("it says so when it can't be read", async () => {
  await assert.rejects(use({ read: async () => null }).view(), /tried again/);
});

test("memory in use, without what can be taken back at once", () => {
  assert.equal(readMemory("Mach Virtual Memory Statistics: (page size of 10 bytes)\nPages free:   9.\nPages wired down:   3.\nPages purgeable:   1.\nAnonymous pages:   20.\nPages occupied by compressor:   4.\n"), 260);
  assert.equal(readMemory("something else"), null);
});

test("what PowerShell lists on Windows is read like ps", async () => {
  const { readWindowsProcs } = await import("./use.ts");
  assert.deepEqual(readWindowsProcs('[{"pid":4,"parent":0,"cpu":0,"memory":0,"path":"System"},{"pid":20,"parent":10,"cpu":12.5,"memory":3072000,"path":"C:\\\\Z7\\\\node.exe"}]'), [
    { pid: 4, parent: 0, cpu: 0, memory: 0, path: "System" },
    { pid: 20, parent: 10, cpu: 12.5, memory: 3072000, path: "C:\\Z7\\node.exe" },
  ]);
  assert.deepEqual(readWindowsProcs('{"pid":7,"parent":1,"cpu":1,"memory":2,"path":"a.exe"}'), [{ pid: 7, parent: 1, cpu: 1, memory: 2, path: "a.exe" }]);
  assert.deepEqual(readWindowsProcs(""), []);
});
