import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server as Net, type Socket } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, afterEach, test } from "node:test";
import type { DbFound, DbGiven } from "../../../../shared/database.ts";
import { tempHome } from "../../test/tempHome.ts";
import { MethodRegistry, PAGE_ONLY_MESSAGE } from "../../ws/methods.ts";
import { registerDatabaseMethods } from "../methods.ts";
import { type App, newApp, NO_MYSQL, NO_POSTGRES, PASSWORD, pgForm, throwawayMysql, throwawayPostgres } from "../test/world.ts";
import { type Around, type Containers, type Listening, ofDocker, ofLsof, onePerPort } from "./around.ts";
import { helloOf } from "./hello.ts";

const SECRET = "Made-Up_Word-93x";
const home = tempHome();
after(() => home.cleanup());
const apps: App[] = [];
const servers: Net[] = [];
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const s of servers.splice(0)) s.close();
});

/** Never the real computer: what it "has" is written here. */
const around = (listening: Listening[] | null = [], containers: Containers = "missing", env: Record<string, string[]> = {}): Around => ({ usual: [], hello: async (host, port, signal) => (listening?.some((l) => l.port === port) ? helloOf(host, port, signal) : null), listening: async () => listening, containers: async () => containers, sockets: () => [], startedWith: async (id) => env[id] ?? null });
let n = 0;
/** Files by their path in a new folder. */
function folder(files: Record<string, string>): string {
  const root = join(home.dir, `w${(n += 1)}`);
  mkdirSync(root, { recursive: true });
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}
function start(folders: string[], here: Around = around(), leaveOut: string[] = []): App {
  const app = newApp(undefined, undefined, { around: here, folders: () => folders, leaveOut: () => leaveOut });
  apps.push(app);
  return app;
}
const look = async (app: App, at: string | null = null) => app.dbs.finder.inFiles("w", at);
const line = (f: DbFound) => `${f.kind} ${f.user ?? ""}@${f.host ?? ""}:${f.port ?? ""}/${f.database ?? ""} ${f.password ?? "-"} ${f.place}`;
const typed = (value: string) => ({ from: "typed" as const, value });
const given = (f: DbFound, patch: Partial<DbGiven> = {}): DbGiven => ({ name: "Found", kind: f.kind, stage: "local", may: "read", way: { by: "direct" }, file: f.file, host: typed(f.host ?? ""), port: typed(String(f.port)), user: f.user === null ? null : typed(f.user), database: f.database === null ? null : typed(f.database), encrypt: "no", password: { from: "found", id: f.id }, ...patch });
async function listen(on: (s: Socket) => void): Promise<number> {
  const server = createServer((s) => (s.on("error", () => {}), on(s)));
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return (server.address() as { port: number }).port;
}
const packet = (body: Buffer) => Buffer.concat([Buffer.from([body.length, 0, 0, 0]), body]);
const MYSQL = packet(Buffer.concat([Buffer.from([10]), Buffer.from("8.4.0\0"), Buffer.alloc(40, 1)]));
const TDS = Buffer.from([4, 1, 0, 27, 0, 0, 1, 0, 0, 0, 11, 0, 6, 1, 0, 17, 0, 1, 255, 16, 0, 0, 0, 0, 0, 2, 0]);

