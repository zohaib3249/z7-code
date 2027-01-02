// Real runs of made-up workflows, behind the real lock. Nothing is fetched.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Changes } from "../lib/changes.ts";
import { lockAround } from "../lib/lock.ts";
import { newStore, seedProject } from "../test/fixtures.ts";
import { tempHome } from "../test/tempHome.ts";
import type { FlowRun } from "../../../shared/workflows.ts";
import type { Containers } from "./services.ts";
import { installed } from "./versions.ts";
import { fits } from "./versions.ts";
import { workflowsTool } from "./tool.ts";
import { Workflows } from "./workflows.ts";

const onMac = { skip: process.platform !== "darwin" };
const cleanups: (() => unknown)[] = [];
after(async () => {
  for (const c of cleanups.reverse()) await c();
});

function setup(files: Record<string, string>, atOnce = 4, docker?: Containers, codeLinks: { repo: string; with: string; folder: string }[] = []) {
  const { dir, cleanup } = tempHome();
  const root = join(dir, "shop");
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  for (const [path, text] of Object.entries(files)) put(path.endsWith(".yml") && !path.includes("/") ? `.github/workflows/${path}` : path, text);
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Kim", "-c", "user.email=kim@example.invalid", ...args], { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("remote", "add", "origin", "https://github.com/acme/shop.git");
  git("add", "-A");
  git("commit", "-qm", "First shop");
  const { db, store } = newStore();
  const project = seedProject(store);
  db.prepare("UPDATE projects SET root_path = ? WHERE id = ?").run(root, project.id);
  const dataDir = join(dir, "data");
  mkdirSync(dataDir);
  lockAround(dataDir, 1);
  const flows = new Workflows({ db, store, changes: new Changes(), dataDir, atOnce, ...(docker && { docker }), codeLinks: () => codeLinks });
  cleanups.push(cleanup, () => flows.stop());
  const go = async (file: string, more: { event?: string; inputs?: Record<string, string>; branch?: string; envs?: string[] | null } = {}): Promise<FlowRun> => {
    const ids = await flows.begin({ projectId: project.id, files: [file], branch: more.branch ?? "main", event: more.event ?? null, inputs: more.inputs ?? {}, envs: more.envs ?? null }, "you");
    await flows.wait(ids, 60_000);
    return flows.run(ids[0]!);
  };
  const text = (run: FlowRun, job: string) => flows.log(run.id, job, 0).lines.map((l) => l.text).join("\n");
  return { root, dir, put, git, flows, project, go, text, db };
}
const states = (run: FlowRun) => Object.fromEntries(run.jobs.map((j) => [j.name, j.state]));

test("jobs wait for each other, hand over outputs, and a matrix runs each combination", onMac, async () => {
  const s = setup({ "ci.yml": `name: CI
on: { push: { branches: [main] }, pull_request: }
env: { SHOP: acme }
jobs:
  build:
    runs-on: ubuntu-latest
    outputs: { tag: "\${{ steps.t.outputs.tag }}" }
    steps:
      - uses: actions/checkout@v4
      - id: t
        run: |
          echo "tag=v-$GITHUB_REF_NAME" >> "$GITHUB_OUTPUT"
          echo "LATER=yes" >> $GITHUB_ENV
          echo "# Built" >> $GITHUB_STEP_SUMMARY
      - run: test "$LATER" = yes && test "$SHOP" = acme && cat hello.txt
      - if: failure()
        run: exit 1
  test:
    needs: build
    runs-on: \${{ matrix.os }}
    strategy: { matrix: { os: [ubuntu-latest, macos-latest], n: [1, 2] } }
    steps:
      - name: Number \${{ matrix.n }}
        run: echo "got \${{ needs.build.outputs.tag }} on $RUNNER_OS \${{ matrix.n == 2 && 'two' || 'one' }}"
  win: { runs-on: windows-latest, steps: [{ run: dir }] }
  last: { needs: [test, win], if: "always()", runs-on: ubuntu-latest, steps: [{ run: "echo \${{ needs.test.result }} \${{ needs.win.result }}" }] }
`, "hello.txt": "hello from the shop\n" });
  const run = await s.go("ci.yml");
  assert.deepEqual(states(run), { build: "passed", "test (ubuntu-latest, 1)": "passed", "test (ubuntu-latest, 2)": "passed", "test (macos-latest, 1)": "passed", "test (macos-latest, 2)": "passed", win: "not_here", last: "passed" });
  assert.deepEqual([run.state, run.event, run.title, run.summary.trim(), run.number], ["partly", "push", "First shop", "# Built", 1]);
  assert.match(s.text(run, "build"), /hello from the shop/);
  assert.match(s.text(run, "test 2"), /got v-main on macOS two/);
  assert.match(s.text(run, "last"), /success skipped/);
  assert.deepEqual(run.jobs[0]!.steps.map((x) => x.state), ["passed", "passed", "passed", "skipped"]);
  assert.equal(run.jobs[2]!.steps[0]!.name, "Number 2");
});

