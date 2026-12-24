import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { autoHome, REPO } from "../test/autoHome.ts";
import { until } from "../test/fakeClaude.ts";
import { runGit } from "../test/fakeGitHub.ts";
import { withReadFrom } from "./update.ts";

const yml = (commit: string, more = "") => `name: web-shop
github: acme/web-shop
summary: The shop.
read_from: {branch: main, commit: "${commit}", date: 2026-01-01} # by hand
deploys:
  - {target: eks, name: shop, evidence: [k8s/shop.yaml]}
connections:
  - id: kinesis:orders-{env}
    direction: out
    what: Orders.
    evidence: [src/orders.ts:3, src/old.ts]
${more}`;

/** A skills repo and the code of one repo, both on a made-up GitHub, with the pages from its second commit. */
async function setup(t: TestContext, pages: (prompt: string) => { path: string; text: string }[] = () => []) {
  const h = await autoHome(t, { answers: { "fold-notes": ({ prompt }) => ({ said: "The stream is gone.", pages: pages(prompt) }) } });
  h.pushTo(h.bare, "main", { "src/orders.ts": "a\n", "src/old.ts": "b\n", "k8s/shop.yaml": "c\n" }, "Start");
  runGit(h.path, "fetch", "-q", h.bare, "main:refs/remotes/origin/main");
  const from = runGit(h.path, "rev-parse", "origin/main").trim();
  const hub = h.onHub("acme", "rules", { "repos/web-shop/repo.yml": yml(from.slice(0, 7)), "repos/web-shop/overview.md": "# Shop\n\nWrites orders.\n" });
  h.change((w) => w.accounts[0]!.repos!.push({ owner: "acme", name: "rules" }));
  await h.work.github.refresh();
  runGit(h.dir, "clone", "-q", hub, "rules");
  const mine = join(h.dir, "rules");
  runGit(mine, "remote", "set-url", "origin", "https://github.com/acme/rules.git");
  h.team.settings.update({ teamRepo: mine });
  const code = (files: Record<string, string>, message: string) => {
    h.pushTo(h.bare, "main", files, message);
    runGit(h.path, "fetch", "-q", h.bare, "+main:refs/remotes/origin/main");
    return runGit(h.path, "rev-parse", "origin/main").trim();
  };
  const age = async () => (await h.team.updates.state()).ages[0]!;
  const inbox = (branch: string, text: string) => {
    mkdirSync(join(mine, "repos/web-shop/inbox"), { recursive: true });
    writeFileSync(join(mine, `repos/web-shop/inbox/${branch}.md`), text);
  };
  const update = async () => {
    const job = h.team.updates.start(randomUUID(), "web-shop");
    await until(() => h.team.jobs.get(job.id).status !== "running", "it is read", 8000);
    return h.team.jobs.get(job.id) as ReturnType<typeof h.team.updates.start>;
  };
  return { ...h, from, hub, mine, code, age, inbox, update };
}

