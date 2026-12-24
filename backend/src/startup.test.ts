import { test } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { createServer, type Server } from "node:net";
import { fileURLToPath } from "node:url";
import { AppError } from "./lib/errors.ts";
import { readConfig } from "./config.ts";
import { startServer } from "./server.ts";
import { RunManager } from "./runs/RunManager.ts";
import { FakeProvider } from "./test/fakeProvider.ts";
import { newStore } from "./test/fixtures.ts";
import { createTeam } from "./team.ts";
import { createWork } from "./workspace/work.ts";
import { tempHome } from "./test/tempHome.ts";

function busyPort(): Promise<{ port: number; server: Server }> {
  return new Promise((resolve) => {
    const server = createServer().listen(0, "127.0.0.1", () => resolve({ port: (server.address() as { port: number }).port, server }));
  });
}

function runIndex(env: Record<string, string>): Promise<{ code: number | null; out: string }> {
  const index = fileURLToPath(new URL("./index.ts", import.meta.url));
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--experimental-strip-types", index], { env: { ...process.env, Z7_GH_PATH: "/nope/gh", ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    const kill = setTimeout(() => child.kill("SIGKILL"), 10_000);
    child.on("exit", (code) => {
      clearTimeout(kill);
      resolve({ code, out });
    });
  });
}

test("startServer rejects when the port is taken", async () => {
  const busy = await busyPort();
  try {
    const { db, bus, store, stream } = newStore();
    const runs = new RunManager({ db, store, stream, provider: new FakeProvider() });
    const team = createTeam({ db, store, dataDir: tmpdir() });
    await assert.rejects(startServer({ db, bus, store, stream, runs, team, work: createWork({ db, store, team, dataDir: tmpdir(), ghPath: "/nope/gh" }) }, { port: busy.port }), (err: NodeJS.ErrnoException) => err.code === "EADDRINUSE");
  } finally {
    busy.server.close();
  }
});

test("readConfig: default port, any whole port, plain error for a bad one", () => {
  assert.equal(readConfig({ Z7_HOME: "/tmp/x" }).port, 4310);
  assert.equal(readConfig({ Z7_HOME: "/tmp/x", Z7_PORT: "5000" }).port, 5000);
  assert.equal(readConfig({ Z7_HOME: "/tmp/x" }).dataDir, "/tmp/x");
  for (const bad of ["abc", "70000", "-1", "12.5", ""]) {
    assert.throws(
      () => readConfig({ Z7_HOME: "/tmp/x", Z7_PORT: bad }),
      (e) => e instanceof AppError && e.message.startsWith("Z7_PORT must be a whole number from 0 to 65535"),
      bad,
    );
  }
});

test("index: port in use → one plain line, exit 1, no stack trace", async () => {
  const home = tempHome();
  const busy = await busyPort();
  try {
    const { code, out } = await runIndex({ Z7_HOME: home.dir, Z7_PORT: String(busy.port) });
    assert.equal(code, 1);
    assert.equal(out.trim(), `Port ${busy.port} is already in use. Close the other Z7 Code, or set Z7_PORT to another number.`);
  } finally {
    busy.server.close();
    home.cleanup();
  }
});

test("index: bad Z7_PORT → plain line, exit 1", async () => {
  const home = tempHome();
  try {
    const { code, out } = await runIndex({ Z7_HOME: home.dir, Z7_PORT: "abc" });
    assert.equal(code, 1);
    assert.match(out.trim(), /^Z7_PORT must be a whole number from 0 to 65535/);
    assert.doesNotMatch(out, /\n\s+at /);
  } finally {
    home.cleanup();
  }
});

test("index: Ctrl-C, a plain kill and a closed terminal close it cleanly", async () => {
  const index = fileURLToPath(new URL("./index.ts", import.meta.url));
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    const home = tempHome();
    const child = spawn(process.execPath, ["--experimental-strip-types", index], {
      env: { ...process.env, Z7_HOME: home.dir, Z7_PORT: "0" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    try {
      await new Promise((r) => child.stdout.once("data", r));
      const exited = new Promise<[number | null, string | null]>((r) => child.once("exit", (code, sig) => r([code, sig])));
      child.kill(signal);
      assert.deepEqual(await exited, [0, null]);
    } finally {
      child.kill("SIGKILL");
      home.cleanup();
    }
  }
});