test("a step that fails ends its job and those that need it; one that may fail doesn't", onMac, async () => {
  const s = setup({ "ci.yml": `on: push
jobs:
  a:
    runs-on: ubuntu-latest
    steps:
      - { run: exit 3, continue-on-error: true, id: soft }
      - run: echo "\${{ steps.soft.outcome }}/\${{ steps.soft.conclusion }}"
      - run: false | true
      - { run: "false | true", shell: bash }
      - run: echo never
      - { if: always(), run: "echo tidy" }
  b: { needs: a, runs-on: ubuntu-latest, steps: [{ run: echo b }] }
` });
  const run = await s.go("ci.yml");
  assert.equal(run.state, "failed");
  assert.deepEqual(run.jobs[0]!.steps.map((x) => x.state), ["failed", "passed", "passed", "failed", "skipped", "passed"]);
  assert.match(run.jobs[0]!.steps[3]!.note!, /error 1/);
  assert.match(s.text(run, "a"), /failure\/success/);
  assert.equal(run.jobs[1]!.state, "skipped");
  assert.match(run.jobs[1]!.note!, /“a” did not go through/);
});

test("files are kept and handed on; actions that send out are left out", onMac, async () => {
  const s = setup({ "ci.yml": `on: push
jobs:
  make:
    runs-on: ubuntu-latest
    steps:
      - run: mkdir -p out/deep && echo one > out/a.txt && echo two > out/deep/b.txt && echo no > out/skip.log
      - uses: actions/upload-artifact@v4
        with:
          name: site
          path: |
            out
            !out/*.log
      - { uses: aws-actions/configure-aws-credentials@v4, with: { role-to-assume: x } }
      - { uses: actions/upload-artifact@v4, with: { name: secret, path: ${homedir()}/.zshrc } }
  use:
    needs: make
    runs-on: ubuntu-latest
    steps:
      - { uses: actions/download-artifact@v4, with: { name: site, path: got } }
      - run: cat got/a.txt got/deep/b.txt; test ! -e got/skip.log
` });
  const run = await s.go("ci.yml");
  assert.deepEqual(states(run), { make: "partly", use: "passed" });
  assert.match(run.jobs[0]!.steps[2]!.note!, /signs in or sends/);
  assert.match(run.jobs[0]!.steps[3]!.note!, /Nothing was found/);
  assert.deepEqual(run.files, [{ name: "site", bytes: 8, shows: ["a.txt", "deep/b.txt"] }]);
  assert.equal(readFileSync(join(run.folder, "site/deep/b.txt"), "utf8"), "two\n");
});

