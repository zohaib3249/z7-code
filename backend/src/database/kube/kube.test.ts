import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { join } from "node:path";
import { isAlive, until } from "../../test/fakeClaude.ts";
import { listProcesses, withDescendants } from "../../lib/processTree.ts";
import type { DbValue } from "../../../../shared/database.ts";
import { Kube, type Wanted } from "./kube.ts";
import { Kubectl, usersEnv } from "./kubectl.ts";
import { DEV, fakeCluster, localServer, pod, workload, type World } from "./test/world.ts";

const ends: (() => unknown)[] = [];
afterEach(async () => {
  for (const end of ends.splice(0).reverse()) await end();
});
function cluster(change?: Partial<World>) {
  const c = fakeCluster(change);
  ends.push(c.end);
  return c;
}
const echo = async () => {
  const s = await localServer((c) => c.pipe(c));
  ends.push(s.close);
  return s;
};
const v = (name: string): DbValue => ({ from: "pod", name });
const typed = (value: string): DbValue => ({ from: "typed", value });
const want = (change: Omit<Partial<Wanted>, "way"> & { way?: Partial<Wanted["way"]> }): Wanted => ({ kind: "postgres", host: null, port: null, user: null, password: null, database: null, ...change, way: { by: "kube", ...DEV, target: { kind: "deployment", name: "api" }, container: null, how: "through", ...change.way } });
const say = (socket: Socket, text: string) =>
  new Promise<string>((resolve, reject) => {
    socket.once("data", (d) => resolve(String(d)));
    socket.once("error", reject);
    socket.once("close", () => reject(new Error("closed")));
    socket.write(text);
  });
const plain = (pattern: RegExp) => (err: Error) => {
  assert.equal(err.name, "AppError");
  assert.match(err.message, pattern);
  return true;
};

const API = { app: "api" };
const app = (env: object[] = [], envFrom: object[] = []) => [{ name: "web", ports: [{ containerPort: 8080 }], env, envFrom }] as never;

test("clusters, with none switched, and the namespaces of one", async () => {
  const c = cluster();
  assert.deepEqual(await c.kube.contexts(), { contexts: [{ name: DEV.context, cluster: "dev", namespace: "shop" }, { name: "prod", cluster: "prod", namespace: null }], current: "prod" });
  assert.deepEqual(await c.kube.namespaces(DEV), { namespaces: ["default", "shop"] });
  c.world.fail["get namespaces"] = 'Error from server (Forbidden): namespaces is forbidden: User "me" cannot list resource "namespaces" in API group "" at the cluster scope';
  c.save();
  assert.deepEqual(await c.kube.namespaces(DEV), { namespaces: ["shop"] });
  assert.deepEqual(await c.kube.namespaces({ context: "prod" }), { namespaces: [] });
});

test("targets: pods of a workload are one, the rest stand alone; what may not be seen is left out", async () => {
  const c = cluster({
    deployments: [workload("api", API, app())],
    statefulsets: [workload("db", { app: "db" }, [{ name: "postgres", ports: [{ containerPort: 5432 }] }])],
    services: [{ metadata: { name: "db" }, spec: { selector: { app: "db" }, ports: [{ port: 5432 }] } }, { metadata: { name: "rds" }, spec: { type: "ExternalName" } }],
    pods: [pod("api-1", API, app()), pod("api-2", API, app(), { ready: false }), pod("db-0", { app: "db" }, [{ name: "postgres" }], { ready: false }), pod("tool", {}, [{ name: "sh" }])],
  });
  assert.deepEqual((await c.kube.targets(DEV)).targets, [
    { kind: "deployment", name: "api", containers: ["web"], ports: [8080], ready: true },
    { kind: "statefulset", name: "db", containers: ["postgres"], ports: [5432], ready: false },
    { kind: "service", name: "db", containers: ["postgres"], ports: [5432], ready: false },
    { kind: "pod", name: "tool", containers: ["sh"], ports: [], ready: true },
  ]);
  c.world.fail["get deployments"] = c.world.fail["get statefulsets"] = c.world.fail["get services"] = "Error from server (Forbidden): x is forbidden";
  c.save();
  assert.deepEqual((await c.kube.targets(DEV)).targets.map((t) => t.name), ["api-1", "api-2", "db-0", "tool"]);
});

