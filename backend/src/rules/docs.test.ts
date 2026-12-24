import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { readYaml } from "../lib/yaml.ts";
import { until } from "../test/fakeClaude.ts";
import { fakeGitHub, runGit } from "../test/fakeGitHub.ts";
import type { AskClaude } from "../jobs/jobs.ts";
import { checkDocs } from "./docs.ts";
import { readPageList } from "./pageList.ts";

const ANSWER = {
  said: "A shop.",
  summary: "Sells things: fast # really",
  pages: [
    { name: "overview.md", holds: "", when: "", text: "# Overview\n\nSee [arch.md](arch.md) and [gone.md](gone.md).\nAsk joe@acme.com\n" },
    { name: "arch.md", holds: "", when: "", text: "# How\n\nTOKEN=abcd1234efgh5678" },
    { name: "totals.md", holds: "how | totals add up", when: "you touch totals", text: "# Totals\n\nsrc/a.ts:1" },
    { name: "../../evil.md", holds: "", when: "", text: "x" },
  ],
  connections: [
    { id: "postgres:shop.public.Orders", direction: "both", what: "Orders: all", config: "DB_URL", evidence: ["src/a.ts:1", "src/a.ts:99"], status: "confirmed" },
    { id: "kinesis:made-up", direction: "in", what: "x", config: "", evidence: ["../../etc/passwd"], status: "confirmed" },
  ],
  deploys: [{ target: "eks", name: "shop", evidence: ["src/a.ts"] }],
  unknowns: ["Who reads: orders"],
};

async function setup(t: TestContext, answer: unknown = ANSWER) {
  const hub = fakeGitHub(t, { accounts: [{ login: "me", repos: [{ owner: "acme", name: "rules" }, { owner: "acme", name: "shop" }] }] }, (async () => answer) as unknown as AskClaude);
  const rules = hub.onHub("acme", "rules", { "repos/other/index.md": "x\n", "docs/format.md": "FORMAT\n" });
  hub.onHub("acme", "shop", { "src/a.ts": "one\n" });
  for (const name of ["rules", "shop"]) {
    runGit(hub.dir, "clone", "-q", join(hub.dir, `hub/github.com/acme/${name}.git`), name);
    runGit(join(hub.dir, name), "remote", "set-url", "origin", `https://github.com/acme/${name}.git`);
  }
  await hub.work.github.refresh();
  hub.team.settings.update({ teamRepo: join(hub.dir, "rules") });
  const project = hub.store.createProject({ title: "shop", rootPath: join(hub.dir, "shop") });
  const written = async () => {
    const job = hub.team.docs.start(crypto.randomUUID(), project.id);
    await until(() => hub.team.jobs.get(job.id).status !== "running", "the pages");
    return hub.team.docs.view(project.id).job!;
  };
  return { ...hub, rules, project, written };
}

test("first pages: written, read, then one pull request from a copy; the user's folder of the rules repo is not touched", async (t) => {
  const { team, project, written, rules, now, dir } = await setup(t);
  assert.deepEqual(team.docs.view(project.id), { missing: true, job: null });
  const job = await written();
  assert.equal(job.error, null);
  const draft = job.result!;
  assert.deepEqual(draft.pages.map((p) => p.path), ["index.md", "overview.md", "rules.md", "arch.md", "schema.md", "api.md", "resources.md", "connections.md", "commands.md", "totals.md", "repo.yml"]);
  const [one, two] = await Promise.all([team.docs.send("s1", job.id), team.docs.send("s1", job.id)]);
  assert.deepEqual(one, two);
  assert.equal((await team.docs.send("s2", job.id)).url, one.url);
  const pulls = now().pulls!;
  assert.equal(pulls.length, 1);
  const branch = String(pulls[0]!.branch);
  assert.match(branch, /^docs\/shop-/);
  assert.equal(pulls[0]!.base, "main");
  const files = runGit(rules, "ls-tree", "-r", "--name-only", branch).trim().split("\n");
  assert.equal(files.filter((f) => f.startsWith("repos/shop/")).length, 11);
  assert.ok(files.includes("repos/other/index.md"));
  assert.equal(runGit(rules, "log", "--format=%s", "main").trim(), "First commit", "main is as it was");
  assert.equal(runGit(join(dir, "rules"), "status", "--porcelain").trim(), "");
  assert.equal(runGit(join(dir, "rules"), "branch", "-a", "--format=%(refname:short)").trim().split("\n").length <= 3, true);
  assert.deepEqual(readdirSync(join(dir, "data/rules-copies")), [], "the copy is gone");
  assert.equal(team.docs.view(project.id).job!.result!.pull, one.url);
});

