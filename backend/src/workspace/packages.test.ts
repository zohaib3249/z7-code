// A copy works with the packages of the user's own folder, and nothing done in the copy ever changes them.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { locked } from "../lib/lock.ts";
import { runGit } from "../test/fakeGitHub.ts";
import { closedFor, isTiedTo, Packages, sharedFrom, sharedText, venvsIn } from "./packages.ts";

/** A repo with a real Python environment, and a copy of it. The folder's name has a space: paths in scripts must stand that. */
function setup(t: TestContext, { files = {}, at = "", ignore = ".venv/\nnode_modules/\n" }: { files?: Record<string, string>; at?: string; ignore?: string } = {}) {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "z7 pack-")));
  t.after(() => rmSync(top, { recursive: true, force: true }));
  const [own, copy] = [join(top, "shop"), join(top, "copies", "shop")];
  const put = (path: string, text: string) => (mkdirSync(dirname(path), { recursive: true }), writeFileSync(path, text));
  mkdirSync(own);
  runGit(own, "init", "-q", "-b", "main");
  for (const [path, text] of Object.entries({ ".gitignore": ignore, "requirements.txt": "six==1\n", "src/shop.py": "WHERE = __file__\n", ...files })) put(join(own, path), text);
  runGit(own, "add", ".");
  runGit(own, "commit", "-qm", "First");
  const venv = join(own, at, ".venv");
  execFileSync("python3", ["-m", "venv", "--without-pip", venv]);
  const site = join(venv, "lib", readdirSync(join(venv, "lib"))[0]!, "site-packages");
  put(join(site, "six.py"), "VERSION = 'theirs'\n");
  put(join(venv, "bin", "six"), `#!${join(venv, "bin/python")}\nimport six, sys; print(six.VERSION, sys.prefix)\n`);
  chmodSync(join(venv, "bin", "six"), 0o755);
  runGit(own, "worktree", "add", "-q", "-b", "b", copy);
  const python = (code: string) => execFileSync(join(copy, at, ".venv/bin/python"), ["-Bc", code], { cwd: copy, encoding: "utf8" }).trim();
  /** All of it, to see that nothing changed. */
  const whole = () => execFileSync("sh", ["-c", 'find "$0" -not -name "*.pyc" -not -name __pycache__ | sort; cat "$0"/bin/six "$0"/pyvenv.cfg "$0"/lib/*/site-packages/*.p*', venv], { encoding: "utf8" });
  const status = () => runGit(copy, "status", "--porcelain");
  const packages = new Packages();
  return { top, own, copy, venv, site, put, python, whole, status, packages, bring: () => packages.bring(own, copy, true), its: join(copy, at, ".venv") };
}

test("the user's Python packages are linked: git sees nothing, and what deletes the copy leaves the original whole", async (t) => {
  for (const ignore of [".venv/\n", ""]) {
    const s = setup(t, { ignore });
    const before = s.whole();
    assert.deepEqual(await s.bring(), []);
    assert.deepEqual([sharedFrom(s.its), venvsIn(s.copy)], [s.venv, [".venv"]]);
    assert.equal(s.python("import six; print(six.VERSION)"), "theirs");
    assert.equal(s.status(), "", "nothing to commit");
    runGit(s.copy, "add", "-A");
    assert.equal(s.status(), "");
    assert.equal(ignore === "" ? runGit(s.own, "status", "--porcelain") : "", ignore === "" && existsSync(join(s.venv, ".gitignore")) ? "" : ignore === "" ? "?? .venv/\n" : "", "the user's repo is as it was");
    runGit(s.copy, "clean", "-fdxq");
    assert.deepEqual([existsSync(s.its), s.whole()], [false, before], "git clean");
    await s.bring();
    execFileSync("rm", ["-rf", s.its]);
    assert.equal(s.whole(), before, "rm -rf");
    await s.bring();
    runGit(s.own, "worktree", "remove", "--force", s.copy);
    assert.deepEqual([existsSync(s.copy), s.whole()], [false, before], "the copy is removed");
  }
});

