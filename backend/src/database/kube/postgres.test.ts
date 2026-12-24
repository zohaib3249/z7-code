// A real Postgres of this test's own, reached by the real driver through a relay and through a forwarded port.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import pg from "pg";
import { isAlive, until } from "../../test/fakeClaude.ts";
import { tempHome } from "../../test/tempHome.ts";
import type { Tunnel, Wanted } from "./kube.ts";
import { DEV, fakeCluster, pod, workload } from "./test/world.ts";

const BIN = process.env.PG_BIN ?? "/Library/PostgreSQL/16/bin";
const skip = !existsSync(join(BIN, "initdb")) && "there is no Postgres on this computer to test with";

async function postgres() {
  const { dir, cleanup } = tempHome();
  const data = join(dir, "data");
  const env = { ...process.env, LC_ALL: "C" };
  execFileSync(join(BIN, "initdb"), ["-D", data, "-U", "shop", "--auth=trust", "-E", "UTF8"], { env, stdio: "ignore" });
  execFileSync("/usr/bin/openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost", "-keyout", join(data, "server.key"), "-out", join(data, "server.crt")], { stdio: "ignore" });
  execFileSync("/bin/chmod", ["600", join(data, "server.key")]);
  const free = createServer().listen(0, "127.0.0.1");
  await new Promise((r) => free.once("listening", r));
  const { port } = free.address() as AddressInfo;
  await new Promise((r) => free.close(r));
  appendFileSync(join(data, "postgresql.conf"), `\nport=${port}\nlisten_addresses='127.0.0.1'\nunix_socket_directories=''\nssl=on\nshared_buffers=16MB\n`);
  const server = spawn(join(BIN, "postgres"), ["-D", data], { env, stdio: ["ignore", "ignore", "pipe"] });
  let said = "";
  server.stderr.on("data", (d) => (said += String(d)));
  await until(() => said.includes("ready to accept"), "Postgres to start", 20_000);
  return {
    port,
    ca: join(data, "server.crt"),
    async stop() {
      server.kill("SIGINT");
      await until(() => server.exitCode !== null || server.signalCode !== null, "Postgres to stop", 10_000);
      cleanup();
    },
  };
}

const db = skip ? null : await postgres();
after(() => db?.stop());

const client = async (t: Tunnel, ssl?: object) => {
  const c = new pg.Client({ host: t.host, port: t.port, user: "shop", database: "postgres", stream: () => t.socket(), ...(ssl === undefined ? {} : { ssl: { ...ssl, servername: t.serverName } }) } as pg.ClientConfig);
  c.on("error", () => {});
  await c.connect();
  return c;
};
const CONTAINER = [{ name: "web", ports: [{ containerPort: 5432 }] }];

for (const { how, programs } of [
  { how: "forward", programs: [] },
  { how: "through", programs: ["sh", "python3"] },
  { how: "through", programs: ["sh", "node"] },
] as const) {
  test(`Postgres, ${how} ${programs.at(1) ?? ""}: big answers on several connections, encrypted with the name checked, all closed`, { skip }, async () => {
    const c = fakeCluster({ deployments: [workload("api", { app: "api" }, CONTAINER)], pods: [pod("api-1", { app: "api" }, CONTAINER)], forward: { "api-1": { 5432: db!.port } } });
    c.programs([...programs]);
    try {
      const want: Wanted = { kind: "postgres", host: { from: "typed", value: "localhost" }, port: { from: "typed", value: how === "through" ? String(db!.port) : "5432" }, user: null, password: null, database: null, way: { by: "kube", ...DEV, target: { kind: "deployment", name: "api" }, container: null, how } };
      const t = await c.kube.open(want);
      const checked = { ca: readFileSync(db!.ca), rejectUnauthorized: true };
      const clients = await Promise.all([client(t), client(t, checked), client(t, checked)]);
      const sums = await Promise.all(clients.map((x) => x.query("select g, repeat(md5(g::text), 20) as t from generate_series(1, 20000) g").then(({ rows }) => [rows.length, rows.at(-1).t.length])));
      assert.deepEqual(sums, [[20_000, 640], [20_000, 640], [20_000, 640]]);
      assert.deepEqual((await clients[1]!.query("select ssl from pg_stat_ssl where pid = pg_backend_pid()")).rows, [{ ssl: true }]);
      // The certificate is for another name than the one of the database.
      await assert.rejects(client({ ...t, serverName: "db.example.com" }, checked), /db\.example\.com/);

      await clients[0]!.end();
      const pids = c.podPids();
      // Not said goodbye to: a tunnel that closes under a connection.
      await t.close();
      const direct = new pg.Client({ host: "127.0.0.1", port: db!.port, user: "shop", database: "postgres" });
      await direct.connect();
      const others = async () => Number((await direct.query("select count(*) from pg_stat_activity where backend_type = 'client backend' and pid <> pg_backend_pid()")).rows[0].count);
      for (let i = 0; i < 50 && (await others()) > 0; i += 1) await new Promise((r) => setTimeout(r, 100));
      assert.equal(await others(), 0);
      await direct.end();
      assert.equal(pids.some(isAlive), false);
    } finally {
      await c.end();
    }
  });
}
