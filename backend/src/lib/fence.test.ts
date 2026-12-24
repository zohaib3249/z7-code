// Real programs behind the fence that holds agent programs which are not Claude.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Fence, fenceProfile, fenceReads, fenceWrites, lockProfile } from "./lock.ts";

const onMac = { skip: process.platform !== "darwin" };
// Short: a socket has a path of at most 104 letters.
const top = realpathSync(mkdtempSync(join(tmpdir(), "nf-")));
const home = join(top, "home");
const data = join(home, ".z7-code");
const repo = join(home, "code/shop");
const copy = join(data, "worktrees/b");
const [temp, state] = [join(data, "programs/tmp"), join(data, "programs/state")];
let docker: Server;

const looks: Fence = { writes: [temp, state], but: [join(state, "settings.json")], reads: [copy, join(repo, ".git")] };
const works: Fence = { ...looks, writes: [copy, join(repo, ".git"), temp, state], but: [...looks.but, join(repo, ".git/hooks"), join(repo, ".git/config")] };

/** What it said, and whether it worked. */
function sh(fence: Fence, command: string): { ok: boolean; out: string } {
  const profile = `${lockProfile({ dataDir: data, ports: [1], open: fence.writes, home })}\n${fenceProfile(fence, { dataDir: data, home })}`;
  const r = spawnSync("/usr/bin/sandbox-exec", ["-p", profile, "/bin/sh", "-c", command], { cwd: copy, encoding: "utf8", env: { ...process.env, HOME: home, TMPDIR: temp } });
  return { ok: r.status === 0, out: `${r.stdout}${r.stderr}` };
}
const yes = (fence: Fence, command: string) => {
  const r = sh(fence, command);
  assert.ok(r.ok, `${command}: ${r.out}`);
  return r.out;
};
const no = (fence: Fence, command: string) => assert.equal(sh(fence, command).ok, false, `${command} went through`);

before(async () => {
  for (const f of [repo, join(data, "worktrees"), temp, state, join(home, ".ssh"), join(home, ".nvm"), join(home, "Documents"), join(home, ".claude/projects")]) mkdirSync(f, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@b", ...args], { cwd: repo, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  for (const f of ["a.txt", ".env", ".env.example", "Prod.PEM"]) writeFileSync(join(repo, f), "text");
  git("add", "-f", ".");
  git("commit", "-qm", "First");
  git("config", "user.name", "a");
  git("config", "user.email", "a@b");
  git("remote", "add", "origin", "https://127.0.0.1:1/x/y.git");
  git("worktree", "add", "-q", "-b", "b", copy);
  for (const f of [".ssh/config", ".nvm/tool", "Documents/letter", ".claude/projects/chat", ".zsh_history", ".z7-code/z7.db", ".z7-code/programs/state/settings.json"]) writeFileSync(join(home, f), "text");
  docker = createServer(() => {});
  await new Promise<void>((resolve) => docker.listen(join(home, "d.sock"), resolve));
});
after(() => {
  docker.close();
  rmSync(top, { recursive: true, force: true });
});

test("a chat that only looks writes nowhere but in its own temp folder and what the program keeps", onMac, () => {
  assert.match(yes(looks, "cat a.txt && git log --oneline && git status"), /First/);
  yes(looks, `echo x > "$TMPDIR/note" && echo x > ${state}/session`);
  for (const at of ["a.txt", "new.txt", `${home}/x`, `/tmp/z7-fence-${process.pid}`, `${repo}/a.txt`, `${state}/settings.json`]) no(looks, `echo x > "${at}"`);
  no(looks, "rm a.txt");
  no(looks, "git commit --allow-empty -m x");
  no(looks, `node -e 'require("fs").writeFileSync("a.txt", "x")'`);
  no(looks, `mv ${state} ${state}2`);
});

test("one that works changes its folder and commits, but not the hooks or the settings of git, and nothing beside it", onMac, () => {
  yes(works, "echo new > b.txt && git add b.txt && git commit -qm Second && git log -1 --oneline");
  for (const at of [`${repo}/.git/hooks/pre-commit`, `${repo}/.git/config`, `${repo}/a.txt`, `${home}/Documents/x`, `${home}/.zshrc`]) no(works, `echo x > "${at}"`);
  no(works, "git config core.hooksPath /tmp");
});

test("files with passwords can't be read or moved, whatever they are called for; their samples can", onMac, () => {
  for (const f of [looks, works]) {
    for (const at of [".env", "Prod.PEM", `${repo}/.env`]) no(f, `cat "${at}"`);
    yes(f, "cat .env.example");
  }
  no(works, "mv .env x");
  no(works, "ln .env x && cat x");
  no(works, `node -e 'console.log(require("fs").readFileSync(".env", "utf8"))'`);
});

test("of the home folder it reads what tools are made of, and nothing of the user", onMac, () => {
  yes(looks, `cat ${home}/.nvm/tool`);
  for (const at of ["Documents/letter", ".ssh/config", ".claude/projects/chat", ".zsh_history", ".z7-code/z7.db", "code/shop/a.txt"]) no(looks, `cat ${home}/${at}`);
});

test("nothing is sent: no push, no gh, no login on another computer, no program outside of the lock", onMac, () => {
  for (const c of ["git push origin b", "git push https://127.0.0.1:1/x/y.git b", "git fetch"]) {
    const { ok, out } = sh(works, c);
    assert.ok(!ok && !/Failed to connect|Couldn't connect/i.test(out), `${c}: ${out}`);
  }
  no(works, "/usr/bin/ssh -V");
  const connect = (path: string) => `node -e 'require("net").connect("${path}").on("connect", () => process.exit(0)).on("error", () => process.exit(1))'`;
  assert.equal(spawnSync("/bin/sh", ["-c", connect(join(home, "d.sock"))]).status, 0);
  no(works, connect(join(home, "d.sock")));
  yes(works, `node -e 'const n = require("net"), s = n.createServer(() => process.exit(0)).listen(process.env.TMPDIR + "/s", () => n.connect(process.env.TMPDIR + "/s"))'`);
  assert.equal(existsSync(join(home, "x")), false);
});

test("what is refused before macOS is asked is the same", () => {
  const at = { dataDir: data, home };
  assert.ok(fenceReads(looks, join(copy, "a.txt"), at) && fenceReads(looks, "/etc/hosts", at));
  assert.ok(!fenceReads(looks, join(home, "Documents/letter"), at) && !fenceReads(looks, join(data, "z7.db"), at));
  assert.ok(fenceWrites(works, join(copy, "new")) && !fenceWrites(looks, join(copy, "new")) && !fenceWrites(works, join(repo, ".git/hooks/x")) && !fenceWrites(works, `${copy}2/x`));
});
