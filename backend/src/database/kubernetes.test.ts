// The saved connection, the made-up kubectl and a real Postgres together.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { DbFields } from "../../../shared/database.ts";
import pg from "pg";
import { DATABASE_PORTS } from "../lib/databasePorts.ts";
import { lockAround, locked } from "../lib/lock.ts";
import { LocalPort } from "./kube/localPort.ts";
import { withoutAddresses } from "./steps.ts";
import { DatabaseSync } from "node:sqlite";
import { migrate, migrations } from "../db/migrations.ts";
import { isAlive } from "../test/fakeClaude.ts";
import { Kubectl } from "./kube/kubectl.ts";
import { DEV, fakeCluster, pod, workload } from "./kube/test/world.ts";
import { type App, form, newApp, NO_POSTGRES, PASSWORD, type Server, throwawayPostgres } from "./test/world.ts";

const skip = NO_POSTGRES;
let server: Server;
let app: App;
let cluster: ReturnType<typeof fakeCluster>;
const inPod = (name: string) => ({ from: "pod" as const, name });

before(async () => {
  if (skip) return;
  server = await throwawayPostgres();
  const secret = (name: string, key: string) => ({ name, valueFrom: { secretKeyRef: { name: "login", key } } });
  const containers = [{ name: "web", ports: [{ containerPort: 5432 }], env: [{ name: "DB_HOST", value: "127.0.0.1" }, { name: "DB_PORT", value: String(server.port) }, secret("DB_USER", "user"), secret("DB_PASSWORD", "word")] }] as never;
  cluster = fakeCluster({ deployments: [workload("api", { app: "api" }, containers)], pods: [pod("api-1", { app: "api" }, containers)], secrets: { login: { user: "boss", word: PASSWORD } }, forward: { "api-1": { 5432: server.port } } });
  cluster.programs(["sh", "node"]);
  app = newApp(undefined, cluster.kube);
});
after(async () => {
  if (skip) return;
  await app.close();
  await cluster.end();
  await server.stop();
});

const wanted = (how: "forward" | "through", patch: Partial<DbFields> = {}) =>
  form({ kind: "postgres", way: { by: "kube", ...DEV, target: { kind: "deployment", name: "api" }, container: null, how }, host: how === "through" ? inPod("DB_HOST") : null, port: how === "through" ? inPod("DB_PORT") : null, user: inPod("DB_USER"), password: inPod("DB_PASSWORD"), database: { from: "typed", value: "postgres" }, ...patch });

for (const how of ["forward", "through"] as const) {
  test(`${how}: signs in with what the pod has, keeps none of it, and can be stopped`, { skip }, async () => {
    const saved = await app.dbs.save({ id: null, fields: wanted(how) });
    const on = await app.dbs.connections.connect(saved.id);
    assert.deepEqual([on.state, on.problem, on.hasPassword], ["on", null, false]);
    assert.deepEqual(await app.rows(saved.id, "SELECT current_user::text, count(*) FROM generate_series(1, 50000)"), [["boss", "50000"]]);

    const slow = await app.dbs.runs.start({ id: saved.id, database: null, tab: "slow", sql: "SELECT count(*) FROM generate_series(1, 100000) a, generate_series(1, 1000000) b", yes: null, limit: 10 });
    assert.equal(slow.state, "running");
    const from = Date.now();
    app.dbs.runs.stop(slow.runId);
    const over = await app.dbs.runs.wait(slow.runId);
    assert.ok(over.state === "ended" && over.stopped && Date.now() - from < 10_000);

    const everything = JSON.stringify([app.dbs.connections.list(), app.db.prepare("SELECT * FROM db_connections").all(), app.db.prepare("SELECT * FROM db_past").all(), cluster.calls()]);
    assert.equal(everything.includes(JSON.stringify(PASSWORD).slice(1, -1)) || everything.includes("pass'w"), false);
    assert.equal(await app.secrets.get(`database:${saved.id}`), null);
    await app.dbs.connections.disconnect(saved.id);
    assert.equal(app.dbs.connections.get(saved.id).state, "off");
  });
}

test("a certificate can't be checked without the name of the database, and a missing value is named", { skip }, async () => {
  const tried = await app.dbs.connections.try(null, wanted("forward", { encrypt: "checked" }));
  assert.equal(tried.ok, false);
  assert.match(tried.message, /name of the database is not known/);
  const missing = await app.dbs.connections.try(null, wanted("forward", { password: inPod("NOT_THERE") }));
  assert.equal(missing.ok, false);
  assert.match(missing.message, /NOT_THERE/);
});