test("own actions and workflows of the same repo", onMac, async () => {
  const s = setup({
    ".github/actions/hi/action.yml": `inputs: { who: { default: you } }
outputs: { said: { value: "\${{ steps.s.outputs.said }}" } }
runs:
  using: composite
  steps:
    - { id: s, shell: bash, run: "echo said=hi-\${{ inputs.who }} >> $GITHUB_OUTPUT" }
`,
    ".github/actions/js/action.yml": "inputs: { a-b: { required: true } }\nruns: { using: node20, main: main.js, post: post.js }\n",
    ".github/actions/js/main.js": `const fs = require("fs"); fs.appendFileSync(process.env.GITHUB_OUTPUT, "up=" + process.env["INPUT_A-B"].toUpperCase() + "\\n"); console.log("::add-mask::hunter22"); console.log("::warning file=x.js,line=3::careful hunter22"); fs.appendFileSync(process.env.GITHUB_STATE, "k=v\\n");`,
    ".github/actions/js/post.js": `console.log("post " + process.env.STATE_k);`,
    "part.yml": `on: { workflow_call: { inputs: { n: { type: number, default: 4 } }, outputs: { r: { value: "\${{ jobs.in.outputs.r }}" } } } }
jobs: { in: { runs-on: ubuntu-latest, outputs: { r: "\${{ steps.x.outputs.r }}" }, steps: [{ id: x, run: "echo r=n\${{ inputs.n }} >> $GITHUB_OUTPUT" }] } }
`,
    "ci.yml": `on: { workflow_dispatch: { inputs: { who: { required: true } } } }
jobs:
  a:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - { id: h, uses: ./.github/actions/hi, with: { who: "\${{ inputs.who }}" } }
      - { id: j, uses: ./.github/actions/js, with: { a-b: shout } }
      - run: echo "\${{ steps.h.outputs.said }} \${{ steps.j.outputs.up }}"
  call: { uses: ./.github/workflows/part.yml, with: { n: 7 } }
  z: { needs: call, runs-on: ubuntu-latest, steps: [{ run: "echo \${{ needs.call.outputs.r }}" }] }
`,
  });
  await assert.rejects(async () => s.go("ci.yml"), /needs a value for “who”/);
  await assert.rejects(async () => s.go("part.yml"), /only used by other/);
  const run = await s.go("ci.yml", { inputs: { who: "kim" } });
  assert.deepEqual(states(run), { a: "passed", "call / in": "passed", z: "passed" });
  const text = s.text(run, "a");
  assert.match(text, /hi-kim SHOUT/);
  assert.match(text, /careful \*\*\* \(x\.js:3\)/);
  assert.match(text, /post v/);
  assert.match(s.text(run, "z"), /n7/);
});

test("it runs with what is not committed, and nothing it does reaches the user's folder or home", onMac, async () => {
  const s = setup({ "ci.yml": `on: push
jobs:
  a:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: cat a.txt new.txt; test ! -e gone.txt; test ! -e .env; echo changed > a.txt; echo "$HOME"
      - { run: "echo x > '${homedir()}/z7-should-not-be'", continue-on-error: true }
      - { run: "git push origin main", continue-on-error: true }
      - { run: "docker ps", continue-on-error: true }
      - run: sudo -E echo as root; sudo apt-get install -y jq
      - run: "test -z \\"$AWS_PROFILE$GITHUB_TOKEN\${{ secrets.KEY }}\\""
`, "a.txt": "old\n", "gone.txt": "x\n" });
  s.put("a.txt", "edited\n");
  s.put("new.txt", "new one\n");
  s.put(".env", "KEY=1\n");
  s.git("rm", "-q", "gone.txt");
  const run = await s.go("ci.yml");
  const text = s.text(run, "a");
  assert.equal(run.state, "passed", text);
  assert.equal(run.unsaved, 3);
  assert.match(text, /edited\nnew one/);
  assert.doesNotMatch(text, new RegExp(`^${homedir()}$`, "m"));
  assert.match(text, /as root/);
  assert.match(text, /Left out, as this is not Linux: apt-get install -y jq/);
  assert.match(run.jobs[0]!.steps[3]!.note!, /reach GitHub/);
  assert.equal(readFileSync(join(s.root, "a.txt"), "utf8"), "edited\n");
  assert.ok(!existsSync(join(homedir(), "z7-should-not-be")));
});

test("Stop ends what runs, and a server left in the background ends with its job", onMac, async () => {
  const s = setup({ "ci.yml": `on: push
jobs:
  a: { runs-on: ubuntu-latest, steps: [{ run: "sleep 61 &\\necho $! > $RUNNER_TEMP/pid; echo pid=$!" }, { run: "kill -0 $(cat $RUNNER_TEMP/pid) && kill $(cat $RUNNER_TEMP/pid) && echo it was $((1+1))" }, { run: "sleep 63 & echo other=$!" }] }
`, "slow.yml": "on: push\njobs:\n  a: { runs-on: x, steps: [{ run: 'echo begun; sleep 62' }, { run: echo no }] }\n  b: { runs-on: x, steps: [{ run: sleep 62 }] }\n" }, 1);
  const run = await s.go("ci.yml");
  const text = s.text(run, "a");
  assert.match(text, /it was 2/);
  assert.throws(() => process.kill(Number(/other=(\d+)/.exec(text)![1]), 0));

  const [id] = await s.flows.begin({ projectId: s.project.id, files: ["slow.yml"], branch: "main", event: null, inputs: {} }, "you") as [string];
  for (let i = 0; i < 100 && !s.flows.run(id).jobs.some((j) => j.state === "running" && j.steps[0]?.state === "running"); i++) await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(s.flows.run(id).jobs.map((j) => j.state), ["running", "waiting"]);
  s.flows.stopRun(id);
  await s.flows.wait([id], 5_000);
  const stopped = s.flows.run(id);
  assert.deepEqual([stopped.state, ...stopped.jobs.map((j) => j.state), ...stopped.jobs[0]!.steps.map((x) => x.state)], ["stopped", "stopped", "stopped", "stopped", "stopped"]);
  assert.throws(() => s.flows.stopRun(id), /over already/);
  // Room again for the next one.
  const next = await s.go("ci.yml");
  assert.equal(next.state, "passed", JSON.stringify(next.jobs) + s.text(next, "a"));
});

