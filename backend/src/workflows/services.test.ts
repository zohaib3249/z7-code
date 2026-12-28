// What a job wants beside it, with a made-up Docker (servers/test/docker) and the real lock.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { Changes } from "../lib/changes.ts";
import { lockAround } from "../lib/lock.ts";
import { Docker } from "../servers/docker.ts";
import { newStore, seedProject } from "../test/fixtures.ts";
import { tempHome } from "../test/tempHome.ts";
import { safeOptions, servicesOf, words } from "./services.ts";
import { Workflows } from "./workflows.ts";

const onMac = { skip: process.platform !== "darwin" };
const cleanups: (() => unknown)[] = [];
after(async () => {
  for (const c of cleanups.reverse()) await c();
});

function setup(flow: string, state: Record<string, unknown> = {}) {
  const { dir, cleanup } = tempHome();
  const root = join(dir, "shop");
  mkdirSync(join(root, ".github/workflows"), { recursive: true });
  writeFileSync(join(root, ".github/workflows/ci.yml"), flow);
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Kim", "-c", "user.email=kim@example.invalid", ...args], { cwd: root });
  git("init", "-q", "-b", "main");
  git("remote", "add", "origin", "https://github.com/acme/shop.git");
  git("add", "-A");
  git("commit", "-qm", "First");
  const file = join(dir, "docker.json");
  const put = (all: Record<string, unknown>) => writeFileSync(file, JSON.stringify({ containers: [], images: [], volumes: [], networks: [], ...all }));
  put(state);
  const read = () => JSON.parse(readFileSync(file, "utf8")) as { containers: { Names: string }[]; ran?: string[][] };
  process.env.FAKE_DOCKER = file;
  const docker = new Docker({ bin: join(import.meta.dirname, "../servers/test/docker") } as ConstructorParameters<typeof Docker>[0]);
  const { db, store } = newStore();
  const project = seedProject(store);
  db.prepare("UPDATE projects SET root_path = ? WHERE id = ?").run(root, project.id);
  const dataDir = join(dir, "data");
  mkdirSync(dataDir);
  lockAround(dataDir, 1);
  const flows = new Workflows({ db, store, changes: new Changes(), dataDir, docker });
  cleanups.push(cleanup, () => flows.stop());
  const go = async () => {
    const [id] = await flows.begin({ projectId: project.id, files: ["ci.yml"], branch: "main", event: null, inputs: {} }, "you");
    await flows.wait([id!], 60_000);
    const run = flows.run(id!);
    return { run, text: run.jobs.flatMap((j) => flows.log(id!, j.key, 0).lines.map((l) => l.text)).join("\n") };
  };
  return { flows, project, go, read, put, db };
}
/** A program of the user at a port; each time someone got to it is counted. */
async function mine(): Promise<{ port: number; got: () => number }> {
  let n = 0;
  const server = createServer((s) => (n++, s.on("error", () => {}), s.end("the user's own\n")));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cleanups.push(() => server.close());
  return { port: (server.address() as { port: number }).port, got: () => n };
}

