// A repo that is on this computer twice: chats get their setup from the folder where the user really set it up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatStore } from "../chats/store.ts";
import type { Project } from "../chats/types.ts";
import { parseRemote } from "../git/remote.ts";
import { runGit } from "../test/fakeGitHub.ts";
import { readFileSync } from "node:fs";
import { isInSameRepo, SetupFrom } from "./setupFrom.ts";

test("finds the other folder with the same repo and says what is in it; another repo, a chat's copy and its own folder are refused", async (t) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "z7-setup-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const clone = (path: string, name: string, how = "git@github.com:") => {
    const at = join(home, path);
    mkdirSync(at, { recursive: true });
    runGit(at, "init", "-q", "-b", "main");
    runGit(at, "remote", "add", "origin", `${how}me/${name}.git`);
    writeFileSync(join(at, ".gitignore"), ".env\nnode_modules\n.vscode\n");
    return at;
  };
  const own = clone("Work/shop", "shop", "https://github.com/");
  const bare = clone("old/shop", "shop");
  const full = clone("code/me/store", "shop");
  const beside = clone("code/me/other", "other");
  const copy = clone("copies/shop", "shop");
  clone("Library/shop", "shop");
  mkdirSync(join(full, ".vscode"));
  mkdirSync(join(full, "node_modules"));
  writeFileSync(join(full, ".env"), "SECRET=never-shown");
  writeFileSync(join(full, ".vscode/launch.json"), "{}");
  let project = { id: "p", title: "shop", rootPath: own, setupFrom: null } as unknown as Project;
  const brought: [readonly string[], string][] = [];
  const setup = new SetupFrom({
    store: { getProject: (id: string) => (id === "p" ? project : null), setSetupFrom: (_: string, path: string | null) => (project = { ...project, setupFrom: path }) } as unknown as ChatStore,
    changes: { tell: () => {} } as never,
    packages: { bringAll: async (from, to) => (brought.push([from, to]), []) },
    nameAt: async (folder) => parseRemote(/url = (.+)/.exec(readFileSync(join(folder, ".git/config"), "utf8"))![1]!, ["github.com"]),
    copiesOf: () => [copy],
    home,
  });
  const seen = await setup.look("p");
  assert.deepEqual(seen, { own: { path: own, has: [] }, from: null, found: [{ path: full, has: [".env", "Node packages", "VS Code launch file"] }, { path: bare, has: [] }] });
  assert.ok(!JSON.stringify(seen).includes("never-shown"));
  // A link of a copy may lead to the same file of the same repo, nowhere else.
  assert.deepEqual([[join(full, ".env"), ".env"], [join(full, "be/.env"), "be/.env"], [join(beside, ".env"), ".env"], [join(full, "other"), ".env"], [join(home, ".aws/credentials"), ".env"]].map(([file, rel]) => isInSameRepo(file!, rel!, own)), [true, true, false, false, false]);
  await assert.rejects(setup.set("p", own), /own folder, which is used already/);
  await assert.rejects(setup.set("p", copy), /belongs to a chat/);
  await assert.rejects(setup.set("p", beside), /not the same repo as shop/);
  await setup.set("p", full);
  assert.deepEqual([project.setupFrom, brought], [full, [[[own, full], copy]]], "copies that are there get it at once");
  await setup.set("p", null);
  assert.deepEqual([project.setupFrom, brought.length], [null, 1]);
});