test("an agent can't write into them; before an install the copy gets its own, which begins as theirs", async (t) => {
  const s = setup(t);
  const before = s.whole();
  await s.bring();
  const run = (command: string) => execFileSync(...locked("/bin/sh", ["-c", command], { closed: { roots: [s.copy], rules: closedFor(s.own) } }), { cwd: s.copy, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const install = "echo \"VERSION = 'mine'\" | tee .venv/lib/python3*/site-packages/six.py >/dev/null";
  run(`${install} || true`);
  assert.throws(() => run("touch .venv/bin/new"), (e: { stderr: string }) => /not permitted/.test(e.stderr));
  assert.equal(run(".venv/bin/python -c 'import six; print(six.VERSION)'"), "theirs");
  assert.equal(s.whole(), before);

  await s.packages.before(s.copy, "pytest -q");
  assert.equal(sharedFrom(s.its), s.venv, "only an install does it");
  await s.packages.before(s.copy, "python -m pip install -U six");
  assert.equal(sharedFrom(s.its), null);
  assert.equal(run(`${install} && .venv/bin/six`), `mine ${s.its}`, "its programs belong to it");
  assert.deepEqual([s.whole(), s.status()], [before, ""]);
  assert.deepEqual(await s.bring(), []);
  assert.equal(s.python("import six; print(six.VERSION)"), "mine", "it stays its own");
});

test("before the user's terminal opens the copy gets its own, and nothing is shared there later; what can't be kept apart is said", async (t) => {
  const s = setup(t);
  const before = s.whole();
  await s.bring();
  assert.deepEqual(await s.packages.beforeTerminal(s.copy), []);
  assert.equal(sharedFrom(s.its), null);
  // Typed by the user, so without the lock.
  execFileSync("/bin/sh", ["-c", "echo \"VERSION = 'mine'\" | tee .venv/lib/python3*/site-packages/six.py >/dev/null && touch .venv/bin/new"], { cwd: s.copy });
  assert.deepEqual([s.python("import six; print(six.VERSION)"), s.whole(), s.status()], ["mine", before, ""]);

  // The terminal was there first.
  rmSync(s.its, { recursive: true });
  await s.bring();
  assert.equal(sharedFrom(s.its), null);
  assert.equal(s.python("import six; print(six.VERSION)"), "theirs");

  // Without a place for the clone it stays shared.
  await s.packages.stop(s.copy);
  rmSync(s.its, { recursive: true });
  await s.bring();
  chmodSync(dirname(s.copy), 0o555);
  t.mock.method(console, "error", () => {});
  const left = await s.packages.beforeTerminal(s.copy).finally(() => chmodSync(dirname(s.copy), 0o755));
  assert.deepEqual(left, [{ rel: ".venv", from: s.venv }]);
  assert.match(sharedText(left), /changes them there too/);
  assert.equal(s.python("import six; print(six.VERSION)"), "theirs", "it still works");
});

test("other requirements on the branch, now or later: not shared any more, and said once", async (t) => {
  const s = setup(t);
  await s.bring();
  appendFileSync(join(s.copy, "requirements.txt"), "flask\n");
  assert.match((await s.bring()).join(), /needs other Python packages.*Your folder stays/);
  assert.deepEqual([sharedFrom(s.its), s.python("import six; print(six.VERSION)")], [null, "theirs"]);
  assert.deepEqual(await s.bring(), []);
});

test("an environment in a part of the repo looks at that part and what is above; its own folder decides", async (t) => {
  const s = setup(t, { at: "backend", files: { "backend/pyproject.toml": "[project]\n", "tools/requirements.txt": "x\n" } });
  assert.deepEqual(venvsIn(s.own), ["backend/.venv"]);
  writeFileSync(join(s.copy, "tools/requirements.txt"), "y\n");
  assert.deepEqual([await s.bring(), sharedFrom(s.its)], [[], s.venv]);
  writeFileSync(join(s.copy, "backend/pyproject.toml"), "[project]\nname='x'\n");
  assert.equal((await s.bring()).length, 1);
  assert.equal(sharedFrom(s.its), null);
});

test("the repo installed in its own environment: the copy runs its own code, not the user's", async (t) => {
  const s = setup(t);
  assert.equal(isTiedTo(s.venv, s.own), false);
  s.put(join(s.site, "__editable__.shop-1.pth"), `${s.own}/src\n`);
  s.put(join(s.site, "shop-1.dist-info/direct_url.json"), JSON.stringify({ url: `file://${encodeURI(s.own)}`, dir_info: { editable: true } }));
  assert.equal(isTiedTo(s.venv, s.own), true);
  const before = s.whole();
  assert.deepEqual(await s.bring(), []);
  assert.deepEqual([sharedFrom(s.its), s.python("import shop; print(shop.WHERE)")], [null, join(s.copy, "src/shop.py")]);
  assert.match(readFileSync(join(s.its, "lib", readdirSync(join(s.its, "lib"))[0]!, "site-packages/shop-1.dist-info/direct_url.json"), "utf8"), /copies\/shop"/);
  assert.equal(s.whole(), before);
  assert.equal(s.status(), "");
});

test("one of its own, or one made by hand, is left alone; without any there is nothing to do", async (t) => {
  const s = setup(t);
  mkdirSync(s.its);
  writeFileSync(join(s.its, "mine"), "");
  assert.deepEqual([await s.bring(), readdirSync(s.its)], [[], ["mine"]]);
  rmSync(s.its, { recursive: true });
  await s.bring();
  rmSync(s.venv, { recursive: true });
  await s.bring();
  assert.equal(lstatSync(s.its, { throwIfNoEntry: false }), undefined, "links that lead nowhere go");
});

test("node_modules come as a clone when the lock file is the same, also those of the parts; else not, and it is said", async (t) => {
  const files = { "package.json": "{}", "pnpm-lock.yaml": "a: 1\n", "web/package.json": "{}", "old/package.json": "{}", "old/package-lock.json": "{}" };
  const s = setup(t, { files });
  for (const at of ["node_modules/x/i.js", "node_modules/.vite/c", "web/node_modules/y/i.js", "old/node_modules/z/i.js"]) s.put(join(s.own, at), "theirs");
  writeFileSync(join(s.copy, "old/package-lock.json"), '{"a":1}');
  const kept: string[][] = [];
  const packages = new Packages((_, paths) => kept.push(paths));
  assert.match((await packages.bring(s.own, s.copy, true)).join(), /other packages/);
  await packages.before(s.copy, "node web/index.js");
  assert.deepEqual(["node_modules/x/i.js", "node_modules/.vite", "web/node_modules/y/i.js", "old/node_modules"].map((p) => existsSync(join(s.copy, p))), [true, false, true, false]);
  writeFileSync(join(s.copy, "node_modules/x/i.js"), "mine");
  assert.equal(readFileSync(join(s.own, "node_modules/x/i.js"), "utf8"), "theirs");
  assert.deepEqual(kept.flat().sort(), [".venv", "node_modules", "web/node_modules"]);
  assert.deepEqual(readdirSync(dirname(s.copy)), ["shop"], "nothing is left beside it");
});
