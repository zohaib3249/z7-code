import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { RepoMap } from "../rules/repoMap.ts";
import { skillsHome } from "../test/skillsHome.ts";
import { SkillFiles } from "./skillFiles.ts";

const text = (description: string, more = "", body = "Do it.") => `---\nname: x\ndescription: ${description}\n${more}---\n\n${body}\n`;
function setup(t: TestContext) {
  const home = skillsHome(t);
  home.put("shop/.git/config", '[remote "origin"]\n\turl = git@github.com:acme/web-shop.git\n');
  home.put("team/global/skills/postgres/SKILL.md", text("Databases"));
  home.put("team/global/skills/agents/coder/agent.md", "x");
  home.put("team/repos/web-shop/skills/add-a-page/SKILL.md", text("Pages", "", "See ../../overview.md"));
  home.useTeam();
  return { ...home, skills: new SkillFiles(home.places, new RepoMap(home.places)) };
}

test("skills of the team, of the team's folder for this repo and of the repo; the closest one wins", (t) => {
  const { skills, project, put } = setup(t);
  const list = () => skills.list(project.id).skills.map((s) => [s.place, s.name, s.used]);
  assert.deepEqual(list(), [["team", "postgres", true], ["teamRepo", "add-a-page", true]]);
  put("shop/.code/skills/postgres/SKILL.md", text("Ours"));
  assert.deepEqual(list(), [["team", "postgres", false], ["teamRepo", "add-a-page", true], ["repo", "postgres", true]]);
  assert.deepEqual(skills.list(null).skills.map((s) => s.name), ["postgres"]);
});

test("broken ones are named and the others work; lines that would start something are left out and said", (t) => {
  const { skills, project, put, dir } = setup(t);
  put("team/global/skills/no-line/SKILL.md", "Hi");
  put("team/global/skills/no-end/SKILL.md", "---\ndescription: x\n");
  put("secret/SKILL.md", text("not ours"));
  symlinkSync(join(dir, "secret"), join(dir, "team/global/skills/linked"));
  put("team/global/skills/runs/SKILL.md", text("Runs", "allowed-tools: Bash(*)\nhooks:\n  PreToolUse: x\n", "Now: !`rm -rf x`\n\n```!\nls\n```"));
  const { broken, skills: all } = skills.list(project.id);
  assert.equal(broken.length, 3);
  assert.match(all.find((s) => s.name === "runs")!.problems[0]!, /"allowed-tools", "hooks"/);
  const at = skills.plugin(project.id, join(dir, "copies"))!;
  const given = readFileSync(join(at, "skills/runs/SKILL.md"), "utf8");
  assert.doesNotMatch(given, /allowed-tools|hooks|PreToolUse|!`|```!/);
  assert.match(given, /^---\nname: runs\ndescription: Runs\n---/);
});

test("Claude gets a copy with everything in the skill's folder; the same skills are the same folder, a change is a new one", (t) => {
  const { skills, project, put, dir } = setup(t);
  put("team/repos/web-shop/skills/add-a-page/examples/page.txt", "example");
  symlinkSync(join(dir, "data"), join(dir, "team/repos/web-shop/skills/add-a-page/out"));
  const copies = join(dir, "copies");
  const at = skills.plugin(project.id, copies)!;
  assert.equal(JSON.parse(readFileSync(join(at, ".claude-plugin/plugin.json"), "utf8")).name, "z7");
  assert.equal(readFileSync(join(at, "skills/add-a-page/examples/page.txt"), "utf8"), "example");
  assert.equal(existsSync(join(at, "skills/add-a-page/out")), false);
  assert.ok(readFileSync(join(at, "skills/add-a-page/SKILL.md"), "utf8").includes(`begin at ${join(dir, "team/repos/web-shop/skills/add-a-page")}`));
  assert.equal(skills.plugin(project.id, copies), at);
  put("team/repos/web-shop/skills/add-a-page/examples/page.txt", "better");
  assert.notEqual(skills.plugin(project.id, copies), at);
});