const secretSetup = () => ({
  deployments: [workload("api", API, app())],
  pods: [pod("api-1", API, app(
    [
      { name: "DB_HOST", value: "127.0.0.1" },
      { name: "DB_PASSWORD", valueFrom: { secretKeyRef: { name: "db-login", key: "pass.word" } } },
      { name: "DB_USER", valueFrom: { configMapKeyRef: { name: "db-setup", key: "user" } } },
      { name: "DATABASE_URL", value: "postgres://$(DB_USER):$(APP_TOKEN)@127.0.0.1:$(PORT_LATER)/shop$$1" },
      { name: "LOG_LEVEL", value: "info" },
    ],
    [{ prefix: "APP_", secretRef: { name: "more" } }, { configMapRef: { name: "db-setup" } }],
  ))],
  secrets: { "db-login": { "pass.word": "hunter2 +&ü\n", other: "never-wanted" }, more: { TOKEN: "tok%40en", DB_PORT: "5999" } },
  configmaps: { "db-setup": { user: "shop", PORT_LATER: "6000", DB_NAME: "orders" } },
});

test("variables: names and where they are from, never a value", async () => {
  const c = cluster(secretSetup());
  const { variables } = await c.kube.variables({ ...DEV, target: { kind: "deployment", name: "api" }, container: "web" });
  assert.deepEqual(variables.map((x) => [x.name, x.from, x.source, x.like].join(" ")), [
    "APP_DB_PORT secret more port", "DATABASE_URL plain  url", "DB_HOST plain  host", "DB_NAME config db-setup database", "DB_PASSWORD secret db-login password", "DB_USER config db-setup user",
    "APP_TOKEN secret more ", "LOG_LEVEL plain  ", "PORT_LATER config db-setup ", "user config db-setup ",
  ]);
  assert.doesNotMatch(JSON.stringify(variables), /hunter2|tok|5999|127\.0|info/);
});

test("variables: when the secret may not be read, the container is asked for its names", async () => {
  const c = cluster({ ...secretSetup(), env: { web: { DB_HOST: "x", APP_TOKEN: "tok=\nMORE=1", APP_DB_PORT: "5999" } }, fail: { "get secret": 'Error from server (Forbidden): secrets "more" is forbidden: User "me" cannot get resource "secrets"' } });
  c.programs(["awk"]);
  const { variables } = await c.kube.variables({ ...DEV, target: { kind: "deployment", name: "api" }, container: null });
  assert.deepEqual(variables.filter((x) => x.source === "more").map((x) => x.name), ["APP_DB_PORT", "APP_TOKEN"]);
  assert.equal(variables.some((x) => x.name === "MORE"), false);
});

test("values are read when it connects: secret, config map, filled in by Kubernetes; only the ones asked for", async () => {
  const db = await echo();
  const c = cluster(secretSetup());
  c.programs(["sh", "python3"]);
  const t = await c.kube.open(want({ host: v("DB_HOST"), port: typed(String(db.port)), user: v("DB_USER"), password: v("DB_PASSWORD"), database: v("DB_NAME") }));
  assert.deepEqual(t.values, { kind: null, host: "127.0.0.1", port: db.port, user: "shop", password: "hunter2 +&ü\n", database: "orders" });
  assert.equal(t.serverName, "127.0.0.1");
  assert.equal(await say(await t.connect(), "hello"), "hello");

  const u = await c.kube.open(want({ host: v("DATABASE_URL"), port: typed(String(db.port)) }));
  assert.deepEqual(u.values, { kind: "postgres", host: "127.0.0.1", port: db.port, user: "shop", password: "tok@en", database: "shop$1" });
  assert.doesNotMatch(c.calls(), /hunter2|tok|=127\.0\.0\.1:|orders|never-wanted/);
  assert.doesNotMatch(c.calls(), new RegExp(String(db.port)));
});