test("what is found in files: one row for one database, examples last", async () => {
  const root = folder({
    "shop/.git/HEAD": "",
    "shop/.env": `DATABASE_URL="postgres://me:${SECRET}@localhost:5433/shop"\nREDIS_URL=redis://x`,
    "shop/api/.env.local": `DB_HOST=127.0.0.1\nDB_PORT=5433\nDB_NAME=shop\nDB_USER=me\nDB_PASSWORD=${SECRET}`,
    "shop/.env.example": "DATABASE_URL=postgres://user:password@localhost:5432/mydb",
    "shop/live.env": `DATABASE_URL=postgres://me:${SECRET}@db.shop.test/shop?sslmode=require`,
    "shop/node_modules/x/.env": `A=postgres://no:no@localhost/no`,
    "shop/.venv/.env": `A=postgres://no:no@localhost/no`,
    "shop/dist/.env": `A=postgres://no:no@localhost/no`,
    "shop/.claude/worktrees/x/.env": `A=postgres://no:no@localhost/no`,
    "shop-copy/.git": "gitdir: /somewhere/shop/.git/worktrees/copy\n",
    "shop-copy/.env": `A=postgres://no:no@localhost/no`,
    "shop/.env.keys": `A=postgres://no:no@localhost/no`,
    "copies/a/.env": `A=postgres://no:no@localhost/no`,
  });
  const app = start([root, join(root, "shop")], around(), [join(root, "copies")]);
  const { found, notes, files } = await look(app);
  assert.deepEqual(found.map(line), ["postgres me@127.0.0.1:5433/shop found here", "postgres me@db.shop.test:5432/shop found away", "postgres user@127.0.0.1:5432/mydb found here"]);
  assert.deepEqual(found[0]!.from.map((f) => f.text), ["shop/.env, DATABASE_URL", "shop/api/.env.local, DB_HOST"]);
  assert.deepEqual([found[1]!.encrypt, found[2]!.from[0]!.example, files, notes], ["yes", true, 4, []]);
  assert.equal(found[0]!.running, false);
});

test("links leading outside, pipes, huge and closed files are left out", async () => {
  const outside = folder({ "secret.env": "A=postgres://no:no@localhost/no" });
  const root = folder({ "a/.env": "A=postgres://yes:x@localhost/yes", "b/.env": `A=postgres://no:no@localhost/no\n${"#".repeat(300_000)}`, "c/.env": "A=postgres://no:no@localhost/no", "shared/one.txt": "A=postgres://linked:x@localhost/linked" });
  symlinkSync(join(outside, "secret.env"), join(root, ".env"));
  symlinkSync(outside, join(root, "out"));
  symlinkSync(join(root, "shared/one.txt"), join(root, "a/.env.local"));
  mkdirSync(join(root, "d"));
  execFileSync("/usr/bin/mkfifo", [join(root, "d/.env")]);
  chmodSync(join(root, "c/.env"), 0);
  const { found, notes } = await look(start([root]));
  assert.deepEqual(found.map((f) => f.database), ["yes", "linked"]);
  assert.equal(notes.length, 2);
  assert.match(notes.join(), /can’t be opened.*too large/);
});

test("bounds: not the home folder, not the app's own; stopped in the middle", async () => {
  const own = folder({ "x/.env": "" });
  const app = start([homedir()], around(), [own]);
  assert.match((await look(app)).notes.join(), /whole home folder/);
  for (const path of [homedir(), dirname(homedir()), "/", "~"]) await assert.rejects(look(app, path), /whole home folder/);
  await assert.rejects(look(app, join(own, "x")), /its own files/);
  await assert.rejects(look(app, "/not/there"), /no such folder/);
  await assert.rejects(look(app, "relative"), /no such folder/);
  assert.match((await look(start([]))).notes.join(), /knows no repos yet/);

  const many = folder(Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`p${i}/.env`, `DATABASE_URL=postgres://u:x@localhost/d${i}`])));
  const big = start([many]);
  const all = await look(big);
  assert.deepEqual([all.files, all.found.length], [500, 300]);
  assert.match(all.notes.join(), /more than the app looks through.*first 300/);
  const stopped = start([many]);
  await stopped.dbs.finder.here("w");
  const going = look(stopped);
  setTimeout(() => stopped.dbs.finder.stop("w"), 3);
  assert.match((await going).notes.join(), /^Stopped/);
});

