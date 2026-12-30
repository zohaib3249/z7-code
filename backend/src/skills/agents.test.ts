import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { AppError } from "../lib/errors.ts";
import { skillsHome } from "../test/skillsHome.ts";
import { Agents, nameFrom } from "./agents.ts";
import { withHelper } from "./builtin.ts";
import type { Agent, AgentFields } from "./types.ts";

function setup(t: TestContext) {
  const home = skillsHome(t);
  return { ...home, agents: new Agents(home.places, home.changes) };
}
const file = (extra = "", body = "Do it well.") => `---\ndescription: Knows reports\n${extra}---\n\n${body}\n`;
const fields = (patch: Partial<AgentFields> = {}): AgentFields => ({ description: "Knows reports", instructions: "Do it.", uses: ["read"], helpers: [], model: null, context: [], never: [], ask: [], skills: [], stopForOk: null, ...patch });
const fieldsOf = ({ description, instructions, uses, helpers, model, context, never, ask, skills, stopForOk }: Agent): AgentFields => ({ description, instructions, uses, helpers, model, context, never, ask, skills, stopForOk });
const refused = (code: string, words: RegExp) => (e: unknown) => e instanceof AppError && e.code === code && words.test(e.message);

test("without a team repo or files only the built-in agents are there", (t) => {
  const { agents, project } = setup(t);
  const { agents: list, broken, note } = agents.list(project.id);
  assert.deepEqual(list.map((a) => a.title), ["Team", "Planner", "Coder", "Debugger", "Tester", "Reviewer", "UI designer", "Investigator", "Module writer", "Specialist", "Rule writer"]);
  assert.ok(list.every((a) => a.used));
  assert.deepEqual(list.filter((a) => !a.pick).map((a) => a.name), ["specialist", "rule-writer"]);
  assert.deepEqual([broken, note], [[], null]);
});

test("same name everywhere: the repo wins, then the team's page for this repo, then the team, then the built-in one", (t) => {
  const { agents, project, put, useTeam } = setup(t);
  put("shop/.git/config", '[remote "origin"]\n\turl = git@github.com:acme/Web-Shop.git\n');
  useTeam();
  const winner = () => agents.list(project.id).agents.filter((a) => a.name === "coder" && a.used).map((a) => a.place);
  assert.deepEqual(winner(), ["builtin"]);
  put("team/global/skills/agents/coder/agent.md", file());
  assert.deepEqual(winner(), ["team"]);
  put("team/repos/web-shop/agents/coder/agent.md", file());
  assert.deepEqual(winner(), ["teamRepo"]);
  put("shop/.code/agents/coder/agent.md", file());
  assert.deepEqual(winner(), ["repo"]);
  assert.equal(agents.list(project.id).agents.filter((a) => a.name === "coder").length, 4);
  assert.deepEqual(agents.list(null).agents.filter((a) => a.name === "coder" && a.used).map((a) => a.place), ["team"], "for every repo, a repo's own agents are not seen");
});

test("the real team rules repo's format is understood, also through a link", (t) => {
  const { agents, dir, settings, put } = setup(t);
  put("team/global/skills/agents/planner/agent.md", "---\nname: planner\ndescription: Turns a request into a short plan. Does not write code.\ntools: [Read, Grep, Glob, Bash]\nskills: [databricks-deploy, postgres]\nstop_for_ok: always, before anyone writes code\n---\n\nRead first.\n");
  symlinkSync(join(dir, "team"), join(dir, "link"));
  settings.update({ teamRepo: join(dir, "link") });
  const a = agents.get(null, { place: "team", name: "planner" });
  assert.deepEqual([a.uses, a.helpers, a.problems, a.model], [["read", "commands"], ["all"], [], null]);
  assert.deepEqual([a.skills, a.stopForOk], [["databricks-deploy", "postgres"], "always, before anyone writes code"]);
  assert.equal(a.description, "Turns a request into a short plan. Does not write code.");
});