test("values: not allowed to read the secret, the container prints that one", async () => {
  const db = await echo();
  const c = cluster({ ...secretSetup(), env: { web: { DB_PASSWORD: "from-pod" } }, fail: { "get secret": "Error from server (Forbidden): secrets is forbidden" } });
  c.programs(["sh", "python3", "printenv"]);
  const asked = want({ host: v("DB_HOST"), port: typed(String(db.port)), password: v("DB_PASSWORD") });
  assert.equal((await c.kube.open(asked)).values.password, "from-pod");
  await assert.rejects(c.kube.open({ ...asked, password: v("NOT_THERE") }), plain(/"NOT_THERE" is not set in this pod/));
  c.world.fail.exec = 'Error from server (Forbidden): pods "api-1" is forbidden: User "me" cannot create resource "pods/exec"';
  c.save();
  await assert.rejects(c.kube.open(asked), plain(/may not read it from the cluster, and the container can't show it/));
});

test("every trouble in plain words, with what to do, and nothing of what kubectl said", async () => {
  const troubles: [string, RegExp][] = [
    ["Unable to connect to the server: getting credentials: exec: executable aws failed with exit code 255\nError when retrieving token from sso: Token has expired and refresh failed SECRET", /sign-in to the cluster .* has run out.*Sign in again/s],
    ["error: You must be logged in to the server (Unauthorized) SECRET", /Sign in again/],
    ["Unable to connect to the server: getting credentials: exec: executable gke-gcloud-auth-plugin not found\nSECRET", /needs the program "gke-gcloud-auth-plugin".*Install it/],
    ['Unable to connect to the server: getting credentials: exec: "/opt/x/aws": executable file not found in $PATH SECRET', /needs the program "aws"/],
    ["Unable to connect to the server: dial tcp 10.1.2.3:443: i/o timeout SECRET", /can't be reached.*VPN/],
    ["Unable to connect to the server: dial tcp: lookup SECRET.eks.amazonaws.com: no such host", /can't be reached.*VPN/],
    ["The connection to the server 10.0.0.1:6443 was refused - did you specify the right host or port? SECRET", /can't be reached/],
    ["Unable to connect to the server: x509: certificate signed by unknown authority SECRET", /certificate does not fit/],
    ['Error from server (Forbidden): pods is forbidden: User "SECRET" cannot list resource "pods" in API group "" in the namespace "shop"', /Your user may not .* namespace "shop".*Ask/],
    ["panic: SECRET", /a reason Z7 Code does not know.*terminal/],
  ];
  const c = cluster({ deployments: [workload("api", API, app())], pods: [pod("api-1", API, app())] });
  for (const [text, message] of troubles) {
    c.world.fail = { "get pods": text };
    c.save();
    await assert.rejects(c.kube.targets(DEV), (err: Error) => plain(message)(err) && (assert.doesNotMatch(err.message, /SECRET|10\.\d/), true));
  }
  c.world.fail = {};
  c.save();
  await assert.rejects(c.kube.targets({ ...DEV, context: "old" }), plain(/"old" is not in your Kubernetes settings any more/));
  await assert.rejects(c.kube.open(want({ host: typed("db"), way: { target: { kind: "deployment", name: "gone" } } })), plain(/"gone" is not in the namespace "shop"/));
  await assert.rejects(c.kube.open(want({ host: typed("db"), way: { container: "old" } })), plain(/container "old" is not in this pod any more/));
  await assert.rejects(c.kube.open(want({})), plain(/host of the database is missing/));
  await assert.rejects(new Kube({ program: join(c.dir, "no-kubectl"), env: c.env }).contexts(), plain(/kubectl was not found.*Install it/));
  c.world.pods = [pod("api-1", API, app(), { ready: false })];
  c.save();
  await assert.rejects(c.kube.open(want({ host: typed("db") })), plain(/No pod of "api" is ready/));
});

test("nothing that could be an option or more than a name gets to kubectl or the pod", async () => {
  const c = cluster({ deployments: [workload("api", API, app())], pods: [pod("api-1", API, app([{ name: "DB_HOST", value: "db; rm -rf /" }]))] });
  for (const context of ["--kubeconfig=/x", "", "a\nb"]) await assert.rejects(c.kube.namespaces({ context }), plain(/not the name of a cluster/));
  await assert.rejects(c.kube.targets({ ...DEV, namespace: "-x" }), plain(/not the name of a namespace/));
  for (const name of ["-x", "a/b", "A b"]) await assert.rejects(c.kube.variables({ ...DEV, target: { kind: "pod", name }, container: null }), plain(/not a name/));
  assert.equal(c.calls(), "");
  await assert.rejects(c.kube.open(want({ host: v("--help") })), plain(/not the name of a variable/));
  for (const host of [v("DB_HOST"), typed("-oProxy"), typed("a b"), typed("$(id)")]) await assert.rejects(c.kube.open(want({ host })), plain(/not written like a host name/));
  assert.doesNotMatch(c.calls(), /exec|--help|rm -rf/);
});

test("stop works while kubectl hangs, and nothing of it runs on", async () => {
  const c = cluster({ slow: { "get deployment": 60_000 } });
  const stop = new AbortController();
  const opening = c.kube.open(want({ host: typed("db") }), stop.signal);
  await until(() => c.calls() !== "", "kubectl to start");
  const children = withDescendants(listProcesses(), [process.pid]).filter((p) => p.parent === process.pid && p.group === p.pid).map((p) => p.pid);
  assert.ok(children.length > 0);
  stop.abort();
  await assert.rejects(opening, plain(/Stopped/));
  await until(() => !children.some(isAlive), "kubectl to be gone");
});

const database = (name: string, at = "2026-12-01T00:00:00Z") => pod(name, { app: "db" }, [{ name: "postgres", ports: [{ name: "pg", containerPort: 5432 }] }], { at });
const forwarded = (port: number, how: Partial<Wanted["way"]> = {}) => want({ port: typed("6432"), way: { how: "forward", target: { kind: "service", name: "db" }, ...how } });
const dbService = { metadata: { name: "db" }, spec: { selector: { app: "db" }, ports: [{ port: 6432, targetPort: "pg" }] } };

test("forward: to the newest ready pod; the pod is replaced and the same tunnel goes on", async () => {
  const [one, two] = [await localServer((s) => void s.on("data", () => s.write("one"))), await localServer((s) => void s.on("data", () => s.write("two")))];
  ends.push(one.close, two.close);
  const c = cluster({ services: [dbService], pods: [database("db-old", "2026-11-01T00:00:00Z"), database("db-1")], forward: { "db-1": { 5432: one.port }, "db-2": { 5432: two.port } } });
  const t = await c.kube.open(forwarded(6432));
  assert.equal(t.serverName, "db.shop.svc");
  const first = await t.connect();
  assert.equal(await say(first, "?"), "one");
  assert.match(c.calls(), /"port-forward","--address=127\.0\.0\.1","pod\/db-1",":5432"/);
  const closed = new Promise((r) => first.once("close", r));
  c.world.pods = [database("db-2")];
  c.save();
  await closed;
  assert.equal(await say(await t.connect(), "?"), "two");
  await t.close();
  await assert.rejects(t.connect(), plain(/Connect again/));
});

test("forward: nothing on that port in the pod; and a way that can't come back is said once", async () => {
  const c = cluster({ services: [dbService], pods: [database("db-1")] });
  const t = await c.kube.open(forwarded(6432));
  await assert.rejects(say(await t.connect(), "?"), plain(/Nothing answers on this port in the pod/));
  const said: string[] = [];
  t.onLost((m) => said.push(m));
  c.world.pods = [];
  c.world.fail["get service"] = "error: You must be logged in to the server (Unauthorized)";
  c.save();
  await until(() => said.length > 0, "to hear of it", 5_000);
  assert.match(said.join(), /Sign in again/);
  await assert.rejects(t.connect(), plain(/Connect again/));
});

test("the port on this computer lets only the app's own sockets through", async () => {
  const db = await echo();
  const c = cluster({ deployments: [workload("api", API, app())], pods: [pod("api-1", API, app())] });
  c.programs(["sh", "python3"]);
  const t = await c.kube.open(want({ host: typed("127.0.0.1"), port: typed(String(db.port)) }));
  await until(() => db.open.size === 1, "the first connection");
  const stranger = connect(t.port, t.host);
  let heard = "";
  stranger.on("data", (d) => (heard += String(d))).on("error", () => {});
  stranger.write("let me in");
  assert.equal(await say(await t.connect(), "mine"), "mine");
  await new Promise((r) => stranger.once("close", r));
  assert.equal(heard, "");
  // As pg does it: takes a socket and connects it itself.
  const own = t.socket();
  own.connect(t.port, t.host);
  assert.equal(await say(own, "pg"), "pg");
});

test("through: the pod is replaced by one with other programs, the next connection finds it", async () => {
  const db = await echo();
  const c = cluster({ deployments: [workload("api", API, app())], pods: [pod("api-1", API, app())] });
  c.programs(["sh", "python3"]);
  const t = await c.kube.open(want({ host: typed("127.0.0.1"), port: typed(String(db.port)) }));
  assert.equal(await say(await t.connect(), "a"), "a");
  c.world.pods = [pod("api-2", API, app())];
  c.save();
  await until(() => c.podPids().length === 2, "the helper in the new pod", 5_000);
  const both = await Promise.all([t.connect(), t.connect()]);
  assert.deepEqual(await Promise.all([say(both[0]!, "b"), say(both[1]!, "c")]), ["b", "c"]);
  assert.match(c.calls(), /"exec","--stdin","api-2"/);
});

const RDS = "db.abc123.eu-west-1.rds.example.com";
test("the way is found out: in the pod, a service of the cluster, or through the pod", async () => {
  const db = await echo();
  const c = cluster({
    deployments: [workload("api", API, app())],
    services: [{ metadata: { name: "pg", namespace: "data" }, spec: { selector: { app: "db" }, ports: [{ port: 6432, targetPort: "pg" }] } }, { metadata: { name: "outside", namespace: "shop" }, spec: { type: "ExternalName", externalName: RDS } }],
    pods: [pod("api-1", API, [...app(), { name: "cloud-sql-proxy" }] as never), { ...database("db-1"), metadata: { ...database("db-1").metadata, namespace: "data" } }],
    forward: { "api-1": { 5432: db.port }, "db-1": { 5432: db.port } },
  });
  c.programs(["sh"]);
  const auto = (host: string | null, port: string | null = null) => want({ host: host === null ? null : typed(host), port: port === null ? null : typed(port), way: { how: "auto" } });
  for (const host of [null, "localhost", "127.0.0.1"]) assert.equal(await say(await (await c.kube.open(auto(host, "5432"))).connect(), "hi"), "hi");
  for (const host of ["pg.data", "pg.data.svc", "pg.data.svc.cluster.local", "db-1.pg.data.svc.cluster.local"]) {
    const t = await c.kube.open(auto(host, host.startsWith("db-1") ? "5432" : "6432"));
    assert.equal(await say(await t.connect(), "hi"), "hi");
    assert.equal(t.serverName, host);
  }
  assert.doesNotMatch(c.calls(), /"exec"/);
  assert.match(c.calls(), /"--namespace=data","port-forward","--address=127\.0\.0\.1","pod\/db-1",":5432"/);
  for (const host of [RDS, "outside", "10.0.0.7", "elsewhere"]) await assert.rejects(c.kube.open(auto(host)), plain(/needs Python or Node/));
  c.world.pods = c.world.pods.slice(0, 1);
  c.save();
  await assert.rejects(c.kube.open(auto("pg.data")), plain(/Nothing runs behind "pg" right now/));
  await assert.rejects(c.kube.open(auto("/cloudsql/x")), plain(/through a file and not over the network/));
});

test("no right to one way: the other is taken where it can work, else the right is named", async () => {
  const db = await echo();
  const c = cluster({ deployments: [workload("api", API, app())], services: [{ metadata: { name: "pg", namespace: "data" }, spec: { selector: { app: "db" }, ports: [{ port: db.port }] } }], pods: [pod("api-1", API, app()), { ...database("db-1"), metadata: { ...database("db-1").metadata, namespace: "data" } }], fail: { "port-forward in data": 'Error from server (Forbidden): pods "db-1" is forbidden: User "me" cannot create resource "pods/portforward" in API group ""' } });
  c.programs(["sh", "node"]);
  const asked = want({ host: typed("localhost.data"), port: typed(String(db.port)), way: { how: "auto" } });
  // The name leads to this computer for the "pod", and to a service for the cluster.
  c.world.services.push({ metadata: { name: "localhost", namespace: "data" }, spec: { selector: { app: "db" }, ports: [{ port: db.port }] } });
  c.save();
  await assert.rejects(c.kube.open(asked), plain(/may not open a port to a pod|does not find/));
  assert.match(c.calls(), /"exec","--stdin","api-1"/);
  c.world.fail = { "port-forward": c.world.fail["port-forward in data"]! };
  c.save();
  await assert.rejects(c.kube.open(want({ host: typed(RDS), way: { how: "auto" } })), plain(/does not find the database server by its name/));
  await assert.rejects(c.kube.open(want({ host: typed("127.0.0.1"), port: typed(String(db.port)) })), plain(/open a port to a pod .* the right "pods\/portforward"/));
  c.world.fail = { exec: 'Error from server (Forbidden): pods "api-1" is forbidden: User "me" cannot create resource "pods/exec" in API group ""' };
  c.save();
  await assert.rejects(c.kube.open(want({ host: typed(RDS), way: { how: "auto" } })), plain(/run a command in a pod .* the right "pods\/exec"/));
  await until(() => !c.podPids().some(isAlive), "the helpers to end");
});

test("the container is the app and not what stands beside it", async () => {
  const c = cluster({ deployments: [workload("api", API, app())], pods: [pod("api-1", API, [{ name: "istio-proxy", env: [{ name: "ISTIO", value: "1" }] }, { name: "vault-agent" }, { name: "worker", env: [{ name: "QUEUE", value: "q" }] }, ...app([{ name: "DB_HOST", value: "127.0.0.1" }])] as never)] });
  c.programs(["sh"]);
  const at = { ...DEV, target: { kind: "deployment" as const, name: "api" }, container: null };
  assert.deepEqual((await c.kube.variables(at)).variables.map((x) => x.name), ["DB_HOST"]);
  assert.equal((await c.kube.open(want({ host: v("DB_HOST"), way: { how: "auto" } }))).values.host, "127.0.0.1");
});

test("secrets are read with one call each", async () => {
  const c = cluster(secretSetup());
  await c.kube.open(want({ host: v("DB_HOST"), port: v("APP_DB_PORT"), user: v("DB_USER"), password: v("DB_PASSWORD"), database: v("DB_NAME"), way: { how: "auto" } }));
  assert.deepEqual([c.calls().match(/"configmap","db-setup"/g)!.length, c.calls().match(/"secret","db-login"/g)!.length, c.calls().match(/"secret","more"/g)!.length], [1, 1, 1]);
});

test("when the app is ended hard, kubectl and what runs in the pod end too", async () => {
  const db = await echo();
  const c = cluster({ deployments: [workload("api", API, app())], services: [dbService], pods: [pod("api-1", API, app()), database("db-1")], forward: { "db-1": { 5432: db.port } } });
  c.programs(["sh", "python3"]);
  const child = join(c.dir, "child.ts");
  const here = new URL("./kube.ts", import.meta.url).href;
  writeFileSync(child, `const { Kube } = await import(${JSON.stringify(here)});
const kube = new Kube({ program: ${JSON.stringify(new URL("./test/fakeKubectl.mjs", import.meta.url).pathname)}, env: process.env });
const [a, b] = [await kube.open(${JSON.stringify(want({ host: typed("127.0.0.1"), port: typed(String(db.port)) }))}), await kube.open(${JSON.stringify(forwarded(6432))})];
(globalThis as any).keep = [await a.connect(), await b.connect()];
console.log("up"); process.stdin.on("data", () => process.exit(1));`);
  const server = spawn(process.execPath, [child], { env: c.env, stdio: ["pipe", "pipe", "inherit"] });
  ends.push(() => server.kill("SIGKILL"));
  await new Promise((r) => server.stdout.once("data", r));
  const pids = [...withDescendants(listProcesses(), [server.pid!]).map((p) => p.pid), ...c.podPids()];
  assert.ok(pids.length >= 4);
  server.stdin.write("x");
  await until(() => !pids.some(isAlive), "all to be gone", 5_000);
});

test("started without a terminal, it looks where the user's shell looks", async () => {
  const c = cluster();
  mkdirSync(join(c.dir, "home"));
  const shell = join(c.dir, "shell");
  writeFileSync(shell, `#!/bin/sh\necho "Welcome!"\nexport PATH="/from/shell:/usr/bin:/bin" AWS_PROFILE=dev KUBECONFIG=/k TOKEN=x\neval "$2"\n`, { mode: 0o755 });
  const env = await usersEnv({ SHELL: shell, PATH: "/usr/bin", KUBECONFIG: "/mine" });
  assert.match(env.PATH!, /^\/from\/shell:\/usr\/bin:\/bin:.*\/opt\/homebrew\/bin/);
  assert.deepEqual([env.AWS_PROFILE, env.KUBECONFIG, env.TOKEN], ["dev", "/mine", undefined]);
  assert.equal((await usersEnv({ SHELL: shell, PATH: "/usr/bin", TERM: "xterm" })).AWS_PROFILE, undefined);
});

test("of two kubectl the newest is taken, also when the old one comes first", async () => {
  const c = cluster();
  const dirs = [["old", "v1.21.3"], ["new", "v1.33.1"]].map(([name, version]) => {
    const at = join(c.dir, name!);
    mkdirSync(at);
    writeFileSync(join(at, "kubectl"), `#!/bin/sh\ncase "$1" in version) echo '{"clientVersion":{"gitVersion": "${version}"}}';; *) echo ${name};; esac\n`, { mode: 0o755 });
    return at;
  });
  assert.equal((await new Kubectl({ env: { PATH: `${dirs.join(":")}:/usr/bin:/bin`, HOME: c.dir } }).run(["config"], null)).stdout.trim(), "new");
});