test("the answer of GitHub gets lost after the push: the second try opens it once", async (t) => {
  const { team, written, now, world } = await setup(t);
  const job = await written();
  world({ ...now(), cut: true });
  await assert.rejects(team.docs.send("s1", job.id), /reach|internet/i);
  await team.docs.send("s1", job.id);
  assert.equal(now().pulls!.length, 1);
});

test("somebody added the pages meanwhile, no rules repo on GitHub, and an account that may not write", async (t) => {
  const { team, written, pushTo, rules, project, dir, now } = await setup(t);
  const job = await written();
  pushTo(rules, "main", { "repos/Shop/index.md": "x\n" });
  await assert.rejects(team.docs.send("s1", job.id), /Somebody added pages about shop meanwhile/);
  assert.equal(now().pulls, undefined);
  rmSync(rules, { recursive: true });
  await assert.rejects(team.docs.send("s2", job.id), /None of your GitHub accounts/);
  runGit(join(dir, "rules"), "remote", "remove", "origin");
  await assert.rejects(team.docs.send("s3", job.id), /not on GitHub/);
  mkdirSync(join(dir, "rules/repos/shop"));
  assert.equal(team.docs.view(project.id).missing, false);
  assert.throws(() => team.docs.start("x", project.id), /has pages about this repo already/);
});

test("what can't be true is left out and named; the files are read by the app again", async (t) => {
  const { dir } = await setup(t);
  const root = join(dir, "shop");
  mkdirSync(dirname(join(root, "src/a.ts")), { recursive: true });
  writeFileSync(join(root, "src/a.ts"), "one\n");
  const d = checkDocs(ANSWER, { root, repo: "shop", github: "acme/shop", commit: "abc1234", date: "2026-12-22", branch: "main", owners: ["Ann O'Hara"], databases: { postgres: ["rewards"] }, filesRead: 3 });
  const page = (p: string) => d.pages.find((x) => x.path === p)!.text;
  const facts = JSON.parse(JSON.stringify(readYaml(page("repo.yml")))) as Record<string, unknown>;
  assert.equal(facts.summary, "Sells things: fast # really");
  assert.deepEqual(facts.connections, [{ id: "postgres:shop.public.orders", direction: "both", what: "Orders: all", config: "DB_URL", evidence: ["src/a.ts:1"], status: "confirmed" }]);
  assert.deepEqual(facts.unknowns, ["Who reads: orders"]);
  assert.deepEqual(facts.deploys, [{ target: "eks", name: "shop", evidence: ["src/a.ts"] }]);
  assert.doesNotMatch(d.pages.map((p) => p.text).join(), /joe@acme|abcd1234efgh/);
  const all = d.problems.join("\n");
  for (const words of [/overview\.md: line 4 had an email/, /arch\.md: line 3 looked like a password/, /links to gone\.md/, /schema\.md was not written/, /src\/a\.ts:99 is not in the code/, /database "shop" is not in the team's list/, /"kinesis:made-up" could not be proven/]) assert.match(all, words);
  writeFileSync(join(dir, "index.md"), page("index.md"));
  assert.deepEqual(readPageList(join(dir, "index.md")).get("totals.md"), { holds: "how | totals add up", when: "you touch totals" });
});

test("the rule writer learns from what others wrote on my merged pull requests in this repo", async (t) => {
  const { team, project, world, now } = await setup(t, { said: "ok", rules: [] });
  const pull = (number: number, more: object) => ({ owner: "acme", name: "shop", number, title: `P${number}`, author: "me", state: "merged", ...more });
  const say = (login: string, body: string) => ({ id: 1, user: { login, type: "User" }, body, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z" });
  world({ ...now(), pulls: [pull(1, { comments: [say("mia", "Use Button"), say("ME", "ok")] }), pull(2, { author: "joe", comments: [say("mia", "x")] }), pull(3, { state: "closed", comments: [say("mia", "y")] })] });
  const got = await team.ruleWriter.lastPulls(project.id);
  assert.deepEqual(got.map((g) => [g.pull.title, g.comments.map((c) => c.text)]), [["P1", ["Use Button"]]]);
});
