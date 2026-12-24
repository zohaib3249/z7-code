import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ADD_ALL_MESSAGE, guardCommand, guardToolUse, isSecretPath, OTHERS_VALUES_MESSAGE, PUSH_MAIN_MESSAGE, PUSH_UNCLEAR_MESSAGE, SECRET_FILE_MESSAGE, SETTINGS_MESSAGE } from "./guards.ts";

test("files with passwords or keys are recognised; look-alikes are not", () => {
  const secret = [".env", "/r/.env.local", "/r/.ENV", "a/prod.env", "/h/.ssh/config", "/h/.aws/credentials", "x/key.pem", "ssl/server.key", "id_rsa", "id_ed25519", "client_secret_12.json", "shopfeed-s3-user_accessKeys.csv", "github-recovery-codes.txt", "twilio_2FA_recovery_code.txt", "/h/.kube/config", "/h/.config/gh/hosts.yml", ".env*", ".e*", "credentials.json", "app/local_settings.py", "config.local.json"];
  const fine = [".env.example", "/r/.env.sample", "env.ts", "src/environment.ts", "id_rsa.pub", "keys.ts", "monkey", "process.env", "k8s/base/secrets.yaml", ".gitignore", "*", "README.md", "src/credentials.ts", ".github"];
  for (const p of secret) assert.equal(isSecretPath(p), true, p);
  for (const p of fine) assert.equal(isSecretPath(p), false, p);
});

test("no tool opens a secret file, also not through a link or a search", () => {
  const dir = mkdtempSync(join(tmpdir(), "z7-guard-"));
  try {
    writeFileSync(join(dir, ".env"), "A=1");
    symlinkSync(join(dir, ".env"), join(dir, "notes.txt"));
    for (const [tool, input] of [
      ["Read", { file_path: join(dir, ".env") }],
      ["Read", { file_path: "notes.txt" }],
      ["Edit", { file_path: ".env" }],
      ["Write", { file_path: ".env" }],
      ["Read", { file_path: "~/.ssh/id_rsa" }],
      ["Grep", { pattern: "KEY", path: ".env" }],
      ["Grep", { pattern: "KEY", glob: ".env*" }],
    ] as const) {
      assert.equal(guardToolUse(tool, input, dir), SECRET_FILE_MESSAGE, `${tool} ${JSON.stringify(input)}`);
    }
    assert.equal(guardToolUse("Read", { file_path: join(dir, "app.ts") }, dir), null);
    assert.equal(guardToolUse("Grep", { pattern: "process.env", path: dir }, dir), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("commands that name a secret file are refused", () => {
  for (const c of ["cat .env", "cat './.env'", "source .env && npm start", "cat < .env", "git show HEAD:.env", "cp .e* /tmp", "head -1 ~/.ssh/id_rsa", "docker run --env-file=.env x", 'bash -c "cat .env.production"', "cat .e\\nv"]) {
    assert.equal(guardCommand(c), SECRET_FILE_MESSAGE, c);
  }
  for (const c of ["ls -la", "cat .env.example", "node -e 'console.log(process.env.HOME)'", "jq .data.key x.json", "git add . && git commit -m 'x'", "npm test 2>&1 | tail"]) {
    assert.equal(guardCommand(c), null, c);
  }
});

test("git can't be made to take in what the repo leaves out", () => {
  for (const c of ["git add -f .", "git add --force -A", "git add -fA", "git -C sub add -f config/", "git add . --force", "git add -f *", "git add -f", "git stage -f src", "cd a && git add -vf ."]) assert.equal(guardCommand(c), ADD_ALL_MESSAGE, c);
  for (const c of ["git add .", "git add -A", "git add -f dist/app.js", "git add src/f.ts", "git add -u"]) assert.equal(guardCommand(c), null, c);
  assert.equal(guardCommand("git add -f .env"), SECRET_FILE_MESSAGE);
});

test("ps can't be made to show what other programs were started with; every other list of programs is fine", () => {
  for (const c of ["ps eww", "ps auxe", "ps axeww | grep node", "ps -E", "ps -axEww -o command", "ps -p 12 -E", "/bin/ps -Eww", "cd x && ps eww", "sudo ps -E", "watch -n1 ps eww", "bash -c 'ps eww'", "echo $(ps -E)"]) assert.equal(guardCommand(c), OTHERS_VALUES_MESSAGE, c);
  for (const c of ["ps", "ps aux", "ps -ef", "ps -e", "ps -eo pid,etime", "ps aux | grep -E node", "ps -o pid,etime,command -p 1", "ps -U Eve", "docker ps", "docker ps -e", "echo ps here", "git log -E ps"]) assert.equal(guardCommand(c), null, c);
});

test("main and master are never pushed to; an unnamed branch has to be named", () => {
  for (const c of ["git push origin main", "git push origin HEAD:main", "git push -f origin +feat:refs/heads/master", "git -C /r push origin main", "cd x && git push origin main", "/usr/bin/git push origin 'main'", "git push --all", "git push --mirror origin", "git push origin :main", "git push origin feat main", 'bash -c "git push origin main"', "git push \\\n origin main", "gh pr merge 12 --squash", "git push origin Main", "git -c a=b push -u origin main 2>&1 | tail"]) {
    assert.equal(guardCommand(c), PUSH_MAIN_MESSAGE, c);
  }
  for (const c of ["git push", "git push origin", "git push -u origin HEAD", "git push origin $BRANCH", "git push origin 2>&1", "git push 2>&1"]) {
    assert.equal(guardCommand(c), PUSH_UNCLEAR_MESSAGE, c);
  }
  for (const c of ["git push origin feat/login", "git push -u origin fix-main-page 2>&1", "git push origin HEAD:feat", "git push origin main:feat", "git pull origin main", "git merge main", "git push origin --tags", "gh pr create --base main"]) {
    assert.equal(guardCommand(c), null, c);
  }
});

test("Claude can't change what it is allowed to do", () => {
  assert.equal(guardToolUse("Write", { file_path: "/r/.claude/settings.json" }, "/r"), SETTINGS_MESSAGE);
  assert.equal(guardToolUse("Edit", { file_path: ".claude/settings.local.json" }, "/r"), SETTINGS_MESSAGE);
  assert.equal(guardToolUse("Read", { file_path: "/r/.claude/settings.json" }, "/r"), null);
});
