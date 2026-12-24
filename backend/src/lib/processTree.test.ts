import { test } from "node:test";
import assert from "node:assert/strict";
import { listProcesses, parseProcesses, stillRunning, withDescendants, type ProcessRow } from "./processTree.ts";

const row = (pid: number, parent: number, started = "Mon", group = pid): ProcessRow => ({ pid, parent, group, started });
const pids = (rows: ProcessRow[]) => rows.map((p) => p.pid).sort((a, b) => a - b);

test("parseProcesses reads ps output", () => {
  assert.deepEqual(parseProcesses("    1     0     1 Fri Dec 18 18:16:44 2026    \n  364     1   360 Fri Dec 18 18:18:52 2026\n"), [
    { pid: 1, parent: 0, group: 1, started: "Fri Dec 18 18:16:44 2026" },
    { pid: 364, parent: 1, group: 360, started: "Fri Dec 18 18:18:52 2026" },
  ]);
  const me = listProcesses().find((p) => p.pid === process.pid);
  assert.equal(me?.parent, process.ppid);
});

test("withDescendants finds the whole tree in any order, and nothing else", () => {
  assert.deepEqual(pids(withDescendants([row(30, 20), row(20, 10), row(10, 1), row(11, 1), row(1, 0)], [10])), [10, 20, 30]);
});

test("stillRunning: the same process and its new children, but not a stranger with a reused pid", () => {
  const remembered = [row(10, 1, "Mon"), row(20, 10, "Mon"), row(30, 10, "Mon")];
  const now = [row(20, 1, "Mon"), row(21, 20, "Tue"), row(30, 1, "Tue"), row(31, 30, "Tue")];
  assert.deepEqual(pids(stillRunning(now, remembered)), [20, 21]);
});