/** As the app kept it until now: every value from the pod, "through", and "no" as the form began with. */
const KEPT = { name: "Rewards", kind: "postgres", stage: "dev", may: "ask", encrypt: "no", way: { by: "kube", ...DEV, target: { kind: "service", name: "rewards" }, container: null, how: "through" }, file: null, host: inPod("REWARDS_DB_HOST"), port: inPod("REWARDS_DB_PORT"), user: inPod("REWARDS_DB_USER"), password: inPod("REWARDS_DB_PASSWORD"), database: inPod("REWARDS_DB_NAME") } satisfies DbFields;

for (const encrypted of ["only", "never", "offered"] as const) {
  test(`one that was kept before the update connects, to a database that is encrypted ${encrypted}`, { skip }, async () => {
    const db = new DatabaseSync(":memory:");
    migrate(db, migrations.slice(0, migrations.findIndex((m) => String(m).includes("local_port"))));
    db.prepare("INSERT INTO db_connections (id, fields_json, has_password, created_at) VALUES ('a', ?, 0, '')").run(JSON.stringify(KEPT));
    migrate(db);
    const { fields_json } = db.prepare("SELECT fields_json FROM db_connections").get() as { fields_json: string };
    db.close();
    const mine = await throwawayPostgres(encrypted);
    const env = { REWARDS_DB_HOST: "localhost.", REWARDS_DB_PORT: String(mine.port), REWARDS_DB_USER: "boss", REWARDS_DB_PASSWORD: PASSWORD, REWARDS_DB_NAME: "postgres" };
    const containers = [{ name: "istio-proxy" }, { name: "rewards", envFrom: [{ secretRef: { name: "rewards" } }] }];
    const c = fakeCluster({ services: [{ metadata: { name: "rewards" }, spec: { selector: { app: "rewards" }, ports: [{ port: 80, targetPort: 3000 }] } }], pods: [pod("rewards-1", { app: "rewards" }, containers)], secrets: { rewards: env } });
    c.programs(["sh", "node"]);
    const own = newApp(undefined, c.kube);
    try {
      own.db.prepare("INSERT INTO db_connections (id, fields_json, has_password, created_at) VALUES ('a', ?, 0, '')").run(fields_json);
      const on = await own.dbs.connections.connect("a");
      assert.deepEqual([on.state, on.problem, on.notes], ["on", null, []]);
      assert.deepEqual(await own.rows("a", "SELECT ssl::text FROM pg_stat_ssl WHERE pid = pg_backend_pid()"), [[encrypted === "never" ? "false" : "true"]]);
      assert.equal(c.calls().match(/"exec"/g)!.length, 1);
    } finally {
      await own.close();
      const pids = c.podPids();
      await c.end();
      await mine.stop();
      assert.equal(pids.some(isAlive), false);
    }
  });
}

test("prod: asks once before the helper runs, and then no more", { skip }, async () => {
  const saved = await app.dbs.save({ id: null, fields: wanted("through", { stage: "prod", may: "read" }) });
  const before = cluster.podPids().length;
  const asked = await app.dbs.connections.connect(saved.id);
  assert.equal(asked.state, "off");
  assert.match(asked.asks!, /This is production.*a small helper/);
  assert.deepEqual([(await app.dbs.try({ id: saved.id, fields: saved.fields })).asks, cluster.podPids().length], [true, before]);
  assert.equal((await app.dbs.connections.connect(saved.id, true)).state, "on");
  await app.dbs.connections.disconnect(saved.id);
  assert.equal((await app.dbs.connections.connect(saved.id)).state, "on");
  await app.dbs.connections.disconnect(saved.id);
  // Another target is another pod.
  await app.dbs.save({ id: saved.id, fields: { ...saved.fields, way: { ...saved.fields.way, target: { kind: "pod", name: "api-1" } } as DbFields["way"] } });
  assert.notEqual((await app.dbs.connections.connect(saved.id)).asks, null);
});

const other = async (port: number) => {
  const c = new pg.Client({ host: "127.0.0.1", port, user: "boss", password: PASSWORD, database: "postgres" });
  c.on("error", () => {});
  await c.connect();
  return c;
};

