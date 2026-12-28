import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { actionFromText } from "../guardrails/engine.ts";
import { rulesHome as setup } from "../test/rulesRepo.ts";
import { helperName } from "./otherRepos.ts";

const OTHER = "team/repos/demo-partner-reports";
const investigator = (words: string) => `---\nname: points-investigator\ndescription: Finds out why a report is wrong.\ntools: [Read, Grep, Bash, Edit]\n---\n\n${words}\n`;

function withOther(t: Parameters<typeof setup>[0]) {
  const home = setup(t);
  // The same name as the agent of demo-rewards, as it is in the real rules repo.
  home.put(`${OTHER}/agents/points-investigator/agent.md`, investigator("REPORTS-AGENT"));
  home.put(`${OTHER}/rules.md`, "# Rules\n\nREPORTS-RULE\n");
  home.put(`${OTHER}/skills/read-report/SKILL.md`, "---\nname: read-report\ndescription: Read a report.\n---\n\nSTEPS\n");
  // Not connected, so it stays out.
  home.put("team/repos/demo-reddit/agents/reddit-investigator/agent.md", investigator("REDDIT-AGENT"));
  return home;
}
const NAME = helperName("demo-partner-reports", "points-investigator");

test("the main agent also gets the agents of connected repos, each with its own repo's rules, and they only look", (t) => {
  const { team, start, put, dir } = withOther(t);
  const thread = start(null);
  const { agent, instructions, readFolders } = team.skillsFor(thread);
  const names = agent!.helpers.map((h) => h.name);
  assert.ok(names.includes("points-investigator") && names.includes(NAME), names.join());
  assert.equal(new Set(names).size, names.length, "every name is there once");
  assert.ok(!names.some((n) => n.includes("reddit")), "a repo it shares nothing with stays out");
  const helper = agent!.helpers.find((h) => h.name === NAME)!;
  assert.deepEqual(helper.uses, ["read", "commands"]);
  for (const words of ["REPORTS-AGENT", "REPORTS-RULE", "GLOBAL-RULE", "read-report: Read a report.", "not on this computer", "may not change files"]) assert.ok(helper.prompt.includes(words), words);
  assert.doesNotMatch(helper.prompt, /REPO-RULE/, "not the rules of the chat's repo");
  assert.match(instructions, new RegExp(`For other repos, only to look there: .*${NAME}`));
  assert.equal(helper.repo, "demo-partner-reports", "the app gets its code before it starts");
  assert.match(helper.prompt, /mcp__user__get_repo/, "it was sent out without a way to the code");
  assert.ok(team.given(thread.id).items.some((i) => i.kind === "agent" && i.when === "Called when the job touches demo-partner-reports"));

  // Another repo's folder of that name is not it; the one with the right name on GitHub is.
  put("demo-partner-reports/.git/config", '[remote "origin"]\n\turl = https://github.com/acme/other.git\n');
  assert.match(team.skillsFor(thread).agent!.helpers.find((h) => h.name === NAME)!.prompt, /not on this computer/);
  put("demo-partner-reports/.git/config", '[remote "origin"]\n\turl = git@github.com:Example-Science-Lab/demo-partner-reports.git\n');
  const now = team.skillsFor(thread);
  const code = join(dir, "demo-partner-reports");
  assert.ok(now.agent!.helpers.find((h) => h.name === NAME)!.prompt.includes(`Its code is in ${code}`));
  assert.ok(now.readFolders.includes(code));
  assert.ok(!readFolders.includes(code));
});

test("a chat that began with an older main agent gets the team of now; another picked agent stays as it was", (t) => {
  const { team, start, put } = withOther(t);
  const old = start("lead");
  const picked = start("points-investigator");
  put("team/repos/demo-rewards/agents/new-one/agent.md", investigator("NEW-AGENT"));
  put("team/repos/demo-rewards/agents/points-investigator/agent.md", investigator("CHANGED"));
  assert.ok(team.skillsFor(old).agent!.helpers.some((h) => h.name === "new-one"));
  const kept = team.skillsFor(picked);
  assert.match(kept.instructions, /INVESTIGATOR-TEXT/);
  assert.ok(!kept.agent!.helpers.some((h) => h.name === "new-one"));
});

test("a broken agent of a connected repo, or no rules repo, doesn't stop the chat", (t) => {
  const { team, start, put } = withOther(t);
  put(`${OTHER}/agents/half/agent.md`, "no top part");
  assert.ok(team.skillsFor(start(null)).agent!.helpers.some((h) => h.name === NAME));
  team.settings.update({ teamRepo: null });
  const { agent } = team.skillsFor(start(null));
  assert.ok(agent!.helpers.some((h) => h.name === "planner"));
  assert.ok(!agent!.helpers.some((h) => h.name === NAME));
});

