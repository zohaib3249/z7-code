import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InLine } from "../lib/inLine.ts";
import { onlyRefs, remembered } from "./remembered.ts";

test("what git says about commits is asked once, until a branch, a tag or HEAD stands somewhere else", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "z7-test-refs-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = (...args: string[]) => execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@b.c", ...args], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const commit = (text: string) => (writeFileSync(join(dir, "a"), text), run("add", "."), run("commit", "-qm", text));
  run("init", "-qb", "main");
  commit("one");
  let asked = 0;
  const args = ["rev-parse", "HEAD"];
  const ask = (code = 0) => remembered(dir, args, async () => ((asked += 1), { code, stdout: run(...args), stderr: "", missing: false, timedOut: false }));
  const settled = () => new Promise((r) => setTimeout(r, 80));
  await settled();
  const first = await ask();
  assert.deepEqual([(await ask()).stdout, asked], [first.stdout, 1]);
  await Promise.all([ask(), ask()]);
  assert.equal(asked, 1);
  const changes: [string, () => unknown][] = [
    ["a commit", () => commit("two")],
    ["a branch", () => run("branch", "fix/one")],
    ["a branch that is somewhere else", () => run("branch", "-f", "fix/one", "HEAD~1")],
    ["another branch checked out", () => run("switch", "-q", "fix/one")],
    ["a tag", () => run("tag", "v1")],
    ["all in one file", () => run("pack-refs", "--all")],
    ["one from GitHub", () => run("update-ref", "refs/remotes/origin/main", "HEAD")],
  ];
  for (const [what, change] of changes) {
    change();
    const before: number = asked;
    assert.equal((await ask()).stdout, run("rev-parse", "HEAD"), what);
    assert.equal(asked, before + 1, what);
    await settled();
    await ask();
    await ask();
    assert.ok(asked <= before + 2, what);
  }
  const before = asked;
  await remembered(dir, ["cat-file", "-e", `${"a".repeat(40)}^{commit}`], async () => ((asked += 1), { code: 1, stdout: "", stderr: "", missing: false, timedOut: false }));
  await remembered(dir, ["cat-file", "-e", `${"a".repeat(40)}^{commit}`], async () => ((asked += 1), { code: 1, stdout: "", stderr: "", missing: false, timedOut: false }));
  assert.equal(asked, before + 2, "a commit that is not here can still come");
});

test("only questions about commits count as that", () => {
  for (const a of ["rev-parse HEAD", "rev-parse --verify -q refs/heads/x", "rev-list HEAD --not --remotes", "merge-base --is-ancestor HEAD x", "symbolic-ref --quiet --short HEAD", "log --format=%s HEAD --not x --", "cat-file -e x^{commit}"]) assert.ok(onlyRefs(a.split(" ")), a);
  for (const a of ["status --porcelain", "log -p", "rev-list HEAD --all", "log --format=%ar", "log --format=%s -p HEAD", "symbolic-ref HEAD refs/heads/x", "update-ref x y", "diff HEAD", "cat-file -p HEAD", "cat-file -e HEAD:a", "rev-parse --show-toplevel", "add -A", "config --get x"]) assert.ok(!onlyRefs(a.split(" ")), a);
});

test("only so many at the same time, in their order, also after one that failed", async () => {
  const line = new InLine(2);
  let [now, most] = [0, 0];
  const done: number[] = [];
  const one = (n: number) => line.run(async () => {
    most = Math.max(most, (now += 1));
    await new Promise((r) => setTimeout(r, 3));
    now -= 1;
    if (n === 1) throw new Error("x");
    done.push(n);
  });
  await Promise.allSettled([0, 1, 2, 3, 4, 5].map(one));
  assert.deepEqual([most, now, done], [2, 0, [0, 2, 3, 4, 5]]);
});
