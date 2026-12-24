// The real helper, in Python and in Node of this computer, started by a stand-in for kubectl.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, symlinkSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { dirname, join } from "node:path";
import { isAlive, until } from "../../test/fakeClaude.ts";
import { DEV, FAKE, fakeCluster, localServer, pod, program, workload } from "./test/world.ts";
import { Helper } from "./helper.ts";
import { Kubectl } from "./kubectl.ts";
import type { Wanted } from "./kube.ts";

const sum = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const read = (s: Socket, bytes: number) =>
  new Promise<Buffer>((resolve, reject) => {
    const parts: Buffer[] = [];
    let n = 0;
    s.on("data", (d: Buffer) => {
      parts.push(d);
      if ((n += d.length) >= bytes) resolve(Buffer.concat(parts));
    });
    s.once("close", () => reject(new Error(`closed after ${n} of ${bytes}`)));
  });

const CONTAINER = [{ name: "web" }];
const cluster = (programs: Parameters<ReturnType<typeof fakeCluster>["programs"]>[0]) => {
  const c = fakeCluster({ deployments: [workload("api", { app: "api" }, CONTAINER)], pods: [pod("api-1", { app: "api" }, CONTAINER)] });
  c.programs(programs);
  return c;
};
const want = (port: number, host = "localhost."): Wanted => ({ kind: "postgres", host: { from: "typed", value: host }, port: { from: "typed", value: String(port) }, user: null, password: null, database: null, way: { by: "kube", ...DEV, target: { kind: "deployment", name: "api" }, container: null, how: "auto" } });

// Sends back everything, and first a greeting, as MySQL does.
const greeting = randomBytes(64);
const db = await localServer((s) => {
  s.write(greeting);
  s.pipe(s);
});
// The database ends it right after a big answer.
const big = randomBytes(5_000_000);
const leaver = await localServer((s) => void s.once("data", () => s.end(big)));
after(() => [db, leaver].forEach((s) => s.close()));


/** Another Python to test with, like one of 3.6 or 2.7. */
const OLD = process.env.Z7_TEST_PYTHON;
const kinds: { name: string; programs: Parameters<typeof cluster>[0]; needs?: string }[] = [
  { name: "python3", programs: ["sh", "python3"] },
  { name: "node", programs: ["sh", "node"] },
  { name: "python3 without a shell", programs: ["python3"] },
  { name: "node without a shell", programs: ["node"] },
  { name: "a python3 that does not work, then node", programs: ["sh", "node", { name: "python3", text: "#!/bin/sh\necho broken >&2\nexit 1\n" }] },
  ...(OLD ? [{ name: `the Python of Z7_TEST_PYTHON`, programs: ["sh", { name: "python", text: `#!/bin/sh\nexec "${OLD}" "$@"\n` }] as Parameters<typeof cluster>[0] }] : []),
];
for (const { name, programs } of kinds) {
  const missing = programs.flatMap((p) => (typeof p === "string" && program(p) === null ? [p] : []))[0];
  test(`helper, ${name}: exact bytes both ways, several at once over one way, nothing left behind`, { skip: missing && `${missing} is not on this computer` }, async () => {
    const c = cluster(programs);
    try {
      const t = await c.kube.open(want(db.port));
      const sockets = await Promise.all([1, 2, 3].map(() => t.connect()));
      await Promise.all(
        sockets.map(async (s) => {
          const sent = randomBytes(6_000_000);
          const back = read(s, sent.length + greeting.length);
          s.write(sent);
          assert.equal(sum(await back), sum(Buffer.concat([greeting, sent])));
        }),
      );
      assert.equal(db.open.size, 3);
      const calls = c.calls();
      assert.equal(calls.match(/"port-forward"/g)!.length, 1);
      if (!name.includes("without")) assert.equal(calls.match(/"--stdin"/g)!.length, 1);
      assert.doesNotMatch(calls, new RegExp(String(db.port)));
      const running = c.podPids();
      sockets[0]!.end();
      sockets[1]!.destroy();
      await until(() => db.open.size === 1, "two connections to end at the database", 5_000);
      await t.close();
      await until(() => db.open.size === 0 && !running.some(isAlive), "all of it to end", 5_000);

      const u = await c.kube.open(want(leaver.port));
      const s = await u.connect();
      const closed = new Promise((r) => s.once("close", r));
      const answer = read(s, big.length);
      s.write("go");
      assert.equal(sum(await answer), sum(big));
      await closed;
      await u.close();
    } finally {
      await c.end();
    }
  });

  test(`helper, ${name}: says why the database can't be reached`, { skip: missing && `${missing} is not on this computer` }, async () => {
    const c = cluster(programs);
    try {
      await assert.rejects(c.kube.open(want(1)), /nothing answers there on this port/);
      await assert.rejects(c.kube.open(want(5432, "no-such-host.nowhere.example.invalid")), /does not find the database server by its name/);
      await until(() => !c.podPids().some(isAlive), "the helpers to end");
      // It went away later: the next connection says so.
      const short = await localServer((s) => void s.resume());
      const t = await c.kube.open(want(short.port));
      await t.connect();
      short.close();
      const later = await t.connect();
      const err = await new Promise<Error>((r) => later.once("error", r));
      assert.match(err.message, /nothing answers there on this port/);
    } finally {
      await c.end();
    }
  });
}