test("names inside Docker get their port on this computer", async () => {
  const root = folder({ "shop/api/.env": `A=postgres://me:${SECRET}@db:5432/shop\nB=mysql://me:x@cache-db/other\nC=postgres://me:x@host.docker.internal:5499/three`, "shop/.env": `POSTGRES_USER=boss\nPOSTGRES_PASSWORD=${SECRET}\nPOSTGRES_DB=shop` });
  const docker: Containers = [
    { id: "a", name: "other-db-1", image: "postgres:16", service: "db", folder: "/elsewhere", ports: [{ outside: 5555, inside: 5432 }] },
    { id: "b", name: "shop-db-1", image: "postgres:16", service: "db", folder: join(root, "shop"), ports: [{ outside: 5544, inside: 5432 }] },
  ];
  const { found } = await look(start([root], around([], docker)));
  assert.deepEqual(found.map(line).sort(), ["mysql me@cache-db:3306/other found docker", "postgres boss@127.0.0.1:5544/shop found here", "postgres me@127.0.0.1:5499/three found here", "postgres me@127.0.0.1:5544/shop found here"]);
  assert.match(found.find((f) => f.host === "127.0.0.1" && f.user === "me")!.notes[0]!, /Inside Docker it is called db, port 5432\. From this computer it is port 5544/);
});

test("the first word tells the kind, without a user or a password", async () => {
  const signal = new AbortController().signal;
  const heard: Buffer[] = [];
  const pg = await listen((s) => s.once("data", (d: Buffer) => (heard.push(d), s.write("N"))));
  const my = await listen((s) => s.write(MYSQL));
  const ms = await listen((s) => s.once("data", (d) => (d[0] === 0x12 ? s.write(TDS) : s.destroy())));
  const web = await listen((s) => s.once("data", () => s.end("HTTP/1.1 400 Bad Request\r\n\r\n")));
  const redis = await listen((s) => s.once("data", () => s.end("-ERR unknown\r\n")));
  const mail = await listen((s) => s.write("220 mail\r\n"));
  const mute = await listen(() => {});
  const start = Date.now();
  assert.deepEqual(await Promise.all([pg, my, ms, web, redis, mail, mute].map((p) => helloOf("127.0.0.1", p, signal))), ["postgres", "mysql", "sqlserver", null, null, null, null]);
  assert.ok(Date.now() - start < 1_800);
  assert.equal(heard[0]!.toString("hex"), "0000000804d2162f");
});

test("what runs here: containers, tunnels, what is added already, and parts that can't be seen", async () => {
  const answer = (s: Socket) => s.once("data", () => s.write("S"));
  const [own, inDocker, tunnel, other] = await Promise.all([listen(answer), listen(answer), listen(answer), listen(answer)]);
  const docker: Containers = [{ id: "c1", name: "shop-db", image: "postgres:16", service: null, folder: null, ports: [{ outside: inDocker!, inside: 5432 }] }];
  const lite = folder({ "app/.git/HEAD": "", "app/not.db": "no database" });
  new DatabaseSync(join(lite, "app/shop.db")).exec("CREATE TABLE a (b)");
  const here = around([{ host: "127.0.0.1", port: own!, program: null }, { host: "127.0.0.1", port: inDocker!, program: "com.docker.backend" }, { host: "127.0.0.1", port: tunnel!, program: "kubectl" }, { host: "127.0.0.1", port: other!, program: "node" }], docker, { c1: ["PATH=/bin", `POSTGRES_PASSWORD=${SECRET}`] });
  const app = start([join(lite, "app")], here);
  await app.dbs.save({ id: null, fields: pgForm(own!) });
  const { found, notes } = await app.dbs.finder.here("w");
  assert.deepEqual(notes, []);
  assert.deepEqual(new Set(found.map((f) => `${f.kind} ${f.port ?? "file"} ${f.place} ${f.added ?? "-"} ${f.password ?? "-"} ${f.from[0]!.text}`)), new Set([`postgres ${own} here Test - Running here`, `postgres ${inDocker} here - container Docker, shop-db`, `postgres ${tunnel} tunnel - - Running here (kubectl)`, "sqlite file here - - app/shop.db"]));

  const row = found.find((f) => f.password === "container")!;
  const signed = await app.dbs.finder.signIn("w", row.id);
  assert.equal(line(signed.found.find((f) => f.id === signed.id)!), `postgres postgres@127.0.0.1:${inDocker}/postgres found here`);
  await assert.rejects(app.dbs.finder.signIn("w", "nothing"), /choose the database once more/);

  assert.match((await start([], around([], "off")).dbs.finder.here("w")).notes.join(), /^Docker isn’t running, so its databases are not shown\.$/);
  assert.match((await start([], around([], "slow")).dbs.finder.here("w")).notes.join(), /did not answer in time/);
});