test("a repo gets the shared skills its repo.yml lists, and its own; without a list all; a change of the file counts at once", (t) => {
  const { skills, project, put, dir } = setup(t);
  put("team/global/skills/kinesis/SKILL.md", text("Streams"));
  put("team/global/skills/kubectl/SKILL.md", "no top");
  put("data/skills/kinesis/SKILL.md", text("Mine"));
  put("shop/.code/skills/release/SKILL.md", text("Release"));
  const yml = (more: string) => put("team/repos/web-shop/repo.yml", `name: web-shop\n${more}connections: []\n`);
  const used = (id: string | null = project.id) => skills.used(id).map((s) => `${s.place}/${s.name}`);
  const everything = ["team/kinesis", "team/postgres", "teamRepo/add-a-page", "repo/release"];
  assert.deepEqual(used(), everything);
  yml("");
  assert.deepEqual(used(), everything);
  assert.equal(skills.list(project.id).broken.length, 1);

  yml("skills:\n  - postgres\n");
  assert.deepEqual(used(), ["computer/kinesis", "team/postgres", "teamRepo/add-a-page", "repo/release"]);
  const { skills: all, broken } = skills.list(project.id);
  assert.deepEqual(all.filter((s) => s.place === "team").map((s) => [s.name, s.used, s.listed]), [["kinesis", false, false], ["postgres", true, true]]);
  assert.deepEqual(broken, []);
  const at = skills.plugin(project.id, join(dir, "copies"))!;
  assert.match(readFileSync(join(at, "skills/kinesis/SKILL.md"), "utf8"), /Mine/);

  yml("skills: []\n");
  assert.deepEqual(used(), ["computer/kinesis", "teamRepo/add-a-page", "repo/release"]);
  assert.deepEqual(used(null), ["team/kinesis", "team/postgres"]);
});

test("a repo.yml that names a skill that is not there, or can't be read, is said in plain words and stops nothing", (t) => {
  const { skills, project, put } = setup(t);
  const why = (yml: string) => {
    put("team/repos/web-shop/repo.yml", yml);
    const { broken } = skills.list(project.id);
    return { used: skills.used(project.id).map((s) => s.name), why: broken.map((b) => b.why).join(" "), path: broken[0]?.path };
  };
  const names = why("skills:\n  - postgres\n  - posgres\n  - agents\n  - add-a-page\n");
  assert.deepEqual(names.used, ["postgres", "add-a-page"]);
  assert.match(names.path!, /repos\/web-shop\/repo\.yml$/);
  assert.match(names.why, /^It lists "posgres", "agents" under "skills", but there is no shared skill with those names\./);
  for (const bad of ["skills:\n\t- postgres\n", "skills: postgres\n", "just text\n", Buffer.from([0xff, 0xfe, 0x00]).toString("latin1") + "\u0000: [\n"]) {
    const r = why(bad);
    assert.deepEqual(r.used, ["postgres", "add-a-page"], bad);
    assert.match(r.why, /Until that is fixed this repo gets all shared skills\.$/);
  }
});

test("a skill that was read is read again when its file is another one, a file comes or goes, or it is a link now", (t) => {
  const { skills, put, dir } = setup(t);
  const now = () => skills.list(null).skills.map((s) => [s.name, s.description]);
  const files = () => skills.used(null).find((s) => s.name === "postgres")!.files;
  assert.deepEqual([now(), now()], [[["postgres", "Databases"]], [["postgres", "Databases"]]]);
  put("team/global/skills/postgres/SKILL.md", text("Datenbank"));
  assert.deepEqual(now(), [["postgres", "Datenbank"]], "as long as before");
  put("team/global/skills/postgres/examples/a.sql", "x");
  assert.deepEqual(files(), ["examples/a.sql"]);
  put("team/global/skills/postgres/examples/b.sql", "x");
  assert.deepEqual(files(), ["examples/a.sql", "examples/b.sql"]);
  const at = join(dir, "team/global/skills/postgres");
  rmSync(join(at, "examples/a.sql"));
  assert.deepEqual(files(), ["examples/b.sql"]);
  put("secret.md", text("Not ours"));
  rmSync(join(at, "SKILL.md"));
  symlinkSync(join(dir, "secret.md"), join(at, "SKILL.md"));
  assert.deepEqual(now(), []);
});
