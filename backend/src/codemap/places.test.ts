import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { rulesHome } from "../test/rulesRepo.ts";

test("a chat sees the map of its own folder first, then every other worktree with who works there", async (t) => {
  const h = rulesHome(t);
  t.after(() => h.team.codeMap.stop());
  const root = h.project.rootPath;
  mkdirSync(root, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: root, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  writeFileSync(join(root, "a.py"), "def a(): pass\n");
  git("add", ".");
  git("commit", "-qm", "first");
  const [one, two] = [join(h.dir, "tree-one"), join(h.dir, "tree-two")];
  git("worktree", "add", "-q", one, "-b", "one");
  git("worktree", "add", "-q", two, "-b", "two");
  const chat = (path: string, title: string) => h.store.createThread({ projectId: h.project.id, model: "m", runtimeMode: "approval-required", workspaceKind: "existing", worktreePath: path, title }).id;
  const [mine] = [chat(one, "Mine"), chat(two, "Other")];
  const places = (await h.team.codeFolders.places(mine!)).map((p) => [p.branch, p.here, p.main, p.chats.join(), p.threadId === mine]);
  assert.deepEqual(places, [["one", true, false, "", true], ["main", false, true, "", false], ["two", false, false, "Other", false]]);
  await assert.rejects(h.team.codeFolders.places("nope"), /not there any more/);
});