test("what the programs of this computer write is read", () => {
  assert.deepEqual(ofLsof("p1\ncpostgres\nf5\nn127.0.0.1:5432\nn[::1]:5432\np2\nccom.docker.backend\nn*:5433\n"), [{ host: "127.0.0.1", port: 5432, program: "postgres" }, { host: "::1", port: 5432, program: "postgres" }, { host: "*", port: 5433, program: "com.docker.backend" }]);
  assert.deepEqual(onePerPort(ofLsof("p1\ncpg\nn[::1]:5432\nn*:5432\nn[::1]:5434\n")), [{ host: "127.0.0.1", port: 5432, program: "pg" }, { host: "::1", port: 5434, program: "pg" }]);
  assert.deepEqual(ofDocker("id\tshop-db\tpostgres:16\tdb\t/w/shop\t0.0.0.0:5433->5432/tcp, [::]:5433->5432/tcp, 9000/tcp\n\nid2\tx\ty\t\t\t0.0.0.0:7000-7001->8000-8001/tcp\n"), [
    { id: "id", name: "shop-db", image: "postgres:16", service: "db", folder: "/w/shop", ports: [{ outside: 5433, inside: 5432 }] },
    { id: "id2", name: "x", image: "y", service: null, folder: null, ports: [{ outside: 7000, inside: 8000 }, { outside: 7001, inside: 8001 }] },
  ]);
});

test("a password stays where it is: in no answer, error, or file of the app", async () => {
  const root = folder({ "shop/.env": `DATABASE_URL=postgres://me:${SECRET}@127.0.0.1:1/shop`, "old/.env": `DATABASE_URL=postgres://me:Another-Word@127.0.0.1:1/shop`, "broken/.env": `A=postgres://me:${SECRET}\nB=postgres://${SECRET}:${SECRET}\nC=${SECRET}` });
  const app = start([root]);
  const seen: unknown[] = [];
  const logged: unknown[] = [];
  const real = [console.log, console.error] as const;
  console.log = console.error = (...all: unknown[]) => void logged.push(...all);
  try {
    const answer = await look(app);
    seen.push(answer);
    const row = answer.found.find((f) => f.database === "shop")!;
    assert.match(row.notes.join(), /different passwords\. The one from .*\.env, DATABASE_URL is used/);
    const first = row.from[0]!.path!;
    seen.push(await app.dbs.try({ id: null, fields: given(row) }));
    const saved = await app.dbs.save({ id: null, fields: given(row) });
    seen.push(saved, app.dbs.connections.list(), await app.dbs.connections.connect(saved.id), await look(app));
    assert.equal(await app.secrets.get(`database:${saved.id}`), readFileSync(first, "utf8").includes(SECRET) ? SECRET : "Another-Word");
    assert.equal(saved.hasPassword, true);

    // The file is another one meanwhile.
    writeFileSync(first, "DATABASE_URL=postgres://me:Third-Word@127.0.0.1:1/shop");
    for (const call of [() => app.dbs.save({ id: null, fields: given(row) }), () => app.dbs.try({ id: null, fields: given(row) })]) await assert.rejects(call, (err: Error) => (seen.push(err.message), /was changed or is gone since the app looked, so its password was not used/.test(err.message)));
    renameSync(first, `${first}.gone`);
    await assert.rejects(app.dbs.save({ id: null, fields: given(row) }), /was changed or is gone/);

    app.dbs.finder.end("w");
    await assert.rejects(app.dbs.save({ id: null, fields: given(row) }), /no longer has what it found/);
    assert.equal(app.dbs.connections.list().length, 1);
  } finally {
    [console.log, console.error] = real;
  }
  const file = join(home.dir, "whole.db");
  app.db.exec(`VACUUM INTO '${file}'`);
  for (const word of [SECRET, "Another-Word", "Third-Word"]) {
    assert.doesNotMatch(JSON.stringify(seen), new RegExp(word));
    assert.doesNotMatch(logged.map(String).join(), new RegExp(word));
    assert.equal(readFileSync(file).includes(word), false);
  }
});