test("mistakes in a file are said, and nothing of it runs", onMac, async () => {
  const s = setup({ "loop.yml": "on: push\njobs:\n  a: { needs: b, runs-on: x, steps: [] }\n  b: { needs: a, runs-on: x, steps: [] }\n  c: { runs-on: x, steps: [{ run: touch /tmp/no }] }\n", "expr.yml": "on: push\njobs:\n  a: { runs-on: x, steps: [{ run: \"echo ${{ nope( }}\" }] }\n" });
  const loop = await s.go("loop.yml");
  assert.equal(loop.state, "failed");
  assert.match(loop.note!, /wait for each other/);
  assert.ok(loop.jobs.every((j) => j.state === "stopped"));
  const expr = await s.go("expr.yml");
  assert.match(expr.jobs[0]!.steps[0]!.note!, /nope/);
});

test("by itself after a commit, on what was committed; a failed one is counted until it is seen", onMac, async () => {
  const s = setup({ "ci.yml": "on: push\njobs:\n  a: { runs-on: x, steps: [{ uses: actions/checkout@v4 }, { run: grep good a.txt }] }\n", "a.txt": "good\n" });
  s.flows.setAuto(s.project.id, "ci.yml", true);
  const look = () => (s.flows as unknown as { look(): Promise<void> }).look();
  await new Promise((r) => setTimeout(r, 300));
  await look();
  assert.equal(s.flows.runs(s.project.id).runs.length, 0);
  s.put("a.txt", "bad\n");
  s.git("commit", "-qam", "Break it");
  s.put("a.txt", "good\n");
  await look();
  await look();
  const { runs } = s.flows.runs(s.project.id);
  assert.equal(runs.length, 1);
  await s.flows.wait([runs[0]!.id], 20_000);
  assert.deepEqual([s.flows.run(runs[0]!.id).state, s.flows.run(runs[0]!.id).by], ["failed", "auto"]);

  const all = await s.flows.get(s.project.id);
  assert.deepEqual([all.workflows[0]!.auto, all.workflows[0]!.last?.state, all.places], [true, "failed", [{ branch: "main", folder: "own", unsaved: 1 }]]);
});

test("an agent lists them, runs them on its branch and reads what failed", onMac, async () => {
  const s = setup({ "ci.yml": "on: push\njobs:\n  unit: { runs-on: x, steps: [{ run: echo fine }, { run: 'echo expected 2 got 3; exit 1' }, { uses: docker/login-action@v3 }] }\n", "win.yml": "on: push\njobs: { w: { runs-on: windows-latest, steps: [] } }\n" });
  const tool = workflowsTool(s.flows, { projectId: s.project.id, branch: async () => "main" });
  const ask = async (g: object) => String(await tool.run(g as never));
  assert.match(await ask({}), /- ci\.yml \(ci\): unit\n- win\.yml \(win\): w \(not here: It is made for Windows\.\)[^]*Last runs:\nnone/);
  const said = await ask({ run: ["ci.yml"] });
  assert.match(said, /^1\. ci \(ci\.yml\) on main: Failed\n- unit: Failed\. Step “echo expected 2 got 3; exit 1”: It ended with error 1\. Last it said: “expected 2 got 3”\n```\nexpected 2 got 3\n```$/);
  assert.match(await ask({ result: 1, job: "unit" }), /fine\nexpected/);
  await assert.rejects(ask({ stop: 1 }), /over already/);
  await assert.rejects(ask({ run: ["no.yml"] }), /not there any more/);
  assert.equal(s.flows.runs(s.project.id).runs[0]!.by, "agent");
  // What a run can start with, and a run with a chosen set: here nothing.
  assert.match(await ask({ envs: true }), /Python \d/);
  assert.match(await ask({ run: ["ci.yml"], envs: [] }), /^\d+\. ci \(ci\.yml\) on main/);
  assert.equal((s.db.prepare("SELECT envs_json FROM workflow_runs WHERE id = ?").get(s.flows.runs(s.project.id).runs[0]!.id) as { envs_json: string }).envs_json, "[]", "the run starts with what the agent picked");
  await assert.rejects(ask({ repo: "nope" }), /no repo “nope” with workflows beside this one/);
});