test("Test an action as one of the agents gives what that agent would get in a chat", (t) => {
  const { team, project, put, start } = withOther(t);
  put("demo-partner-reports/.git/config", '[remote "origin"]\n\turl = git@github.com:Example-Science-Lab/demo-partner-reports.git\n');
  put("demo-partner-reports/.code/guardrails.json", '{"never":["run ls"],"ask":[]}');
  put("team/repos/demo-rewards/agents/db-looker/agent.md", "---\nname: db-looker\ndescription: Looks.\ntools: [Read, Bash]\nnever: [run psql]\n---\n\nLook.\n");
  const thread = start(null);
  const { agent } = team.skillsFor(thread);
  const cwd = project.rootPath;
  const tries = ["echo x > f", "cat f", "python3 x.py", "psql -c x", "ls", "curl https://a.io", "change src/a.ts", "open https://a.io"];
  for (const [name, helper] of [["db-looker", "db-looker"], ["points-investigator", "points-investigator"], ["lead", null], [NAME, NAME]] as const) {
    const tested = tries.map((x) => team.guard.test(project.id, x, name).decision);
    const real = tries.map((x) => team.guard.check(thread.id, { ...actionFromText(x), cwd, helper }, agent).decision);
    assert.deepEqual(tested, real, name);
    if (name === "db-looker") assert.deepEqual(tested, ["block", "allow", "ask", "block", "allow", "block", "block", "block"]);
    if (name === NAME) assert.equal(tested[4], "block", "its own repo's guardrails");
  }
  assert.throws(() => team.guard.test(project.id, "ls", "nobody"), /not there any more/);
});

test("what an agent owes the other repos reaches the user's own coder, tester and reviewer too, and only where repos are connected", async (t) => {
  const { team, start, put, dir } = withOther(t);
  for (const name of ["coder", "tester", "reviewer", "planner"]) put(`team/global/skills/agents/${name}/agent.md`, `---\nname: ${name}\ndescription: Ours.\ntools: [Read, Grep, Glob${name === "coder" || name === "tester" ? ", Edit, Write" : ""}, Bash]\n---\n\nOUR-OWN-${name}\n`);
  put(`${OTHER}/repo.yml`, "name: demo-partner-reports\ngithub: Example-Science-Lab/demo-partner-reports\nsummary: Reports.\nconnections:\n  - id: postgres:rewards.rewards.reward_ledger\n    direction: in\n    what: Read.\n");
  const thread = start(null);
  const prompts = () => Object.fromEntries(team.skillsFor(thread).agent!.helpers.map((h) => [h.name, h.prompt]));
  const now = prompts();
  for (const name of ["coder", "tester", "reviewer"]) assert.match(now[name]!, new RegExp(`OUR-OWN-${name}[^]*What you owe the other repos[^]*connections says how`), name);
  assert.match(now.coder!, /keep it working for them[^]*Edit another repo only in a folder on this chat's list/);
  assert.match(now.planner!, /OUR-OWN-planner[^]*name every repo that uses it/);
  assert.doesNotMatch(now[NAME]!, /What you owe/);

  // The chat's own agent: it asks who uses something; the answer says what to do then.
  const { instructions } = team.skillsFor(thread);
  assert.match(instructions, /mcp__user__connections[^\n]*`uses`/);
  assert.doesNotMatch(instructions, /What you owe/, "the main agent has its own steps");
  // What only it can do is not told to helpers.
  assert.match(instructions, /add_folder/);
  for (const name of ["coder", "planner", NAME]) assert.doesNotMatch(now[name]!, /offer_repo|start_program/, name);
  for (const name of ["coder", "tester"]) assert.match(now[name]!, /To change another repo or branch: mcp__user__add_folder/, name);

  // The ticket goes to all, with its folder open for them.
  team.tickets.keep(thread.id, { key: "APP-1", title: "TICKET-TITLE", status: "To Do", type: null, assignee: null, phase: "todo", labels: [], url: "", updatedAt: "", assignedToMe: true, due: null, text: "TICKET-TEXT", reporter: null });
  put(`data/ticket-files/${thread.id}/ticket.json`, "{}");
  for (const [name, prompt] of Object.entries(prompts())) assert.match(prompt, /TICKET-TITLE[^]*TICKET-TEXT/, name);
  assert.ok(team.skillsFor(thread).readFolders.includes(join(dir, "data/ticket-files", thread.id)));

  put(`${OTHER}/repo.yml`, "name: demo-partner-reports\nsummary: Alone.\n");
  assert.doesNotMatch(prompts().coder!, /What you owe|Connected repos/);
});
