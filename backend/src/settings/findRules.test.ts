import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { Changes } from "../lib/changes.ts";
import { findRules, lookAt } from "./findRules.ts";
import { SettingsStore } from "./store.ts";

function home(t: { after: (fn: () => void) => void }) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "find-rules-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const make = (...path: string[]) => {
    mkdirSync(join(dir, ...path), { recursive: true });
    return join(dir, ...path);
  };
  const rules = (...path: string[]) => {
    make(...path, "team-skills", "global");
    make(...path, "team-skills", "repos");
    return join(dir, ...path, "team-skills");
  };
  return { dir, make, rules };
}

test("the team's rules are found beside the app, in the working folder, and beside a repo", (t) => {
  const h = home(t);
  const app = h.make("mine", "z7-code");
  const none = { workingFolder: null, repos: [], app: `${app}/` };
  assert.equal(findRules(none), null);
  const byRepo = h.rules("code");
  assert.equal(findRules({ ...none, repos: [h.make("code", "shop")] }), byRepo);
  const byWork = h.rules("Work");
  assert.equal(findRules({ ...none, workingFolder: join(h.dir, "Work"), repos: [join(h.dir, "code", "shop")] }), byWork);
  const beside = h.rules("mine");
  assert.equal(findRules(none), beside);
});

test("a link to them gives the real folder; a folder that only has the name is left alone", (t) => {
  const h = home(t);
  const app = h.make("app");
  h.make("team-skills");
  assert.equal(findRules({ workingFolder: null, repos: [], app }), null);
  const real = h.rules("elsewhere");
  symlinkSync(real, join(app, "team-skills"));
  assert.equal(findRules({ workingFolder: null, repos: [], app }), real);
});

test("what the user said wins, also when they said none", (t) => {
  const h = home(t);
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL)");
  const settings = new SettingsStore(db, new Changes(), h.dir);
  const found = h.rules("a");
  settings.lookForTeamRepo(() => found);
  assert.equal(settings.get().teamRepo, found);
  settings.update({ teamRepo: null });
  assert.equal(settings.get().teamRepo, null);
  const own = h.rules("b");
  settings.update({ teamRepo: own });
  assert.equal(settings.get().teamRepo, own);
});

test("what a folder holds is counted, and what a skills repo needs and it lacks is named", (t) => {
  const h = home(t);
  const file = (...path: string[]) => {
    h.make(...path.slice(0, -1));
    writeFileSync(join(h.dir, ...path), "x");
  };
  file("s", "global", "rules", "a.md");
  file("s", "global", "skills", "deploy", "SKILL.md");
  file("s", "global", "skills", "agents", "coder", "agent.md");
  const { missing, usable } = lookAt(join(h.dir, "s"));
  assert.deepEqual([missing, usable], [["repos"], true]);
  file("s", "repos", "shop", "repo.yml");
  file("s", "repos", "shop", "agents", "seller", "agent.md");
  h.make("s", "repos", "empty");
  const { path: _, ...all } = lookAt(join(h.dir, "s"));
  assert.deepEqual(all, { name: "s", there: true, usable: true, missing: [], repos: 2, mapped: 1, skills: 1, agents: 2, rules: 1 });
  assert.equal(lookAt(h.make("other")).usable, false);
  assert.equal(lookAt(join(h.dir, "gone")).there, false);
});