test("a branch in a folder of its own has the workflows that are there, also a new one that is in no commit", onMac, async () => {
  const s = setup({ "ci.yml": "on: push\njobs:\n  a: { runs-on: x, steps: [{ run: echo old }] }\n" });
  const copy = join(s.root, "..", "copy");
  s.git("worktree", "add", "-q", "-b", "feature", copy);
  s.put("../copy/.github/workflows/new.yml", "on: push\njobs:\n  b: { runs-on: x, steps: [{ run: echo from the copy }] }\n");
  assert.deepEqual((await s.flows.get(s.project.id)).workflows.map((w) => w.file), ["ci.yml"]);
  const there = await s.flows.get(s.project.id, "feature");
  assert.deepEqual([there.workflows.map((w) => w.file), there.places], [["ci.yml", "new.yml"], [{ branch: "feature", folder: "copy", unsaved: 1 }]]);
  const run = await s.go("new.yml", { branch: "feature" });
  assert.equal(run.state, "passed");
  assert.match(s.text(run, "b"), /from the copy/);
  assert.equal((await s.flows.get(s.project.id, "main")).workflows[0]!.last, null);
  await assert.rejects(s.go("new.yml"), /not there any more/);
});

/** A repo of its own at `at`, with these files in one commit. */
function repoAt(at: string, files: Record<string, string>): (...args: string[]) => string {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(at, path)), { recursive: true });
    writeFileSync(join(at, path), text);
  }
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Kim", "-c", "user.email=kim@example.invalid", "-c", "protocol.file.allow=always", ...args], { cwd: at, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-qm", "First api");
  return git;
}
const CHECK = "on: push\njobs:\n  a: { runs-on: x, steps: [{ uses: actions/checkout@v4 }, { run: cat api.txt }] }\n";

