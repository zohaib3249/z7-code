import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { RULES_REPO, rulesHome as setup } from "../test/rulesRepo.ts";
import { notHere } from "../../../shared/notHere.ts";
import type { Given, GivenItem } from "./types.ts";

const titles = (g: Given, kind: GivenItem["kind"]) => g.items.filter((i) => i.kind === kind && i.warning === null).map((i) => i.title);

test("a chat in demo-rewards is told its rules, pages, skills, helpers and connected repos, and the list says the same", (t) => {
  // Another folder name: what counts is the name on GitHub.
  const { team, start, project, dir } = setup(t, "my-points");
  const thread = start("lead");
  const { instructions, agent, readFolders } = team.skillsFor(thread);
  for (const words of ["GLOBAL-RULE", "REPO-RULE", "index.md: the list of these pages", "ledger.md: you read points or totals", "settle.md: a campaign ends"]) assert.ok(instructions.includes(words), words);
  assert.match(instructions, /## Pages in .*repos\/demo-rewards\n/);
  assert.equal(instructions.split("ledger.md").length, 2, "named once");
  assert.doesNotMatch(instructions, /OVERVIEW-TEXT|LEDGER-TEXT|SETTLE-TEXT|-STEPS/, "the rest is opened when it is needed");
  assert.match(instructions, /same data as this repo: demo-partner-reports\./);
  assert.doesNotMatch(instructions, /demo-reddit|mixpanel/);
  assert.doesNotMatch(instructions, /z7:postgres/, "Claude Code lists the skills itself");
  assert.ok(readFolders.includes(join(dir, "team")));

  const helper = agent!.helpers.find((h) => h.name === "points-investigator")!;
  assert.deepEqual([helper.uses, helper.skills], [["read"], ["debug-user-points"]]);
  for (const words of ["INVESTIGATOR-TEXT", "REPO-RULE", "missing-points.md", "before every command or query on a real system", "mcp__user__ask", `begin at ${join(dir, "team/repos/demo-rewards/agents/points-investigator")}`]) assert.ok(helper.prompt.includes(words), words);

  const given = team.given(thread.id);
  assert.equal(given.warning, null);
  assert.deepEqual(titles(given, "rule"), ["Git and safety", "Rules"]);
  assert.deepEqual(titles(given, "page"), ["Index", "Ledger", "Overview", "Settle"]);
  assert.deepEqual(titles(given, "skill"), ["Postgres", "Add campaign handler", "Debug user points"]);
  assert.ok(titles(given, "agent").includes("Points investigator"));
  assert.deepEqual(titles(given, "repo"), ["demo-partner-reports"]);
  assert.equal(given.items.find((i) => i.title === "Ledger")?.about, "The payment table");
  assert.equal(team.rules.count(project.id), 2);
  assert.deepEqual(team.givenFor(project.id, "lead"), given, "before the chat exists the same");
  assert.equal(team.pageTitle(project.id, join(dir, "team/repos/demo-rewards/ledger.md")), "Ledger of demo-rewards");
  assert.equal(team.pageTitle(project.id, join(dir, "my-points/README.md")), null);
});

test("the agent of a chat has its own skills named first and keeps ../ paths", (t) => {
  const { team, start } = setup(t);
  const { instructions } = team.skillsFor(start("points-investigator"));
  assert.match(instructions, /INVESTIGATOR-TEXT[\s\S]*For your kind of work there is z7:debug-user-points: open/);
  assert.doesNotMatch(instructions, /DEBUG-STEPS/);
  assert.match(instructions, /mcp__user__ask/);
});

test("broken files are named, and the rest works", (t) => {
  const { team, put, start, project } = setup(t);
  put("team/repos/demo-rewards/skills/no-words/SKILL.md", "---\nname: no-words\n---\nx");
  put("team/repos/demo-rewards/agents/half/agent.md", "no top part");
  put("team/repos/demo-partner-reports/repo.yml", "name: a\nname: b\n");
  put("team/repos/demo-rewards/agents/points-investigator/agent.md", RULES_REPO["team/repos/demo-rewards/agents/points-investigator/agent.md"]!.replace("[debug-user-points]", "[debug-user-points, gone-skill]"));
  const thread = start("lead");
  const given = team.given(thread.id);
  const bad = given.items.filter((i) => i.warning !== null).map((i) => `${i.kind}: ${i.warning}`);
  assert.equal(bad.length, 3);
  assert.match(bad[0]!, /^skill: It has no "description" line/);
  assert.match(bad[1]!, /^agent: /);
  assert.match(bad[2]!, /^repo: .*Line 2: "name" is there twice/);
  const { plugin, agent } = team.skillsFor(thread);
  assert.ok(plugin !== null);
  assert.deepEqual(agent!.helpers.find((h) => h.name === "points-investigator")!.skills, ["debug-user-points"], "a skill that is not there is left out");
  assert.match(team.agents.get(project.id, { place: "teamRepo", name: "points-investigator" }).problems.join(), /skill "gone-skill", which is not there/, "and named on its page");
});

test("a repo the rules repo doesn't know, no rules repo, and one that is gone", (t) => {
  const { team, put, start, dir } = setup(t);
  put("demo-rewards/.git/config", '[remote "origin"]\n\turl = https://github.com/acme/other.git\n');
  const thread = start("lead");
  const other = team.given(thread.id);
  assert.match(other.warning!, /no pages about this repo yet/);
  assert.deepEqual([titles(other, "rule"), titles(other, "page"), titles(other, "repo")], [["Git and safety"], [], []]);
  assert.ok(team.skillsFor(thread).plugin, "skills for every repo still come");
  team.settings.update({ teamRepo: null });
  assert.equal(team.given(thread.id).warning, null);
  assert.deepEqual([team.skillsFor(thread).plugin, team.skillsFor(thread).instructions.includes("GLOBAL-RULE")], [null, false]);
  team.settings.update({ teamRepo: join(dir, "team") });
  rmSync(join(dir, "team"), { recursive: true });
  assert.match(team.given(thread.id).warning!, /not at .* any more/);
});

test("a rules repo that changes while a chat is open: the next message brings it", (t) => {
  const { team, put, start } = setup(t);
  const thread = start("lead");
  const before = team.skillsFor(thread);
  assert.deepEqual(team.skillsFor(thread), before, "nothing changed: the same process goes on");
  put("team/repos/demo-rewards/skills/debug-user-points/SKILL.md", "---\nname: debug-user-points\ndescription: New.\n---\nNEW-STEPS\n");
  const skill = team.skillsFor(thread);
  assert.notEqual(skill.plugin, before.plugin);
  put("team/repos/demo-rewards/rules.md", "NEW-RULE");
  assert.match(team.skillsFor(thread).instructions, /NEW-RULE/);
});

test("every built-in agent, and a chat where nobody was picked, can call the repo's own helpers", (t) => {
  const { team, start, project, put } = setup(t);
  put("team/repos/demo-rewards/agents/fixer/agent.md", "---\nname: fixer\ndescription: Repairs points.\ntools: [Read, Edit]\n---\nFix.\n");
  const uses = (agent: string | null) => team.skillsFor(start(agent)).agent!.helpers.find((h) => h.name === "fixer")?.uses;
  for (const agent of [null, "lead", "planner", "coder", "debugger", "tester", "reviewer", "ui-designer"]) {
    const { agent: a, instructions } = team.skillsFor(start(agent));
    assert.ok(a!.helpers.some((h) => h.name === "points-investigator"), String(agent));
    assert.match(instructions, /Made for this repo: [^.]*points-investigator[\s\S]*start it before you open code yourself/);
  }
  assert.equal(team.skillsFor(start(null)).agent!.name, "lead");
  assert.deepEqual(team.givenFor(project.id, null), team.givenFor(project.id, "lead"));
  assert.deepEqual([uses("lead"), uses("coder"), uses("planner"), uses("reviewer")], [["read", "change"], ["read", "change"], ["read"], ["read"]], "one that only reads changes nothing through a helper");
  const callsOf = (agent: string) => team.skillsFor(start(agent)).agent!.helpers.map((h) => `${h.name}: ${h.uses}`);
  assert.deepEqual(callsOf("points-investigator").sort(), ["coder: read", "debugger: read", "fixer: read", "helper: read", "investigator: read", "module-writer: read", "planner: read", "reviewer: read", "specialist: read", "tester: read", "ui-designer: read"], "an agent whose file names nobody calls everybody, and none of them may more than it");
  assert.ok(callsOf("lead").includes("helper: read,commands,web,jira"));
  for (const none of ["[]", "none"]) {
    put("team/repos/demo-rewards/agents/fixer/agent.md", `---\nname: fixer\ndescription: Repairs points.\ntools: [Read, Edit]\nhelpers: ${none}\n---\nFix.\n`);
    assert.deepEqual(callsOf("fixer"), [], "its file says none");
  }
});

test("a repo that is not on this computer yet is known by its name on GitHub", (t) => {
  const { team, project } = setup(t);
  const id = notHere({ host: "github.com", owner: "Example-Science-Lab", name: "DEMO-rewards" });
  assert.equal(team.rules.count(id), team.rules.count(project.id));
  const away = team.givenFor(id, null);
  assert.deepEqual([...away.items].map((i) => [i.kind, i.title]), team.givenFor(project.id, null).items.map((i) => [i.kind, i.title]));
  assert.match(away.warning!, /once it is on this computer/);
  assert.equal(team.agents.list(id).homes.length, 1);
  assert.ok(team.agents.list(id).agents.some((a) => a.name === "points-investigator"));
  assert.equal(team.rules.count(notHere({ host: "github.com", owner: "a", name: "other" })), 1);
  assert.throws(() => team.docs.start("c", id), /not on this computer yet/);
});

test("shared skills go by the list in repo.yml: what Claude gets, what the list says and what an agent may start with", (t) => {
  const { team, put, start, project } = setup(t);
  put("team/global/skills/kubectl/SKILL.md", "---\nname: kubectl\ndescription: Clusters\n---\nKUBECTL-STEPS\n");
  put("team/repos/demo-rewards/agents/points-investigator/agent.md", RULES_REPO["team/repos/demo-rewards/agents/points-investigator/agent.md"]!.replace("[debug-user-points]", "[debug-user-points, kubectl]"));
  const yml = RULES_REPO["team/repos/demo-rewards/repo.yml"]!.replace(/^skills:.*\n(?: *- .*\n)*/m, "");
  const thread = start("lead");
  const agent = () => team.agents.get(project.id, { place: "teamRepo", name: "points-investigator" }).problems;
  put("team/repos/demo-rewards/repo.yml", `${yml.trimEnd()}\nskills: [kubectl]\n`);
  assert.deepEqual(titles(team.given(thread.id), "skill"), ["Kubectl", "Add campaign handler", "Debug user points"]);
  assert.deepEqual(agent(), []);
  assert.deepEqual(team.mapView().repos.find((r) => r.name === "demo-rewards")!.skills.map((s) => s.name), ["kubectl", "add-campaign-handler", "debug-user-points"]);

  put("team/repos/demo-rewards/repo.yml", `${yml.trimEnd()}\nskills: [postgres, no-such]\n`);
  const given = team.given(thread.id);
  assert.deepEqual(titles(given, "skill"), ["Postgres", "Add campaign handler", "Debug user points"]);
  assert.match(given.items.find((i) => i.warning !== null)!.warning!, /"no-such" under "skills"/);
  assert.match(agent()[0]!, /"kubectl"/);
});