test("a job gets its database from Docker, at a port of its own, and it is gone afterwards", onMac, async () => {
  const user = await mine();
  const s = setup(`on: push
jobs:
  test:
    runs-on: ubuntu-latest
    env:
      DATABASE_URL: "postgres://shop:word@localhost:${user.port}/shop"
      DB_PORT: ${user.port}
    services:
      db:
        image: postgres:16
        env: { POSTGRES_PASSWORD: word }
        ports: ["${user.port}:5432"]
        options: >-
          --health-cmd "pg_isready -U shop"
          --health-interval 2s
          --privileged
        volumes: ["/:/all"]
    steps:
      - run: |
          echo "$DATABASE_URL"
          echo "port $DB_PORT and \${{ job.services.db.ports[5432] }} and \${{ job.services.db.ports['5432'] }}"
          nc -w 2 localhost $DB_PORT < /dev/null
      - run: |
          p=$(echo ${user.port})
          if nc -w 2 127.0.0.1 "$p" < /dev/null; then echo REACHED; else echo refused; fi
`);
  assert.deepEqual((await s.flows.get(s.project.id)).workflows[0]!.jobs.map((j) => [j.wants, j.notHere, j.docker]), [[["postgres:16"], null, null]]);
  const before = user.got();
  const { run, text } = await s.go();
  assert.deepEqual(run.jobs[0]!.steps.map((x) => [x.name.split("\n")[0]!.slice(0, 8), x.state]), [["Start db", "passed"], ['echo "$D', "passed"], ["p=$(echo", "passed"]], text);
  const port = /port (\d+) and (\d+) and (\d+)/.exec(text)!;
  assert.deepEqual([port[2], port[3]], [port[1], port[1]]);
  assert.notEqual(Number(port[1]), user.port);
  assert.match(text, new RegExp(`postgres://shop:word@localhost:${port[1]}/shop`));
  assert.match(text, /hello from postgres:16/);
  assert.match(text, /^refused$/m);
  assert.doesNotMatch(text, /^REACHED|the user's own/m);
  // Looked at once or twice to see that it is taken, never by the workflow.
  assert.ok(user.got() - before <= 1, String(user.got() - before));
  const [made] = s.read().ran!;
  assert.ok(made!.includes("--health-cmd=pg_isready -U shop") && made!.includes(`127.0.0.1:${port[1]}:5432`) && made!.includes("POSTGRES_PASSWORD=word"));
  assert.ok(!made!.includes("--privileged") && !made!.some((a) => a.includes("/all") || a === "-v"));
  assert.match(text, /Left out for db.*--privileged/);
  assert.deepEqual(s.read().containers, []);
});

test("without Docker it says so before anything runs, and runs once it is there", onMac, async () => {
  const s = setup(`on: push
jobs:
  test: { runs-on: ubuntu-latest, services: { cache: { image: "redis:7" } }, steps: [{ run: echo ran }] }
  other: { runs-on: ubuntu-latest, steps: [{ run: echo other }] }
`, { off: true });
  const [w] = (await s.flows.get(s.project.id)).workflows;
  assert.deepEqual(w!.jobs.map((j) => j.docker), ["off", null]);
  assert.match(w!.jobs[0]!.notHere!, /redis:7.*Docker, which is not running/);
  const { run } = await s.go();
  assert.deepEqual([run.state, ...run.jobs.map((j) => j.state)], ["partly", "not_here", "passed"]);
  s.put({});
  await new Promise((r) => setTimeout(r, 3_100));
  assert.equal((await s.go()).run.state, "passed");
});

test("one that does not start is said, and nothing of it is left", onMac, async () => {
  for (const [image, said] of [["broken:1", /ended right after its start/], ["missing:1", /could not get missing:1/]] as const) {
    const s = setup(`on: push\njobs: { test: { runs-on: ubuntu-latest, services: { db: { image: "${image}" } }, steps: [{ run: echo ran }] } }\n`);
    const { run } = await s.go();
    assert.deepEqual([run.state, ...run.jobs[0]!.steps.map((x) => x.state)], ["failed", "failed", "skipped"]);
    assert.match(run.jobs[0]!.steps[0]!.note!, said);
    assert.deepEqual(s.read().containers, []);
  }
});

test("Stop takes it away, and so does the next start of the app", onMac, async () => {
  const s = setup(`on: push\njobs: { test: { runs-on: ubuntu-latest, services: { db: { image: "mysql:8", ports: ["3399:3306"] } }, steps: [{ run: sleep 60 }] } }\n`, {
    containers: [["old", "gone"], ["other", "alive"]].map(([Names, run], i) => ({ ID: String(i + 1).repeat(64), Names, Image: "x", up: true, ago: "", Ports: "", labels: { "z7-code.workflow": run }, boot: "no" })),
  });
  s.db.prepare("INSERT INTO workflow_runs (id, number, project_id, file, name, event, inputs_json, branch, by_whom, state, created_at, jobs_json) VALUES ('gone', 1, ?, 'ci.yml', 'CI', 'push', '{}', 'main', 'you', 'running', '2026-01-01', '[]')").run(s.project.id);
  s.flows.start();
  const until = async (is: () => boolean) => {
    for (let i = 0; i < 200 && !is(); i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(is());
  };
  await until(() => s.read().containers.length === 1);
  assert.equal(s.read().containers[0]!.Names, "other");
  const [id] = await s.flows.begin({ projectId: s.project.id, files: ["ci.yml"], branch: "main", event: null, inputs: {} }, "you");
  await until(() => s.flows.run(id!).jobs[0]?.steps[1]?.state === "running");
  assert.equal(s.read().containers.length, 2);
  s.flows.stopRun(id!);
  await s.flows.wait([id!], 20_000);
  assert.deepEqual([s.flows.run(id!).state, s.read().containers.length], ["stopped", 1]);
});

test("what is written for the shell is read as words, and only harmless options are kept", () => {
  assert.deepEqual(words(`--health-cmd "pg_isready -U \\"x\\"" --a='b c' d\\ e`), ["--health-cmd", 'pg_isready -U "x"', "--a=b c", "d e"]);
  assert.deepEqual(safeOptions(`--health-cmd="redis-cli ping" -e A=b=c --network host -v /:/x --cap-add=ALL --init --tmpfs /data:rw --pid host`), { given: ["--health-cmd=redis-cli ping", "--env=A=b=c", "--init", "--tmpfs=/data:rw"], left: ["--network", "-v", "--cap-add", "--pid"] });
  assert.deepEqual(servicesOf({ services: { a: { image: "\${{ matrix.db }}" }, b: { image: "" } } }, { contexts: { matrix: { db: "mysql:8" } } }).map((x) => x.image), ["mysql:8"]);
  assert.throws(() => servicesOf({ services: { a: { image: "--privileged" } } }, { contexts: {} }), /no name of an image/);
});