test("a submodule's workflows are listed, run on its own branch, also in a chat's copy, and keep their own runs", onMac, async () => {
  const s = setup({ "README.md": "shop\n" });
  const hub = join(s.dir, "api-hub");
  repoAt(hub, { ".github/workflows/ci.yml": CHECK, "api.txt": "api as committed\n" });
  s.git("-c", "protocol.file.allow=always", "submodule", "add", "-q", hub, "api");
  s.git("commit", "-qm", "Add api");
  const { related } = await s.flows.related(s.project.id);
  assert.deepEqual(related.map((r) => [r.label, r.relation]), [["api", "submodule"]]);
  const key = related[0]!.key;

  // As the user has it: its own branch, with what is not committed.
  writeFileSync(join(s.root, "api/api.txt"), "api not committed\n");
  const mine = await s.flows.get(key);
  assert.deepEqual([mine.workflows.map((w) => w.file), mine.places], [["ci.yml"], [{ branch: "main", folder: "own", unsaved: 1 }]]);
  const [id] = await s.flows.begin({ projectId: key, files: ["ci.yml"], branch: "main", event: null, inputs: {} }, "you") as [string];
  await s.flows.wait([id], 30_000);
  const run = s.flows.run(id);
  assert.equal(run.state, "passed", s.text(run, "a"));
  assert.match(s.text(run, "a"), /api not committed/);
  assert.deepEqual([run.projectId, run.number, run.unsaved], [key, 1, 1]);
  assert.deepEqual(s.flows.runs(key).runs.map((r) => r.id), [id]);
  assert.equal(s.flows.runs(s.project.id).runs.length, 0);
  assert.equal((await s.flows.get(key)).workflows[0]!.last?.id, id);

  // An agent of a chat in the main repo reaches them too.
  const tool = workflowsTool(s.flows, { projectId: s.project.id, branch: async () => "main" });
  const ask = async (g: object) => String(await tool.run(g as never));
  assert.match(await ask({}), /This repo has no workflows\.\n\nRepos beside this one with workflows \(use `repo`\): api \(a submodule\)/);
  assert.match(await ask({ repo: "api" }), /- ci\.yml/);
  assert.match(await ask({ repo: "api", result: 1 }), /^1\. .* \(ci\.yml\) on main: Passed/);

  // A chat's copy: a worktree of the repo, and in it a worktree of the submodule on a branch of its own.
  const copy = join(s.dir, "copy");
  s.git("worktree", "add", "-q", "-b", "chat", copy);
  execFileSync("git", ["worktree", "add", "-q", "-b", "chat-api", join(copy, "api")], { cwd: join(s.root, "api") });
  writeFileSync(join(copy, "api/api.txt"), "api in the chat\n");
  const theirs = await s.flows.get(key, "chat");
  assert.deepEqual(theirs.places, [{ branch: "chat-api", folder: "copy", unsaved: 1 }]);
  const [other] = await s.flows.begin({ projectId: key, files: ["ci.yml"], branch: "chat-api", event: null, inputs: {} }, "you") as [string];
  await s.flows.wait([other], 30_000);
  assert.match(s.text(s.flows.run(other), "a"), /api in the chat/);
  assert.deepEqual(s.flows.runs(key, { branch: "chat-api" }).runs.map((r) => r.id), [other]);

  // Run again, and after each commit.
  const again = await s.flows.again(id, "again-once-1");
  await s.flows.wait([again], 30_000);
  assert.equal(s.flows.run(again).state, "passed");
  s.flows.setAuto(key, "ci.yml", true);
  assert.equal((await s.flows.get(key)).workflows[0]!.auto, true);
  assert.equal((await s.flows.get(s.project.id)).workflows.length, 0);

  // On no branch, as `git submodule update` leaves it: named by its commit.
  execFileSync("git", ["checkout", "-q", "--detach"], { cwd: join(s.root, "api") });
  const loose = await s.flows.get(key);
  assert.match(loose.places[0]!.branch, /^[0-9a-f]{12}$/);
  const [bare] = await s.flows.begin({ projectId: key, files: ["ci.yml"], branch: loose.places[0]!.branch, event: null, inputs: {} }, "you") as [string];
  await s.flows.wait([bare], 30_000);
  assert.equal(s.flows.run(bare).state, "passed", s.text(s.flows.run(bare), "a"));
});

test("the repo linked under Code links has its workflows too", onMac, async () => {
  const links: { repo: string; with: string; folder: string }[] = [];
  const s = setup({ "ci.yml": "on: push\njobs:\n  a: { runs-on: x, steps: [{ run: echo shop }] }\n" }, 4, undefined, links);
  const api = join(s.dir, "api");
  repoAt(api, { ".github/workflows/check.yml": CHECK, "api.txt": "linked api\n" });
  assert.deepEqual((await s.flows.related(s.project.id)).related, []);
  links.push({ repo: s.root, with: api, folder: api });
  const { related } = await s.flows.related(s.project.id);
  assert.deepEqual(related.map((r) => [r.label, r.relation]), [["api", "link"]]);
  const key = related[0]!.key;
  const got = await s.flows.get(key, "main");
  assert.deepEqual([got.workflows.map((w) => w.file), got.places.map((p) => p.branch)], [["check.yml"], ["main"]]);
  const [id] = await s.flows.begin({ projectId: key, files: ["check.yml"], branch: "main", event: null, inputs: {} }, "you") as [string];
  await s.flows.wait([id], 30_000);
  assert.equal(s.flows.run(id).state, "passed", s.text(s.flows.run(id), "a"));
  assert.match(s.text(s.flows.run(id), "a"), /linked api/);
  assert.deepEqual(s.flows.runs(key).runs.map((r) => r.file), ["check.yml"]);
  assert.equal(s.flows.runs(s.project.id).runs.length, 0);

  links.length = 0;
  assert.throws(() => s.flows.setAuto(key, "check.yml", true), /not linked any more/);
  assert.equal(s.flows.runs(key).runs.length, 1);
});

