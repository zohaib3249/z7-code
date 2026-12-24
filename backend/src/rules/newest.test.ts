import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { autoHome } from "../test/autoHome.ts";
import { runGit } from "../test/fakeGitHub.ts";

async function setup(t: TestContext) {
  const h = await autoHome(t);
  const hub = h.onHub("acme", "rules", { "global/rules/a.md": "A\n", "global/rules/b.md": "B\n" });
  h.change((w) => w.accounts[0]!.repos!.push({ owner: "acme", name: "rules" }));
  await h.work.github.refresh();
  runGit(h.dir, "clone", "-q", hub, "rules");
  const mine = join(h.dir, "rules");
  runGit(mine, "remote", "set-url", "origin", "https://github.com/acme/rules.git");
  h.team.settings.update({ teamRepo: mine });
  const read = (file: string) => readFileSync(join(mine, "global/rules", file), "utf8");
  const write = (file: string, text: string) => writeFileSync(join(mine, "global/rules", file), text);
  return { ...h, hub, mine, read, write, get: () => h.team.newest.get() };
}

test("what colleagues changed comes in; what the user changed in other files stays", async (t) => {
  const h = await setup(t);
  assert.equal((await h.get()).state, "current");
  h.write("b.md", "B, mine\n");
  h.write("new.md", "Not added yet\n");
  h.pushTo(h.hub, "main", { "global/rules/a.md": "A, newer\n" });
  const news = await h.get();
  assert.deepEqual([news.state, news.said], ["updated", "1 change of colleagues came in"]);
  assert.deepEqual([h.read("a.md"), h.read("b.md"), h.read("new.md")], ["A, newer\n", "B, mine\n", "Not added yet\n"]);
});

test("the same file changed here too, own commits, or another branch: nothing is touched and it says why", async (t) => {
  const h = await setup(t);
  h.pushTo(h.hub, "main", { "global/rules/a.md": "A, newer\n" });
  h.write("a.md", "A, mine\n");
  let news = await h.get();
  assert.equal(news.state, "behind");
  assert.match(news.said!, /did not commit. Your changes were not touched/);
  assert.equal(h.read("a.md"), "A, mine\n");
  runGit(h.mine, "commit", "-qam", "mine");
  const head = runGit(h.mine, "rev-parse", "HEAD");
  news = await h.get();
  assert.match(news.said!, /only on this computer/);
  assert.equal(runGit(h.mine, "rev-parse", "HEAD"), head);
  runGit(h.mine, "switch", "-qc", "try", "HEAD~1");
  news = await h.get();
  assert.match(news.said!, /on the branch try/);
  assert.equal(h.read("a.md"), "A\n");
});

test("no rules repo, or GitHub does not answer: it says so and never fails", async (t) => {
  const h = await setup(t);
  h.team.settings.update({ teamRepo: null });
  assert.equal((await h.get()).state, "none");
  h.team.settings.update({ teamRepo: h.mine });
  runGit(h.mine, "remote", "set-url", "origin", "https://github.com/acme/gone.git");
  const news = await h.get();
  assert.equal(news.state, "failed");
  assert.ok(news.said);
});
