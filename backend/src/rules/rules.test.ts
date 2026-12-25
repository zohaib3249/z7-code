import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { AppError } from "../lib/errors.ts";
import { createTeam } from "../team.ts";
import { seedThread } from "../test/fixtures.ts";
import { skillsHome } from "../test/skillsHome.ts";
import { MAX_ALWAYS, ruleMatches, Rules } from "./rules.ts";
import type { RuleFields, RuleFile } from "./types.ts";

function setup(t: TestContext) {
  const home = skillsHome(t);
  return { ...home, rules: new Rules(home.places, home.changes) };
}
const refused = (code: string, words: RegExp) => (e: unknown) => e instanceof AppError && e.code === code && words.test(e.message);
const fields = (patch: Partial<RuleFields> = {}): RuleFields => ({ when: "always", files: [], about: null, text: "Be brief.\n", ...patch });
const fieldsOf = ({ when, files, about, text }: RuleFile): RuleFields => ({ when, files, about, text });

test("finds the files of every place, the most general first, and when each is read", (t) => {
  const { rules, project, put, useTeam } = setup(t);
  put("data/rules/mine.md", "Mine");
  put("team/global/rules/git.md", "Git");
  for (const f of ["rules", "overview", "arch"]) put(`team/repos/web-shop/${f}.md`, f);
  put("shop/.git/config", '[remote "origin"]\n\turl = https://github.com/acme/web-shop\n');
  for (const f of ["code", "rules/ui", "rules/tests", "rules/names", "docs/api"]) put(`shop/.code/${f}.md`, f);
  put("shop/.code/docs/reports.md", "---\nabout: reports\n---\nTotals");
  put("shop/.code/rules/db.md", "---\nfiles: [migrations/**]\n---\nNever edit old ones");
  put("shop/.code/rules/notes.txt", "no");
  put("shop/CLAUDE.md", "Hi");
  put("shop/.claude/rules/api.md", '---\npaths: ["src/api/**"]\n---\nHi');
  useTeam();
  assert.deepEqual(rules.list(project.id).rules.map((r) => [r.place, r.path, r.when, ...(r.about ? [r.about] : [])]), [
    ["computer", "mine.md", "always"],
    ["team", "git.md", "always"],
    ["teamRepo", "arch.md", "needed"],
    ["teamRepo", "overview.md", "needed"],
    ["teamRepo", "rules.md", "always"],
    ["repo", "code.md", "always"],
    ["repo", "rules/db.md", "files"],
    ["repo", "rules/names.md", "always"],
    ["repo", "rules/tests.md", "tests"],
    ["repo", "rules/ui.md", "ui"],
    ["repo", "docs/api.md", "needed"],
    ["repo", "docs/reports.md", "needed", "reports"],
    ["also", "CLAUDE.md", "always"],
    ["also", ".claude/rules/api.md", "files"],
  ]);
  assert.equal(rules.count(project.id), 10, "without the pages that only explain");
  assert.equal(rules.count(null), 2);
  assert.equal(rules.list(null).everyRepo, "team");
});

test("saving: only what changed is written, a plain file stays plain, unknown lines stay", async (t) => {
  const { rules, project, put, read } = setup(t);
  const save = (path: string, f: RuleFields, version: string | null) => rules.save(project.id, { place: "repo", path }, f, version);
  const made = await save("rules/ui.md", fields({ when: "ui" }), null);
  assert.ok(made.saved);
  assert.equal(read("shop/.code/rules/ui.md"), "Be brief.\n");
  assert.match(made.notes.join(), /not committed yet/);
  const again = await save("rules/ui.md", fields({ when: "files", files: ["src/a/**", "*.sql"] }), made.rule.version);
  assert.ok(again.saved);
  assert.deepEqual(fieldsOf(again.rule), fields({ when: "files", files: ["src/a/**", "*.sql"] }));
  put("shop/.code/docs/a.md", "---\nowner: Jane\nabout: reports\n---\nText\n");
  const a = rules.get(project.id, { place: "repo", path: "docs/a.md" });
  await save("docs/a.md", { ...fieldsOf(a), when: "always" }, a.version);
  assert.equal(read("shop/.code/docs/a.md"), "---\nowner: Jane\nread: always\n---\n\nText\n");
  const b = rules.get(project.id, { place: "repo", path: "docs/a.md" });
  assert.equal(b.when, "always");
});