test("its own port on this computer: another program gets in, an agent does not, and it is the same one next time", { skip: skip || (process.platform !== "darwin" && "only on a Mac") }, async () => {
  const plain = await app.dbs.save({ id: null, fields: wanted("through") });
  assert.equal((await app.dbs.connections.connect(plain.id)).port, null);
  await app.dbs.connections.disconnect(plain.id);
  const { id } = await app.dbs.save({ id: null, fields: wanted("through", { openPort: true }) });
  const on = await app.dbs.connections.connect(id);
  assert.ok(DATABASE_PORTS.includes(on.port!), on.notes.join());
  const client = await other(on.port!);
  assert.equal((await client.query("SELECT current_user::text AS who")).rows[0].who, "boss");
  // As everything an agent starts: the lock lets it neither in nor take the port.
  const code = `const n = require("node:net"); const s = n.connect(${on.port}, "127.0.0.1"); s.on("connect", () => { console.log("in"); process.exit(); }); s.on("error", (e) => { const l = n.createServer(); l.on("error", (x) => console.log(e.code, x.code)); l.listen(${DATABASE_PORTS.at(-1)}, "127.0.0.1", () => (console.log("took it"), process.exit())); });`;
  const [program, args] = locked(process.execPath, ["-e", code]);
  assert.equal(execFileSync(program, args, { encoding: "utf8" }).trim(), "EPERM EPERM");
  // Nobody uses the app itself; the other program goes on.
  await app.dbs.connections.tidy(Date.now() + 3_600_000);
  assert.equal(app.dbs.connections.get(id).state, "on");
  assert.equal((await client.query("SELECT 1 AS one")).rows[0].one, 1);
  await app.dbs.connections.disconnect(id);
  await assert.rejects(other(on.port!));
  assert.equal((await app.dbs.connections.connect(id)).port, on.port);
  await app.dbs.connections.disconnect(id);
  const taker = createServer().listen(on.port!, "127.0.0.1");
  await new Promise((r) => taker.once("listening", r));
  const moved = await app.dbs.connections.connect(id);
  taker.close();
  assert.notEqual(moved.port, on.port);
  assert.match(moved.notes.join(), new RegExp(`Another program uses the port ${on.port}, so this one is at ${moved.port}`));
  await app.dbs.connections.disconnect(id);
});

test("its own port: what comes from a container, or from nobody known, is turned away", async () => {
  for (const [who, gets] of [["com.docker.backend /Applications/Docker.app/x", false], ["limactl", false], [null, false], ["DBeaver /Applications/DBeaver.app/x", true]] as const) {
    const port = new LocalPort(async (s) => void s.end("hello"), async () => who);
    const at = await port.listen(null, new Set());
    const heard = await new Promise<string>((r) => {
      let t = "";
      connect(at!, "127.0.0.1").on("data", (d) => (t += String(d))).on("error", () => {}).on("close", () => r(t));
    });
    port.close();
    assert.equal(heard, gets ? "hello" : "", String(who));
  }
});

