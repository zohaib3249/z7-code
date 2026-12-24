// Quitting must never leave Claude or its commands running. Real processes, fake Claude Code.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isAlive, until } from "../test/fakeClaude.ts";

const child = fileURLToPath(new URL("../test/quitChild.ts", import.meta.url));

async function withServer(closing: string, use: (s: { signal(name: NodeJS.Signals): void; exited: Promise<[number | null, string | null]>; pids: number[]; output(): string }) => Promise<void>) {
  const server = spawn(process.execPath, ["--experimental-strip-types", child, closing], { stdio: ["ignore", "pipe", "inherit"] });
  const exited = new Promise<[number | null, string | null]>((r) => server.once("exit", (code, signal) => r([code, signal])));
  let out = "";
  server.stdout.on("data", (d) => (out += d));
  let pids: number[] = [];
  try {
    await until(() => out.includes("]"), "the server to start", 10_000);
    pids = JSON.parse(out) as number[];
    assert.deepEqual(pids.map(isAlive), [true, true]);
    await use({ signal: (name) => server.kill(name), exited, pids, output: () => out });
    await until(() => !pids.some(isAlive), "Claude and its command to be gone", 2000);
  } finally {
    if (server.exitCode === null && server.signalCode === null) server.kill("SIGKILL");
    for (const pid of pids) if (isAlive(pid)) process.kill(pid, "SIGKILL");
  }
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

for (const name of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  test(`${name}: closes cleanly, also when the same signal arrives twice`, () =>
    withServer("400", async (s) => {
      s.signal(name);
      await until(() => s.output().includes("closing"), "closing to begin");
      s.signal(name);
      await wait(100);
      s.signal(name);
      assert.deepEqual(await s.exited, [0, null]);
      assert.equal(s.output().split("closing").length, 2, "closed once");
    }));
}

test("closing hangs: a second Ctrl-C later quits at once and takes Claude and its command along", () =>
  withServer("never", async (s) => {
    s.signal("SIGINT");
    await wait(1_200);
    assert.deepEqual(s.pids.map(isAlive), [true, true]);
    s.signal("SIGINT");
    assert.deepEqual(await s.exited, [1, null]);
  }));