test("changed meanwhile: nothing is written and both are there to compare", async (t) => {
  const { rules, project, put, read } = setup(t);
  put("shop/.code/code.md", "One");
  const ref = { place: "repo", path: "code.md" } as const;
  const opened = rules.get(project.id, ref);
  put("shop/.code/code.md", "Two");
  const saved = await rules.save(project.id, ref, fields({ text: "Mine" }), opened.version);
  assert.ok(!saved.saved && saved.theirs?.text === "Two");
  assert.deepEqual(rules.remove(project.id, ref, opened.version).removed, false);
  assert.equal(read("shop/.code/code.md"), "Two");
  await assert.rejects(rules.save(project.id, ref, fields(), null), refused("conflict", /already a file called code\.md/));
  assert.equal(rules.remove(project.id, ref, rules.get(project.id, ref).version).removed, true);
  assert.deepEqual(await rules.save(project.id, ref, fields(), opened.version), { saved: false, theirs: null });
  put("shop/.code/code.md", Buffer.from([0xff, 0xfe, 0x00]));
  await assert.rejects(rules.save(project.id, ref, fields(), opened.version), refused("conflict", /nothing was saved.*UTF-8/));
});

test("files that can't be used are named with the reason, and are not given", (t) => {
  const { rules, project, dir, put } = setup(t);
  put("shop/.code/rules/latin.md", Buffer.from("Grüße", "latin1"));
  put("shop/.code/rules/huge.md", "x".repeat(200_001));
  put("shop/.code/rules/nofiles.md", "---\nread: files\n---\nHi");
  put("shop/.code/rules/noend.md", "---\nread: always\nHi");
  put("secret/key.md", "NOT-OURS");
  symlinkSync(join(dir, "secret/key.md"), join(dir, "shop/.code/rules/link.md"));
  put("shop/.code/rules/ok.md", "---\nread: sometimes\n---\nFine");
  const why = Object.fromEntries(rules.list(project.id).rules.map((r) => [r.path, r.broken]));
  assert.match(why["rules/latin.md"]!, /UTF-8/);
  assert.match(why["rules/huge.md"]!, /too long/);
  assert.match(why["rules/nofiles.md"]!, /not which files/);
  assert.match(why["rules/noend.md"]!, /never ends/);
  assert.match(why["rules/link.md"]!, /leave its folder/);
  assert.equal(why["rules/ok.md"], null);
  assert.match(rules.get(project.id, { place: "repo", path: "rules/ok.md" }).problems.join(), /"read: sometimes"/);
  assert.equal(rules.forAgents(project.id).text.includes("NOT-OURS"), false);
  assert.throws(() => rules.get(project.id, { place: "repo", path: "rules/latin.md" }), refused("conflict", /UTF-8/));
});

test("names that would leave the folder, bad values and Claude's own files are refused", async (t) => {
  const { rules, project, put, dir } = setup(t);
  const save = (path: string, f: unknown = fields(), place: "repo" | "team" | "also" = "repo") => rules.save(project.id, { place, path }, f, null);
  for (const path of ["../x.md", "rules/../../x.md", "/x.md", "other/x.md", "rules/a/b.md"]) await assert.rejects(save(path), refused("bad_request", /./), path);
  await assert.rejects(save("rules/.md"), refused("bad_request", /letters, numbers/));
  await assert.rejects(save("rules/a.md", fields({ text: " " })), refused("bad_request", /at least one rule/));
  await assert.rejects(save("rules/a.md", fields({ when: "files" })), refused("bad_request", /which files/));
  await assert.rejects(save("rules/a.md", { when: "never" }), refused("bad_request", /Reload/));
  await assert.rejects(save("a.md", fields(), "team"), refused("not_found", /skills repo/));
  put("shop/CLAUDE.md", "Hi");
  await assert.rejects(save("CLAUDE.md", fields(), "also"), refused("bad_request", /your editor/));
  symlinkSync(join(dir, "data"), join(dir, "shop/.code"));
  await assert.rejects(save("code.md"), refused("bad_request", /leave its folder/));
  assert.equal(existsSync(join(dir, "data/code.md")), false);
});

test("a password in a rule: warned when saving and when opening", async (t) => {
  const { rules, project } = setup(t);
  const key = "ghp_" + "a1B2c3D4e5".repeat(4);
  const saved = await rules.save(project.id, { place: "repo", path: "code.md" }, fields({ text: `Use this\n${key}\n` }), null);
  assert.ok(saved.saved);
  assert.match(saved.notes[0]!, /Line 2 .*password or key/);
  assert.match(saved.rule.problems.join(), /password or key/);
});