test("how old the pages are: nothing when they are current, then the commits, and the ones that touch what repo.yml names", async (t) => {
  const h = await setup(t);
  assert.deepEqual([(await h.age()).commits, (await h.age()).unknown], [0, null]);
  h.code({ "README.md": "new\n" }, "Words");
  h.code({ "src/orders.ts": "a2\n" }, "Orders");
  const at = join(h.dir, "gone");
  runGit(h.dir, "clone", "-q", h.bare, at);
  runGit(at, "rm", "-q", "src/old.ts");
  runGit(at, "commit", "-qm", "Remove");
  runGit(at, "push", "-q");
  runGit(h.path, "fetch", "-q", h.bare, "+main:refs/remotes/origin/main");
  const before = runGit(h.path, "status", "--porcelain", "--branch");
  const age = await h.age();
  assert.deepEqual([age.line, age.commits, age.touching, age.from], ["main", 3, 2, "2026-01-01"]);
  assert.deepEqual(age.files, [{ path: "src/old.ts", gone: true, proves: ["kinesis:orders-{env}"] }, { path: "src/orders.ts", gone: false, proves: ["kinesis:orders-{env}"] }]);
  assert.equal(runGit(h.path, "status", "--porcelain", "--branch"), before);
  writeFileSync(join(h.mine, "repos/web-shop/repo.yml"), yml("abcdef1"));
  assert.match((await h.age()).unknown!, /doesn't have the code/);
});

test("brought up to date: from what changed and the notes of merged branches, read first, sent once, and the notes go with it", async (t) => {
  const h = await setup(t, () => [{ path: "repos/web-shop/overview.md", text: "# Shop\n\nWrites sales.\n" }, { path: "repos/web-shop/run.sh", text: "x" }]);
  runGit(h.path, "switch", "-qc", "feat/sales", "origin/main");
  writeFileSync(join(h.path, "src/orders.ts"), "SALES_STREAM\n");
  runGit(h.path, "commit", "-qam", "Sales");
  runGit(h.path, "switch", "-q", "main");
  runGit(h.path, "push", "-q", h.bare, "feat/sales:main");
  runGit(h.path, "fetch", "-q", h.bare, "+main:refs/remotes/origin/main");
  h.inbox("feat-sales", "- Writes sales-{env} now\n- Second\n");
  h.inbox("feat-open", "- Not merged\n");
  // The first one a colleague committed already.
  h.pushTo(h.hub, "main", { "repos/web-shop/inbox/feat-sales.md": "- Writes sales-{env} now\n- Second\n" });
  assert.deepEqual((await h.team.updates.state()).waiting, [{ repo: "web-shop", branch: "feat-open", count: 1 }, { repo: "web-shop", branch: "feat-sales", count: 2 }]);

  const job = await h.update();
  assert.equal(job.status, "done", job.error ?? "");
  const { prompt } = h.asked.at(-1)!;
  assert.match(prompt, /SALES_STREAM/);
  assert.match(prompt, /- src\/orders\.ts: kinesis:orders-\{env\}/);
  assert.match(prompt, /Writes sales-\{env\} now/);
  assert.doesNotMatch(prompt, /Not merged/);
  assert.deepEqual(job.result!.pages.map((p) => p.path), ["repos/web-shop/overview.md", "repos/web-shop/repo.yml"]);
  const to = runGit(h.path, "rev-parse", "--short=7", "origin/main").trim();
  assert.match(job.result!.pages[1]!.after, new RegExp(`read_from: \\{branch: main, commit: "${to}", date: \\d{4}-\\d\\d-\\d\\d\\}\n`));
  assert.equal(h.now().pulls!.length, 0, "nothing was opened yet");

  const [a, b] = await Promise.all([h.team.updates.send("s1", job.id), h.team.updates.send("s2", job.id)]);
  assert.equal(a.url, b.url);
  const opened = h.now().pulls!;
  assert.equal(opened.length, 1);
  assert.match(runGit(h.hub, "show", `${opened[0]!.branch}:repos/web-shop/overview.md`), /Writes sales/);
  assert.equal(runGit(h.hub, "ls-tree", "-r", "--name-only", String(opened[0]!.branch), "repos/web-shop/inbox"), "");
  assert.ok(existsSync(join(h.mine, "repos/web-shop/inbox/feat-sales.md")), "the user's folder is as it was");
  const state = await h.team.updates.state();
  assert.deepEqual(state.waiting.map((w) => w.branch), ["feat-open"]);
  assert.equal(state.updates.length, 1);
  // Merged and here: there is nothing left to say.
  writeFileSync(join(h.mine, "repos/web-shop/repo.yml"), job.result!.pages[1]!.after);
  const after = await h.team.updates.state();
  assert.deepEqual([after.updates.length, after.ages[0]!.commits], [0, 0]);
});

test("too much for once: it stops at a commit that fits and says how many are left; a page somebody changed is not written over", async (t) => {
  const h = await setup(t, () => [{ path: "repos/web-shop/overview.md", text: "New\n" }]);
  const big = (c: string) => `${c.repeat(99)}\n`.repeat(900);
  const first = h.code({ "one.ts": big("a") }, "One");
  h.code({ "two.ts": big("b") }, "Two");
  h.code({ "three.ts": big("c") }, "Three");
  const job = await h.update();
  assert.deepEqual([job.result!.to, job.result!.commits, job.result!.left], [first, 1, 2]);
  h.pushTo(h.hub, "main", { "repos/web-shop/overview.md": "Somebody\n" });
  await assert.rejects(h.team.updates.send("s1", job.id), /changed these pages meanwhile/);
  assert.equal(h.now().pulls!.length, 0);
});

test("one line of repo.yml is new, the rest stays; also when it was over several lines or not there", () => {
  const at = { to: "1234567890", tag: "v2", day: "2026-02-03", line: "main" };
  const now = 'read_from: {tag: v2, commit: "1234567", date: 2026-02-03}';
  assert.equal(withReadFrom("a: b\nread_from:\n  branch: x\n  commit: y\n\n# c\nz: 1\n", at), `a: b\n${now}\n\n# c\nz: 1\n`);
  assert.equal(withReadFrom("a: b\n", { ...at, tag: null }), 'read_from: {branch: main, commit: "1234567", date: 2026-02-03}\na: b\n');
});

test("a file that breaks keeps its last picture and names the line; a change on disk is told without a reload", async (t) => {
  const h = await setup(t);
  const path = join(h.mine, "repos/web-shop/repo.yml");
  assert.equal(h.team.mapView().repos[0]!.old, false);
  h.team.newest.start();
  t.after(() => h.team.newest.stop());
  await h.team.newest.get();
  let told = 0;
  h.team.changes.listen((what) => what === "rules" && (told += 1));
  await new Promise((r) => setTimeout(r, 500));
  told = 0;
  writeFileSync(path, readFileSync(path, "utf8").replace("id: kinesis:orders-{env}", "id: nothing"));
  await until(() => told > 0, "the pages are told", 5000);
  const view = h.team.mapView();
  assert.match(view.broken[0]!.why, /^Line 8: /);
  assert.deepEqual([view.repos[0]!.old, view.repos[0]!.things.length], [true, 1]);
  assert.ok(view.changedAt !== null && Date.now() - Date.parse(view.changedAt) < 60_000);
  assert.equal(REPO.name, view.repos[0]!.name);
});