test("only the page can look, see and use what was found", async () => {
  const app = start([folder({ ".env": `A=postgres://me:${SECRET}@localhost/shop` })]);
  const registry = new MethodRegistry();
  registerDatabaseMethods(registry, app.dbs);
  const [row] = (await look(app)).found;
  const calls: [string, unknown][] = [["db.findHere", { findId: "w" }], ["db.findInFiles", { findId: "w", folder: null }], ["db.stopFind", { findId: "w" }], ["db.findSignIn", { findId: "w", id: row!.id }], ["db.endFind", { findId: "w" }], ["db.save", { id: null, fields: given(row!) }], ["db.try", { id: null, fields: given(row!) }]];
  for (const [method, params] of calls) assert.deepEqual(await registry.call(method, params), { ok: false, error: { code: "bad_request", message: PAGE_ONLY_MESSAGE } }, method);
  assert.equal((await registry.call("db.findInFiles", { findId: "w", folder: null }, true)).ok, true);
});

test("a real Postgres: found, tried and saved with the password from the file", { skip: NO_POSTGRES }, async () => {
  const server = await throwawayPostgres();
  try {
    const root = folder({ "shop/.env": `DATABASE_URL="postgresql+asyncpg://boss:${encodeURIComponent(PASSWORD)}@localhost:${server.port}/postgres"`, "parts/.env": `DB_HOST=localhost\nDB_PORT=${server.port}\nDB_USER=boss\nDB_NAME=postgres\nDB_PASSWORD="${PASSWORD.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"` });
    const app = start([root], around([{ host: "127.0.0.1", port: server.port, program: null }]));
    const { found } = await look(app);
    assert.deepEqual(found.map((f) => [f.running, f.user, f.from.length, f.notes.length]), [[true, "boss", 2, 0], [true, null, 1, 0]]);
    // Looking signs in nowhere.
    assert.doesNotMatch(server.log(), /FATAL|statement:|authenticat/);
    const tried = await app.dbs.try({ id: null, fields: given(found[0]!) });
    assert.equal(tried.ok, true, tried.message);
    const { id } = await app.dbs.save({ id: null, fields: given(found[0]!) });
    assert.deepEqual(await app.rows(id, "SELECT 1"), [["1"]]);
    assert.deepEqual((await look(app)).found.map((f) => f.added), ["Found", "Found"]);
  } finally {
    await server.stop();
  }
});
test("a real MySQL says who it is", { skip: NO_MYSQL }, async () => {
  const server = await throwawayMysql();
  try {
    assert.equal(await helloOf("127.0.0.1", server.port, new AbortController().signal), "mysql");
  } finally {
    await server.stop();
  }
});

test("a SQLite file and the address of it are one row; Postgres without a port is found by its folder", async () => {
  const root = folder({ "app/.git/HEAD": "", "app/.env": "A=sqlite:///./data/shop.db\nB=file:./dev.db\nC=sqlite:///gone.db", "app/prisma/x": "", "app/data/x": "" });
  for (const path of ["app/data/shop.db", "app/prisma/dev.db"]) new DatabaseSync(join(root, path)).exec("CREATE TABLE a (b)");
  const socket = createServer((s) => s.once("data", () => s.write("N")));
  servers.push(socket);
  await new Promise<void>((r) => socket.listen(join(root, ".s.PGSQL.5999"), r));
  const app = start([join(root, "app")], { ...around(), hello: helloOf, sockets: () => [{ folder: root, port: 5999 }] });
  const { found } = await look(app);
  assert.deepEqual(found.map((f) => [f.kind, f.host === root, f.from.map((x) => x.text)]), [["sqlite", false, ["app/.env, A", "app/data/shop.db"]], ["sqlite", false, ["app/.env, B", "app/prisma/dev.db"]], ["postgres", true, ["Running here, without a network port"]]]);
  await app.dbs.save({ id: null, fields: given(found[0]!, { host: null, port: null, password: null }) });
  assert.equal((await look(app)).found[0]!.added, "Found");
});