test("which files count as UI, tests and named ones", () => {
  const files = (...f: string[]) => ({ when: "files" as const, files: f });
  const is = (r: Parameters<typeof ruleMatches>[0], p: string) => ruleMatches(r, p);
  const ui = { when: "ui" as const, files: [] };
  const tests = { when: "tests" as const, files: [] };
  assert.deepEqual(["src/a.tsx", "a.css", "src/a.ts", "src/a.test.tsx"].map((p) => is(ui, p)), [true, true, false, false]);
  assert.deepEqual(["src/a.test.ts", "tests/x.py", "test_a.py", "a/test_b.py", "x_test.go", "src/latest.ts", "contest/a.ts"].map((p) => is(tests, p)), [true, true, true, true, true, false, false]);
  assert.deepEqual(["db/a.sql", "a.sql", "a.sqlx"].map((p) => is(files("*.sql"), p)), [true, true, false]);
  assert.deepEqual(["migrations/a", "migrations/a/b", "x/migrations/a"].map((p) => is(files("migrations/**"), p)), [true, true, false]);
  assert.deepEqual(["src/api/x/y.ts", "src/apis"].map((p) => is(files("src/api/"), p)), [true, false]);
});

test("agents get each rule when the page says so", (t) => {
  const { db, store, project, dir, put, settings } = setup(t);
  const team = createTeam({ db, store, dataDir: join(dir, "data") });
  void settings;
  put("data/rules/git.md", "GLOBAL-GIT");
  put("shop/.code/code.md", "REPO-CODE");
  put("shop/.code/rules/ui.md", "USE-BUTTON");
  put("shop/.code/docs/api.md", "API-TEXT");
  const thread = seedThread(store, { projectId: project.id });
  const skills = team.skillsFor(thread);
  const at = (w: string) => skills.instructions.indexOf(w);
  assert.ok(at("GLOBAL-GIT") >= 0 && at("GLOBAL-GIT") < at("REPO-CODE"));
  assert.match(skills.instructions, /only for this repo[^\n]*wins over what is for every repo[\s\S]*## For every repo\n[\s\S]*GLOBAL-GIT[\s\S]*## Only for this repo, shop\n[\s\S]*REPO-CODE/, "which is which, and which wins");
  assert.equal(at("USE-BUTTON"), -1);
  assert.equal(at("API-TEXT"), -1);
  assert.match(skills.instructions, /before you change such files:\n- .*rules\/ui\.md: UI files/);
  assert.match(skills.instructions, /## Pages in .*\.code\/docs\n.*read them whole:\n- api\.md: API/);
  assert.deepEqual(skills.readFolders.filter((f) => !f.includes("/agent-copies/")), [join(dir, "shop/.code")]);

  const change = (file: string, helperId?: string) => {
    const opts = { threadId: thread.id, skills, model: { model: "opus" } } as unknown as Parameters<typeof team.check>[0];
    return team.check(opts, { tool: "Edit", input: { file_path: join(dir, "shop", file) }, cwd: join(dir, "shop"), helper: helperId ? "coder" : null, ...(helperId ? { helperId } : {}) }) as { decision: string; reason?: string };
  };
  assert.equal(change("a.ts").decision, "allow");
  const first = change("a.tsx");
  assert.equal(first.decision, "block");
  assert.match(first.reason!, /Not changed yet[\s\S]*USE-BUTTON[\s\S]*call the tool again/);
});

test("a chat in its own copy of the repo gets the rules for the files there, not for files elsewhere", (t) => {
  const { store, project, dir, put, rules } = setup(t);
  put("shop/.code/rules/ui.md", "USE-BUTTON");
  void store;
  assert.equal(rules.forFiles(project.id, join(dir, "copy"), [join(dir, "copy/a.tsx")]).length, 1);
  assert.equal(rules.forFiles(project.id, join(dir, "copy"), [join(dir, "elsewhere/a.tsx")]).length, 0);
});

test("too long to be in view: named, with the word to read it first; the most specific ones keep their place", (t) => {
  const { rules, project, put } = setup(t);
  put("shop/.code/code.md", "y".repeat(MAX_ALWAYS + 1));
  for (const n of ["a", "b", "c"]) put(`data/rules/${n}.md`, n.repeat(39_000));
  const row = (path: string) => rules.list(project.id).rules.find((r) => r.path === path)!.tooLong;
  assert.deepEqual([row("code.md"), row("a.md"), row("b.md"), row("c.md")], [true, true, false, false]);
  const { text } = rules.forAgents(project.id);
  assert.match(text, /before you start:\n- .*a\.md: A\n- .*code\.md: Code/);
  assert.ok(text.length < 110_000);
});