test("a broken file is named with the reason and the others still work", (t) => {
  const { agents, project, put } = setup(t);
  put("shop/.code/agents/good/agent.md", file());
  put("shop/.code/agents/no-end/agent.md", "---\nname: x\ndescription: y\n\nHello");
  put("shop/.code/agents/no-text/agent.md", file("", " "));
  put("shop/.code/agents/no-description/agent.md", "Just text");
  put("shop/.code/agents/bad-line/agent.md", "---\ndescription: y\nwhat is this\n---\nHi");
  put("shop/.code/agents/bytes/agent.md", Buffer.from([0xff, 0xfe, 0x00, 0x41]));
  put("shop/.code/agents/Big Name/agent.md", file());
  put("shop/.code/agents/huge/agent.md", file("", "x".repeat(300_000)));
  mkdirSync(join(project.rootPath, ".code/agents/empty"));
  const { agents: list, broken } = agents.list(project.id);
  assert.ok(list.some((a) => a.name === "good" && a.used));
  const why = Object.fromEntries(broken.map((b) => [b.path.split("/").at(-2), b.why]));
  assert.deepEqual(Object.keys(why).sort(), ["Big Name", "bad-line", "bytes", "huge", "no-description", "no-end", "no-text"]);
  assert.match(why["no-end"]!, /never ends/);
  assert.match(why["bad-line"]!, /Line 3/);
  assert.match(why.bytes!, /UTF-8/);
  assert.match(why.huge!, /too long/);
  put("shop/.code/agents/bad-guard/agent.md", file("never: [be careful]\n"));
  assert.match(agents.list(project.id).broken.find((b) => b.path.includes("bad-guard"))!.why, /guardrail "be careful" can't be read/);
  assert.throws(() => agents.snapshot(project.id, "no-text"), refused("not_found", /can't be used.*says nothing/));
});

test("unknown tools and models are said, not guessed; no tools line means only reading", (t) => {
  const { agents, project, put } = setup(t);
  put("shop/.code/agents/a/agent.md", file("tools:\n  - Read\n  - Bash(git log:*)\n  - Teleport\nmodel: gpt-9\nalways_read: context/gone.md\n"));
  put("shop/.code/agents/b/agent.md", file());
  const a = agents.get(project.id, { place: "repo", name: "a" });
  assert.deepEqual([a.uses, a.model, a.problems.length], [["read", "commands"], null, 4]);
  assert.deepEqual(agents.get(project.id, { place: "repo", name: "b" }).uses, ["read"]);
});

test("every line at the top of the file counts or is named", (t) => {
  const { agents, project, put } = setup(t);
  put("shop/.code/agents/a/agent.md", file("name: other\ntools: [Read]\ncolor: red\nskills: [pg]\n"));
  const { problems, skills } = agents.get(project.id, { place: "repo", name: "a" });
  assert.deepEqual(skills, ["pg"]);
  assert.match(problems.join("|"), /"color" .*does nothing.*\|.*its name is "other"/);
});

test("save keeps lines we don't know, and what is saved reads back the same", async (t) => {
  const { agents, project, put, read, changes } = setup(t);
  put("shop/.code/agents/reports/agent.md", file("tools: [Read]\nskills: [postgres]\n# note\ncolor: red\nstop_for_ok: always, before a commit\n"));
  const told: string[] = [];
  changes.listen((w) => told.push(w));
  const ref = { place: "repo", name: "reports" } as const;
  const opened = agents.get(project.id, ref);
  const next = fields({ description: 'Totals: "never" break them', instructions: "Line one\n\n---\nLine two", skills: ["postgres"], stopForOk: "always, before a commit", uses: ["read", "change", "web"], helpers: ["tester", "all"], model: "opus", context: [{ name: "stack.md", always: true, text: "Use pnpm\n" }, { name: "more.md", always: false, text: "" }], never: ["change migrations/old", "run terraform *"], ask: ["use slack"] });
  const r = await agents.save(project.id, ref, next, opened.version);
  assert.ok(r.saved);
  assert.deepEqual(fieldsOf(r.agent), { ...next, context: [...next.context].reverse() });
  assert.match(read("shop/.code/agents/reports/agent.md"), /skills: \[postgres\]\n# note\ncolor: red\nstop_for_ok: always, before a commit/);
  assert.match(r.notes.join(), /not committed yet/);
  assert.deepEqual(told, ["agents"]);
  const without = await agents.save(project.id, ref, { ...next, context: [], helpers: [], model: null }, r.agent.version);
  assert.ok(without.saved);
  assert.equal(existsSync(join(project.rootPath, ".code/agents/reports/context/stack.md")), false);
  assert.doesNotMatch(read("shop/.code/agents/reports/agent.md"), /model|always_read/);
  assert.match(read("shop/.code/agents/reports/agent.md"), /helpers: \[\]/, "nobody was ticked, so it starts nobody");
});

test("changed on disk while it was open: nothing is written and the newer one comes back", async (t) => {
  const { agents, project, put, read } = setup(t);
  const ref = { place: "repo", name: "reports" } as const;
  put("shop/.code/agents/reports/agent.md", file());
  const { version } = agents.get(project.id, ref);
  put("shop/.code/agents/reports/agent.md", file("", "Theirs."));
  const r = await agents.save(project.id, ref, fields({ instructions: "Mine." }), version);
  assert.ok(!r.saved);
  assert.equal(r.theirs?.instructions, "Theirs.");
  assert.match(read("shop/.code/agents/reports/agent.md"), /Theirs/);
  rmSync(join(project.rootPath, ".code"), { recursive: true });
  assert.deepEqual(await agents.save(project.id, ref, fields(), version), { saved: false, theirs: null });
});

test("a new agent never replaces one; a built-in one is saved as a copy for every repo", async (t) => {
  const { agents, project, dir, useTeam } = setup(t);
  await agents.save(project.id, { place: "repo", name: "reports" }, fields(), null);
  await assert.rejects(agents.save(project.id, { place: "repo", name: "reports" }, fields(), null), refused("conflict", /already an agent called Reports/));
  const coder = agents.get(project.id, { place: "builtin", name: "coder" });
  const r = await agents.save(project.id, { place: "builtin", name: "coder" }, { ...fieldsOf(coder), instructions: "My way." }, coder.version);
  assert.ok(r.saved && r.agent.place === "computer");
  assert.ok(existsSync(join(dir, "data/agents/coder/agent.md")));
  const twice = await agents.save(project.id, { place: "builtin", name: "coder" }, fieldsOf(coder), coder.version);
  assert.ok(!twice.saved && twice.theirs?.instructions === "My way.");
  useTeam();
  const team = await agents.save(project.id, { place: "builtin", name: "tester" }, fields(), "builtin");
  assert.ok(team.saved && team.agent.place === "team");
  assert.ok(existsSync(join(dir, "team/global/skills/agents/tester/agent.md")));
});

test("names and links that would leave the folder are refused", async (t) => {
  const { agents, project, dir, put } = setup(t);
  for (const name of ["../x", "a/b", "..", "", "A", ".git", "x\0"]) await assert.rejects(agents.save(project.id, { place: "repo", name }, fields(), null), refused("bad_request", /name/), name);
  for (const name of ["../../x.md", "a/b.md", "x.txt", ".md", "con\0.md"]) await assert.rejects(agents.save(project.id, { place: "repo", name: "ok" }, fields({ context: [{ name, always: false, text: "" }] }), null), refused("bad_request", /can't be the name/), name);
  put("outside/agent.md", file());
  mkdirSync(join(dir, "shop/.code/agents"), { recursive: true });
  symlinkSync(join(dir, "outside"), join(dir, "shop/.code/agents/sneaky"));
  assert.match(agents.list(project.id).broken[0]!.why, /leave its folder/);
  await assert.rejects(agents.save(project.id, { place: "repo", name: "sneaky" }, fields(), "v"), refused("bad_request", /leave its folder/));
  await assert.rejects(agents.save(project.id, { place: "repo", name: "sneaky" }, fields(), null), refused("bad_request", /leave its folder/));
  assert.equal(existsSync(join(dir, "shop/.code/agents/ok")), false, "nothing half done");
});

test("what the page sends is checked", async (t) => {
  const { agents, project } = setup(t);
  const save = (patch: Record<string, unknown>) => agents.save(project.id, { place: "repo", name: "x" }, { ...fields(), ...patch }, null);
  await assert.rejects(save({ description: " " }), refused("bad_request", /what to use/));
  await assert.rejects(save({ instructions: "" }), refused("bad_request", /how this agent works/));
  await assert.rejects(save({ uses: ["everything"] }), refused("bad_request", /Reload/));
  await assert.rejects(save({ never: ["hm"] }), refused("bad_request", /guardrail "hm"/));
  await assert.rejects(save({ model: "gpt" }), refused("bad_request", /model from the list/));
  await assert.rejects(save({ model: "codex:two words" }), refused("bad_request", /model from the list/));
  await assert.rejects(save({ context: [{ name: "a.md", always: true, text: "" }, { name: "A.md", always: true, text: "" }] }), refused("bad_request", /same name/));
  await assert.rejects(agents.save(null, { place: "repo", name: "x" }, fields(), null), refused("not_found", /Pick a repo/));
});

test("a repo that is behind and a password in the text are said after saving", async (t) => {
  const { agents, project, dir } = setup(t);
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, stdio: "pipe" });
  rmSync(join(dir, "shop"), { recursive: true });
  mkdirSync(join(dir, "origin"));
  git(join(dir, "origin"), "init", "-q", "-b", "main");
  git(join(dir, "origin"), "commit", "-q", "--allow-empty", "-m", "one");
  git(dir, "clone", "-q", join(dir, "origin"), "shop");
  git(join(dir, "origin"), "commit", "-q", "--allow-empty", "-m", "two");
  git(join(dir, "shop"), "fetch", "-q");
  const r = await agents.save(project.id, { place: "repo", name: "x" }, fields({ instructions: "Log in with password = hunter22222" }), null);
  assert.ok(r.saved);
  assert.match(r.notes.join("\n"), /Line 1 of the instructions looks like it holds a password/);
  assert.match(r.notes.join("\n"), /1 change behind GitHub/);
});

test("a chat keeps the agent and helpers it started with; helpers have no helpers", (t) => {
  const { agents, project, put } = setup(t);
  put("shop/.code/agents/reports/agent.md", file("tools: [Read, Edit]\nhelpers: [tester, coder, reports, nobody]\n"));
  put("shop/.code/agents/reports/context/facts.md", "Totals round down.\n");
  const snap = agents.snapshot(project.id, "reports")!;
  rmSync(join(project.rootPath, ".code"), { recursive: true });
  assert.equal(snap.context[0]!.text, "Totals round down.\n");
  assert.deepEqual(snap.helpers.map((h) => [h.name, h.helpers]), [["coder", []], ["tester", []]]);
  assert.throws(() => agents.snapshot(project.id, "reports"), refused("not_found", /not there any more/));
  assert.deepEqual(agents.snapshot(project.id, "lead")!.helpers.map((h) => h.name), ["planner", "coder", "debugger", "tester", "reviewer", "ui-designer", "investigator", "module-writer", "specialist"]);
});

test("remove takes only the agent's own files, and not a changed one", (t) => {
  const { agents, project, put, dir } = setup(t);
  put("shop/.code/agents/a/agent.md", file());
  put("shop/.code/agents/a/context/x.md", "x");
  put("shop/.code/agents/a/notes.pdf", "keep");
  const ref = { place: "repo", name: "a" } as const;
  assert.equal(agents.remove(project.id, ref, "old").removed, false);
  assert.equal(agents.remove(project.id, ref, agents.get(project.id, ref).version).removed, true);
  assert.deepEqual([existsSync(join(dir, "shop/.code/agents/a/agent.md")), existsSync(join(dir, "shop/.code/agents/a/context")), existsSync(join(dir, "shop/.code/agents/a/notes.pdf"))], [false, false, true]);
  assert.throws(() => agents.remove(project.id, { place: "builtin", name: "coder" }, "builtin"), refused("bad_request", /comes with/));
});

test("the team repo is set but gone: said, and the rest works", (t) => {
  const { agents, project, useTeam, dir } = setup(t);
  useTeam();
  rmSync(join(dir, "team"), { recursive: true });
  const { agents: list, note } = agents.list(project.id);
  assert.equal(list.length, 11);
  assert.match(note!, /not at .* any more/);
});

test("names from titles", () => {
  assert.equal(nameFrom("Report expert"), "report-expert");
  assert.equal(nameFrom("  Café & Bar!! "), "cafe-bar");
  assert.equal(nameFrom("日本"), "");
});

test("every agent file in the team's real rules repo can be used, if it is on this computer", { skip: !existsSync(new URL("../../../team-skills/global", import.meta.url)) }, (t) => {
  const { agents, settings, dir } = setup(t);
  cpSync(new URL("../../../team-skills/global", import.meta.url), join(dir, "copy/global"), { recursive: true });
  settings.update({ teamRepo: join(dir, "copy") });
  const { agents: list, broken } = agents.list(null);
  assert.deepEqual(broken, []);
  assert.ok(list.filter((a) => a.place === "team").length >= 5);
  for (const a of list) assert.deepEqual(agents.get(null, a).problems, [], a.name);
});

test("a file that says it has no helpers still says so after it is saved in the app", async (t) => {
  const { agents, project, put } = setup(t);
  const top = "---\nname: alone\ndescription: Works alone.\ntools: [Read]\n";
  for (const [line, alone] of [["helpers: none\n", true], ["helpers: []\n", true], ["", false]] as const) {
    put("shop/.code/agents/alone/agent.md", `${top}${line}---\n\nWork.\n`);
    const ref = { place: "repo", name: "alone" } as const;
    const a = agents.get(project.id, ref);
    await agents.save(project.id, ref, { ...a, instructions: "Work well." }, a.version);
    const saved = agents.get(project.id, ref);
    assert.deepEqual([saved.instructions, saved.helpers, saved.alone ?? false], ["Work well.", alone ? [] : ["all"], alone]);
    assert.equal(agents.snapshot(project.id, "alone").alone ?? false, alone);
  }
});

test("whom a helper may start: everybody in the chat but itself, unless its file says whom", (t) => {
  const { agents, project, put, useTeam } = setup(t);
  put("shop/.git/config", '[remote "origin"]\n\turl = git@github.com:acme/shop.git\n');
  useTeam();
  put("team/repos/shop/agents/guide/agent.md", file());
  const of = (name: string) => Object.fromEntries(withHelper(agents.snapshot(project.id, name)).helpers.map((h) => [h.name, h.starts ?? []]));
  const lead = of("lead");
  const all = ["planner", "coder", "debugger", "tester", "reviewer", "ui-designer", "investigator", "module-writer", "specialist", "guide", "helper"];
  const but = (...names: string[]) => all.filter((n) => !names.includes(n));
  for (const name of all) assert.deepEqual(lead[name], name === "helper" ? [] : but(name), name);
  assert.deepEqual(of("coder").tester, but("coder", "tester"), "whoever leads");
  put("team/global/skills/agents/coder/agent.md", file("tools: [Read, Edit, Bash]\n"));
  assert.deepEqual(of("lead").coder!.toSorted(), but("coder").sort(), "the team's own coder that says nothing about helpers");
  put("team/global/skills/agents/coder/agent.md", file("helpers: [coder, reviewer, not-there]\n"));
  assert.deepEqual(of("lead").coder, ["reviewer", "helper"]);
  put("team/global/skills/agents/coder/agent.md", file("helpers: none\n"));
  assert.deepEqual([of("lead").coder, of("coder")], [[], {}], "none stays none");
});

test("the team's own coder keeps its words and gets what the built-in one knows; a page of the same name stays theirs", (t) => {
  const { agents, project, put, useTeam } = setup(t);
  useTeam();
  put("team/global/skills/agents/coder/agent.md", "---\nname: coder\ndescription: Ours.\ntools: [Read, Edit]\n---\n\nOur way.\n");
  put("team/global/skills/agents/coder/context/traps.md", "Our traps");
  const coder = agents.snapshot(project.id, "lead")!.helpers.find((h) => h.name === "coder")!;
  assert.equal(coder.instructions.trim(), "Our way.");
  assert.deepEqual(coder.context.map((c) => c.name), ["traps.md", "fit-in.md", "prove.md"]);
  assert.equal(coder.context[0]!.text, "Our traps");
  assert.deepEqual(agents.get(project.id, { place: "team", name: "coder" }).context.map((c) => c.name), ["traps.md"], "the file itself stays as it is");
});