test("nothing it can run in: said, with what to pick; any container of the pod will do", async () => {
  const none = cluster(["sh"]);
  await assert.rejects(none.kube.open(want(db.port)), /needs Python or Node, and no container of this pod has one/);
  await none.end();
  const c = cluster(["sh"]);
  const two = [{ name: "web" }, { name: "worker" }];
  c.world.pods = [pod("api-1", { app: "api" }, two)];
  c.world.bins = { worker: c.folder("worker", ["sh", "node"]) };
  c.save();
  const t = await c.kube.open(want(db.port));
  assert.equal(sum(await read(await t.connect(), 64)), sum(greeting));
  assert.match(c.calls(), /"exec","--stdin","api-1","--container=web".*\n.*"--container=worker"/);
  await c.end();
});

test("found where images keep it when the search path is bare, and by the program the container was started with", async () => {
  for (const [at, name] of [["usr/local/bin/node", "node"], ["proc/17/exe", "python3"], ["root/.pyenv/versions/3.8.1/bin/python3", "python3"], ["usr/bin/python3.11", "python3"], ["root/.nvm/versions/node/v18/bin/node", "node"]] as const) {
    const c = cluster(["sh", "readlink"]);
    const file = join(c.world.bin, "root", at);
    mkdirSync(dirname(file), { recursive: true });
    symlinkSync(program(name)!, file);
    const t = await c.kube.open(want(db.port));
    assert.equal(sum(await read(await t.connect(), 64)), sum(greeting));
    await c.end();
  }
  // No shell either: whatever the container was started with.
  for (const name of ["python3", "node"]) {
    const c = cluster([]);
    mkdirSync(join(c.world.bin, "root/proc/1"), { recursive: true });
    symlinkSync(program(name)!, join(c.world.bin, "root/proc/1/exe"));
    const t = await c.kube.open(want(db.port));
    assert.equal(sum(await read(await t.connect(), 64)), sum(greeting));
    await c.end();
  }
});

for (const name of ["python3", "node"]) {
  const setup = async (options: { aloneS: number; beatMs: number }) => {
    const c = cluster(["sh", name]);
    const helper = new Helper(new Kubectl({ program: FAKE, env: c.env }), DEV, { host: "localhost", port: db.port }, options);
    const { port } = await helper.start([{ pod: "api-1", container: "web" }]);
    return { c, helper, port };
  };
  test(`helper, ${name}: lets nobody in who has not the key`, async () => {
    const { c, helper, port } = await setup({ aloneS: 40, beatMs: 10_000 });
    const knock = (text: string) =>
      new Promise<string>((r) => {
        let heard = "";
        const s = connect(port, "127.0.0.1", () => s.write(text));
        s.on("data", (d) => ((heard += String(d.length)), s.destroy())).on("error", () => {}).on("close", () => r(heard));
      });
    assert.equal(await knock("x".repeat(100)), "");
    assert.equal(await knock(helper.key), "64");
    await helper.close();
    await c.end();
  });

  test(`helper, ${name}: ends by itself when nothing is heard from here, and lives on while there is`, async () => {
    // The line is not closed, only silent: as with a sleeping computer or a network that is gone.
    const silent = await setup({ aloneS: 1, beatMs: 60_000 });
    const [pid] = silent.c.podPids();
    await until(() => !isAlive(pid!), "the helper to end by itself", 6_000);
    await silent.helper.close();
    await silent.c.end();
    const heard = await setup({ aloneS: 1, beatMs: 200 });
    await new Promise((r) => setTimeout(r, 2_500));
    assert.ok(isAlive(heard.c.podPids()[0]!));
    await heard.helper.close();
    await until(() => !isAlive(heard.c.podPids()[0]!), "the helper to end with its input");
    await heard.c.end();
  });
}

test("helper: the pod is replaced, or the helper is killed there, and both start again", async () => {
  const c = cluster(["sh", "python3"]);
  const t = await c.kube.open(want(db.port));
  await read(await t.connect(), 64);
  process.kill(c.podPids()[0]!, "SIGKILL");
  await until(() => c.podPids().length === 2, "the helper to start again", 5_000);
  await read(await t.connect(), 64);
  c.world.pods = [pod("api-2", { app: "api" }, CONTAINER)];
  c.save();
  await until(() => c.podPids().length === 3, "the helper in the new pod", 5_000);
  await read(await t.connect(), 64);
  assert.match(c.calls(), /"exec","--stdin","api-2"/);
  assert.equal(c.podPids().slice(0, 2).some(isAlive), false);
  const pids = c.podPids();
  await c.end();
  assert.equal(pids.some(isAlive), false);
});