test("the steps: how far it got, what stopped it, kept without an address until it connects again", { skip }, async () => {
  const { id } = await app.dbs.save({ id: null, fields: wanted("through") });
  const states = () => app.dbs.connections.get(id).steps.map((s) => `${s.id} ${s.state}`).join(", ");
  const db = { user: "boss", word: PASSWORD };
  const cases: [string, Record<string, string>, string, RegExp][] = [
    ["sign-in", { "get deployment": "error: You must be logged in to the server (Unauthorized)" }, "cluster failed", /Sign in again/],
    ["VPN", { "get deployment": "Unable to connect to the server: dial tcp 10.1.2.3:443: i/o timeout" }, "cluster failed", /VPN/],
    ["too old", { "get deployment": 'error: exec plugin: invalid apiVersion "client.authentication.k8s.io/v1alpha1"' }, "cluster failed", /too old/],
    ["pod", { "get pods": 'Error from server (Forbidden): pods is forbidden: User "x" cannot list resource "pods"' }, "cluster done, pod failed", /may not/],
    ["exec", { exec: 'Error from server (Forbidden): pods "api-1" is forbidden: User "x" cannot create resource "pods/exec"' }, "cluster done, pod done, values done, helper failed", /pods\/exec/],
    ["port", { "port-forward": 'Error from server (Forbidden): pods "api-1" is forbidden: User "x" cannot create resource "pods/portforward"' }, "cluster done, pod done, values done, helper done, port failed", /pods\/portforward/],
  ];
  for (const [name, fail, steps, message] of cases) {
    cluster.world.fail = fail;
    cluster.save();
    const c = await app.dbs.connections.connect(id);
    assert.equal(c.state, "failed");
    assert.equal(states(), steps, name);
    assert.match(c.problem!, message, name);
    assert.equal(c.failed!.step, steps.split(", ").at(-1)!.split(" ")[0]);
  }
  cluster.world.fail = {};
  cluster.world.secrets.login = { ...db, word: "wrong-word" };
  cluster.save();
  const wrong = await app.dbs.connections.connect(id);
  assert.equal(states(), "cluster done, pod done, values done, helper done, port done, login failed");
  assert.match(wrong.problem!, /doesn't accept this user and password/);
  assert.doesNotMatch(JSON.stringify(app.db.prepare("SELECT * FROM db_connections").all()), /wrong-word|127\.0\.0\.1|10\.1\.2/);
  await app.dbs.connections.disconnect(id);
  assert.equal(app.dbs.connections.get(id).failed!.step, "login");
  cluster.world.secrets.login = db;
  cluster.save();
  const on = await app.dbs.connections.connect(id);
  assert.deepEqual([on.state, on.failed, on.steps.every((s) => s.state === "done")], ["on", null, true]);
  await app.dbs.connections.disconnect(id);
  // In the pod itself, with nothing on that port.
  const nothing = await app.dbs.connections.try(null, wanted("forward", { port: { from: "typed", value: "5999" } }));
  assert.deepEqual(nothing.steps.at(-1), { id: "port", state: "failed" });
  assert.match(nothing.message, /Nothing answers on this port in the pod/);
});

test("the wrong variable for the user is named, and changing only that works while no list comes", { skip }, async () => {
  const wrong = wanted("through", { user: inPod("DB_PORT") });
  const { id } = await app.dbs.save({ id: null, fields: wrong });
  const failed = await app.dbs.connections.connect(id);
  assert.equal(failed.problem, "The user is set to DB_PORT, which holds the port. Choose the variable with the user name.");
  assert.deepEqual(failed.steps.at(-1), { id: "values", state: "failed" });
  assert.equal((await app.dbs.try({ id, fields: wrong })).message, failed.problem);

  const { context, namespace } = DEV;
  const target = { kind: "deployment", name: "api" } as const;
  cluster.world.fail = { "get namespaces": "error: You must be logged in to the server (Unauthorized)", "get services": 'Error from server (Forbidden): services is forbidden: User "x" cannot list resource "services"' };
  cluster.world.slow = { "get deployment": 1500 };
  cluster.save();
  await assert.rejects(cluster.kube.namespaces({ context }), /Sign in again/);
  await cluster.kube.targets({ context, namespace }).catch((err: Error) => assert.equal(err.name, "AppError"));
  // One that hangs on is in nobody's way.
  const slow = cluster.kube.variables({ context, namespace, target, container: null });
  const saved = await app.dbs.save({ id, fields: wanted("through") });
  assert.deepEqual([saved.fields.user, saved.fields.host, saved.failed], [inPod("DB_USER"), inPod("DB_HOST"), null]);
  const connecting = app.dbs.connections.connect(id);
  // The lists come while it connects and when it is connected, too.
  assert.ok((await cluster.kube.variables({ context, namespace, target, container: null })).variables.some((v) => v.name === "DB_USER"));
  assert.equal((await connecting).state, "on");
  assert.ok((await cluster.kube.variables({ context, namespace, target, container: null })).variables.length > 3);
  await slow;
  const about = app.dbs.connections.about(id);
  assert.deepEqual([about.host, about.port, about.user, about.database, about.pod, about.container, about.sessions.length], ["127.0.0.1", server.port, "boss", "postgres", "api-1", "web", 1]);
  assert.equal(JSON.stringify(about).includes("pass'w"), false);
  cluster.world.fail = {};
  cluster.world.slow = {};
  cluster.save();
  await app.dbs.connections.disconnect(id);
  await assert.rejects(app.dbs.save({ id, fields: wanted("through", { user: inPod("--token") }) }), /not the name of a variable/);
});
test("about: a value that comes from the variable of the password is not shown", { skip }, async () => {
  const { id } = await app.dbs.save({ id: null, fields: wanted("through", { user: inPod("DB_PASSWORD") }) });
  assert.equal((await app.dbs.connections.connect(id)).state, "failed");
  assert.equal(app.dbs.connections.about(id).user, null);
});
test("what is kept of a failure has no address", () => {
  assert.equal(withoutAddresses("No entry for host 10.0.0.1, db.x.rds.example.com, fd00:1:2::7 or my-db; pods/exec", ["my-db"]), "No entry for host …, …, … or …; pods/exec");
});

test("a program that the Kubernetes settings start can't write in the app's folder", { skip: process.platform !== "darwin" && "the lock is only on a Mac" }, async () => {
  const c = fakeCluster();
  try {
    lockAround(c.dir, 4310);
    const program = join(c.dir, "..", `kubectl-${process.pid}`);
    const mark = join(c.dir, "pressed");
    writeFileSync(program, `#!/bin/sh\necho x > '${mark}' && echo wrote || echo refused\n`);
    chmodSync(program, 0o755);
    const { stdout } = await new Kubectl({ program, env: process.env }).run(["config"], null);
    assert.equal(stdout.trim(), "refused");
    assert.equal(existsSync(mark), false);
    rmSync(program);
  } finally {
    await c.end();
  }
});