test("a run that was open when the app closed is shown as stopped", onMac, async () => {
  const s = setup({ "ci.yml": "on: push\njobs:\n  a: { runs-on: x, steps: [{ run: echo }] }\n" });
  const run = await s.go("ci.yml");
  s.db.prepare("UPDATE workflow_runs SET state = 'running'").run();
  s.flows.start();
  assert.equal(s.flows.run(run.id).state, "stopped");
  assert.match(s.flows.run(run.id).note!, /was closed/);
});

test("versions", () => {
  for (const [v, w] of [["20.11.1", "20"], ["20.11.1", "20.x"], ["3.13.2", ">=3.10"], ["3.12.1", ">=3.10,<3.13"], ["22.1.0", "18 || 22"], ["20.4.0", "^20.1"], ["18.0.0", "lts/*"], ["3.10.4", "3.10"], ["20.1.0", "v20"]] as const) assert.ok(fits(v, w), `${v} ${w}`);
  for (const [v, w] of [["3.1.0", "3.10"], ["21.0.0", "20"], ["3.13.0", "<3.13"], ["21.0.0", "^20.1"], ["20.0.0", "lts/iron"]] as const) assert.ok(!fits(v, w), `${v} ${w}`);
});

test("it starts with what is installed in the branch's folder, in a clone of its own", onMac, async () => {
  const s = setup({ "ci.yml": `on: push
jobs:
  a:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: cat node_modules/left-pad/index.js; .venv/bin/tool; echo added > node_modules/left-pad/extra.txt
`, ".gitignore": "node_modules/\n.venv/\n" });
  s.put("node_modules/left-pad/index.js", "module.exports = 1\n");
  // A venv names its own folder in its scripts.
  s.put(".venv/bin/tool", `#!/bin/sh\necho "tool of ${join(s.root, ".venv")}" | sed "s|$(pwd)|HERE|"\n`);
  chmodSync(join(s.root, ".venv/bin/tool"), 0o755);
  const run = await s.go("ci.yml");
  const text = s.text(run, "a");
  assert.equal(run.state, "passed", text);
  assert.match(text, /Starts with what is installed in the branch's folder: \.venv, node_modules/);
  assert.match(text, /module\.exports = 1/);
  assert.match(text, /tool of HERE\/\.venv/, "its scripts name the clone, not the user's venv");
  assert.ok(!existsSync(join(s.root, "node_modules/left-pad/extra.txt")), "the user's own stays as it was");
});

test("the user picks the environments a run starts with: a venv deeper in the repo runs by its name, the others stay out", onMac, async () => {
  const s = setup({ "ci.yml": `on: push
jobs:
  a:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: tool; test ! -e node_modules && echo "no node packages"; echo "env $VIRTUAL_ENV" | sed "s|$(pwd)|HERE|"
`, ".gitignore": "node_modules/\n.venv/\n" });
  s.put("node_modules/left-pad/index.js", "module.exports = 1\n");
  s.put("api/.venv/pyvenv.cfg", "home = /usr/bin\nversion = 3.12.13\n");
  s.put("api/.venv/bin/tool", `#!/bin/sh\necho "tool of ${join(s.root, "api/.venv")}" | sed "s|$(pwd)|HERE|"\n`);
  chmodSync(join(s.root, "api/.venv/bin/tool"), 0o755);
  const { envs, usual } = await s.flows.envs(s.project.id, "main");
  assert.deepEqual(envs.filter((e) => !e.installed).map((e) => [e.label, e.name, e.kind]), [["Python 3.12", "api/.venv", "python"], ["Node packages", "node_modules", "node"]]);
  assert.ok(envs.some((e) => e.installed && e.kind === "python" && /^Python \d+\.\d+/.test(e.label)), "the Pythons of this computer");
  assert.deepEqual(usual.map((u) => u.replace(/^\/private(?=\/)/, "")), [join(s.root, "node_modules").replace(/^\/private(?=\/)/, "")], "what a run takes when nothing is picked");
  const run = await s.go("ci.yml", { envs: [envs[0]!.path] });
  const text = s.text(run, "a");
  assert.equal(run.state, "passed", text);
  assert.match(text, /Starts with the environments you picked: api\/\.venv/);
  assert.match(text, /tool of HERE\/api\/\.venv/);
  assert.match(text, /no node packages/);
  assert.match(text, /env HERE\/api\/\.venv/);
  const none = await s.go("ci.yml", { envs: [] });
  assert.match(s.text(none, "a"), /Starts with nothing installed, as you picked/);
});

test("a job that runs out of its time says so on the step it was at, and on the run", onMac, async () => {
  const s = setup({ "ci.yml": "on: push\njobs:\n  slow:\n    runs-on: x\n    timeout-minutes: 0.01\n    steps:\n      - run: echo start\n      - run: sleep 5\n      - run: echo never\n" });
  const run = await s.go("ci.yml");
  const [job] = run.jobs;
  assert.equal(run.state, "failed");
  assert.match(job!.note!, /ran out of time/);
  assert.deepEqual(job!.steps.map((x) => x.state), ["passed", "failed", "skipped"]);
  assert.match(job!.steps[1]!.note!, /Ended here after/);
  assert.match(job!.steps[2]!.note!, /ran out of time before it/);
  assert.match(run.note!, /^slow: It ran out of time/);
});

test("a kept report is shown from its own folder, and nothing outside of it", onMac, async () => {
  const s = setup({ "ci.yml": `on: push
jobs:
  make:
    runs-on: ubuntu-latest
    steps:
      - run: mkdir -p report/data && echo '<h1>ok</h1>' > report/index.html && echo '{"a":1}' > report/data/r.json && echo x > report/app.js
      - { uses: actions/upload-artifact@v4, with: { name: report, path: report } }
` });
  const run = await s.go("ci.yml");
  assert.deepEqual(run.files[0]!.shows, ["index.html", "data/r.json"]);
  assert.equal(readFileSync(s.flows.reportFile(run.id, "report", "index.html")!, "utf8"), "<h1>ok</h1>\n");
  assert.ok(s.flows.reportFile(run.id, "report", "app.js"), "what its page loads beside it");
  for (const bad of ["../../../../etc/hosts", "data/../../report/index.html", "", "nope.html"]) assert.equal(s.flows.reportFile(run.id, "report", bad), null, bad);
  assert.equal(s.flows.reportFile(run.id, "other", "index.html"), null);
});

test("a venv copied from the user's folder is put onto the job's Python, and a Python of this computer can be picked", onMac, async (t) => {
  const pythons = await installed("python");
  const minor = (v: string) => v.split(".").slice(0, 2).join(".");
  const pair = pythons.flatMap((a) => pythons.filter((b) => b.version !== a.version && minor(b.version) === minor(a.version)).map((b) => [a, b] as const))[0];
  if (!pair) return t.skip("needs two Pythons of the same minor version on this computer");
  const [mine, theirs] = pair;
  const s = setup({ "ci.yml": `on: push
jobs:
  a:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: |
          python -m venv .venv
          .venv/bin/python -c "import math, subprocess, sys; print('works', sys.version.split()[0])"
`, ".gitignore": ".venv/\n" });
  execFileSync(mine.program, ["-m", "venv", join(s.root, ".venv")]);
  const run = await s.go("ci.yml", { envs: [join(s.root, ".venv"), theirs.program] });
  const text = s.text(run, "a");
  assert.equal(run.state, "passed", text);
  assert.match(text, new RegExp(`\\.venv now works with Python ${theirs.version.replaceAll(".", "\\.")}`));
  assert.match(text, new RegExp(`works ${theirs.version.replaceAll(".", "\\.")}`));
});

test("the user deletes a run, one thing it kept, or every run that is over", onMac, async () => {
  const s = setup({ "ci.yml": `on: push
jobs:
  a:
    runs-on: ubuntu-latest
    steps:
      - run: mkdir -p out && echo hi > out/a.txt
      - { uses: actions/upload-artifact@v4, with: { name: out, path: out } }
` });
  const one = await s.go("ci.yml");
  const two = await s.go("ci.yml");
  assert.ok(existsSync(join(one.folder, "out/a.txt")));
  s.flows.removeKept(one.id, "out");
  assert.deepEqual(s.flows.run(one.id).files, [], "the file is gone, the run stays");
  assert.throws(() => s.flows.removeKept(one.id, "out"), /not kept any more/);
  s.flows.remove(one.id);
  assert.throws(() => s.flows.run(one.id));
  assert.ok(!existsSync(dirname(one.folder)), "its logs and files are gone");
  assert.equal(s.flows.clear(s.project.id), 1);
  assert.throws(() => s.flows.run(two.id));
  assert.equal(s.flows.runs(s.project.id).runs.length, 0);
});
