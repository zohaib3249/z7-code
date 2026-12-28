import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { rulesHome } from "../test/rulesRepo.ts";
import { agentRefusal } from "../skills/forClaude.ts";
import { connectionsTool, CONNECTIONS, GET_REPO, getRepoTool, OFFER_REPO } from "./mapTool.ts";
import { ADD_FOLDER } from "../workspace/folders.ts";
import { mergeOrder, type RepoMapView } from "./repoMap.ts";

test("who uses a stream or table: every repo that has it, with where its code and pages are", async (t) => {
  const { team, dir, put } = rulesHome(t);
  put("demo-rewards/.git/config", '[remote "origin"]\n\turl = git@github.com:Example-Science-Lab/demo-rewards.git\n');
  const tool = connectionsTool(team.repoMap, team.folderOf);
  const ask = (given: Record<string, string>) => tool.run(given) as Promise<string>;
  const ledger = await ask({ uses: "reward_ledger" });
  assert.match(ledger, /demo-rewards \(code: .*demo-rewards; pages: .*repos\/demo-rewards\)\n {2}- reads and writes table rewards\.rewards\.reward_ledger: One row per award/);
  assert.match(ledger, /demo-partner-reports \(code: not on this computer[\s\S]*reads table/);
  assert.match(ledger, /2 repos use it: check each[^]*"Other repos:" and one line for each repo[^]*"not checked: why"[^]*start in one message[^]*Title, What, Why, Files, How to check/);
  assert.doesNotMatch(await ask({ uses: "partner-rewards-dev" }), /What this means/, "nobody else has it");
  assert.match(await ask({ uses: "partner-rewards-dev" }), /Only this repo/, "the name with its environment is the same stream");
  assert.match(await ask({ uses: "per award" }), /Nothing has that name; these mention it/);
  assert.match(await ask({ uses: "nope" }), /not proof that none uses it/);
  assert.match(await ask({ repo: "DEMO-rewards" }), /use the same:\n- demo-partner-reports/);
  assert.match(await ask({}), /demo-reddit: Posts of Reddit\./);
  await assert.rejects(ask({ repo: "x" }), /These are there: /);
  put("team/repos/demo-reddit/repo.yml", "- no\n");
  assert.match(await ask({ uses: "reward_ledger" }), /something may be missing: .*demo-reddit/);
  assert.equal(team.folderOf("demo-rewards"), join(dir, "demo-rewards"));
});

test("whoever reads may get a repo, and may ask about connections", async (t) => {
  const { team, start } = rulesHome(t);
  const got: string[] = [];
  const get = getRepoTool((name) => ({ name, github: name === "demo-reddit" ? null : { host: "github.com", owner: "Example-Science-Lab", name }, projectId: null, root: null, closed: null, othersFork: false, unlisted: false }), async (at) => (got.push(at), "/x/demo-rewards"), async () => assert.fail());
  assert.match((await get.run({ repo: "demo-rewards" })) as string, /is in \/x\/demo-rewards\. Only read/);
  assert.deepEqual(got, ["Example-Science-Lab/demo-rewards"]);
  await assert.rejects(get.run({ repo: "demo-reddit" }), /not known where/);
  const skills = team.skillsFor(start(null));
  assert.equal(skills.map, true);
  const helper = skills.agent!.helpers.find((h) => h.name === "demo-partner-reports-guide");
  assert.ok(helper?.prompt.includes(CONNECTIONS), "a connected repo without an agent of its own gets a guide");
  for (const h of [null, "planner", helper!.name]) assert.equal(agentRefusal(skills.agent!, { tool: CONNECTIONS, input: {}, helper: h }), null);
  for (const h of [null, "planner", helper!.name]) assert.equal(agentRefusal(skills.agent!, { tool: GET_REPO, input: {}, helper: h }), null);
  const blind = { ...skills.agent!, helpers: skills.agent!.helpers.map((h) => (h.name === "planner" ? { ...h, uses: ["web" as const] } : h)) };
  assert.match(agentRefusal(blind, { tool: GET_REPO, input: {}, helper: "planner" })!, /may not/, "one that may not read gets nothing");
  assert.ok(agentRefusal(skills.agent!, { tool: OFFER_REPO, input: {}, helper: "planner" }), "nothing else came with it");
  assert.equal(agentRefusal(skills.agent!, { tool: ADD_FOLDER, input: {}, helper: "planner" }), null, "every agent of a chat may have work done elsewhere");
  assert.ok(agentRefusal({ ...skills.agent!, addsFolders: false }, { tool: ADD_FOLDER, input: {}, helper: "planner" }), "not in a chat an automation began");
  team.settings.update({ teamRepo: null });
  assert.equal(team.skillsFor(start(null)).map, true, "without a rules repo it still knows where the repos are");
});

test("which is merged first: an API before its user, a reader before the writer, else nobody says", () => {
  const map = (id: string, more: { gives?: string[]; takes?: string[] } = {}) => ({ facts: { name: "web" }, broken: [], neighbours: [{ name: "server", through: [{ id }], gives: [], takes: [], ...more }] }) as unknown as RepoMapView;
  assert.deepEqual(mergeOrder(map("api:server/orders"), "Server"), { first: "part", why: "web uses it" });
  assert.deepEqual(mergeOrder(map("api:web/orders"), "server"), { first: "main", why: "server uses it" });
  assert.deepEqual(mergeOrder(map("kinesis:x", { gives: ["kinesis:x"] }), "server"), { first: "part", why: "it reads what web writes" });
  assert.deepEqual(mergeOrder(map("kinesis:x", { takes: ["kinesis:x"] }), "server"), { first: "main", why: "it reads what server writes" });
  assert.equal(mergeOrder(map("kinesis:x", { gives: ["kinesis:x"], takes: ["kinesis:x"] }), "server"), null);
  assert.equal(mergeOrder(map("kinesis:x"), "other"), null);
});
