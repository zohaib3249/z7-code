import type { TestContext } from "node:test";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createTeam } from "../team.ts";
import { newStore } from "./fixtures.ts";
import { tempHome } from "./tempHome.ts";

/**
 * A small copy of the team's rules repo, with the real folder layout and the real kinds of files, and nothing of the
 * real one is touched. Paths below the folder of the test.
 */
export const RULES_REPO: Record<string, string> = {
  "team/global/rules/git-and-safety.md": "# Git and safety\n\nNever push to main. GLOBAL-RULE\n",
  "team/global/skills/postgres/SKILL.md": "---\nname: postgres\ndescription: Read a table of our databases the safe way.\n---\n\nPOSTGRES-STEPS\n",
  "team/repos/demo-rewards/repo.yml": `name: demo-rewards
github: Example-Science-Lab/demo-rewards
summary: The points engine.
skills:
  - postgres
connections:
  - id: kinesis:partner-rewards-{env}
    direction: in
    what: Main stream of user events.
  - id: postgres:rewards.rewards.reward_ledger
    direction: both
    what: One row per award.
  - id: external:mixpanel
    direction: in
    what: Outside.
`,
  "team/repos/demo-rewards/index.md": "# demo-rewards: what is in this folder\n\n| File | Holds | Read it when |\n|---|---|---|\n| [overview.md](overview.md) | the repo on one page | always, first |\n| [ledger.md](ledger.md) | the payment table | you read points or totals |\n| [settle.md](settle.md) | how a campaign is closed | a campaign ends |\n",
  "team/repos/demo-rewards/overview.md": "# Overview\n\nOVERVIEW-TEXT\n",
  "team/repos/demo-rewards/rules.md": "# Rules for demo-rewards\n\n- Never change how a reward key is built. REPO-RULE\n",
  "team/repos/demo-rewards/ledger.md": "# Ledger\n\nLEDGER-TEXT\n",
  "team/repos/demo-rewards/settle.md": "# Settling\n\nSETTLE-TEXT\n",
  "team/repos/demo-rewards/skills/add-campaign-handler/SKILL.md": "---\nname: add-campaign-handler\ndescription: Add a campaign with its own logic.\n---\n\nHANDLER-STEPS, see ../../settle.md\n",
  "team/repos/demo-rewards/skills/debug-user-points/SKILL.md": "---\nname: debug-user-points\ndescription: Collect the data to find out why a user got no points.\n---\n\nDEBUG-STEPS\n",
  "team/repos/demo-rewards/agents/points-investigator/agent.md": `---
name: points-investigator
description: Finds out why a user did not get points. Never changes data.
tools: [Read, Grep, Glob]
skills: [debug-user-points]
stop_for_ok: before every command or query on a real system
---

You explain points. You don't fix them. Read \`../../ledger.md\` first. INVESTIGATOR-TEXT
`,
  "team/repos/demo-rewards/agents/points-investigator/context/missing-points.md": "MISSING-POINTS-TEXT\n",
  "team/repos/demo-partner-reports/repo.yml": "name: demo-partner-reports\nsummary: Reports for the team.\nconnections:\n  - id: postgres:rewards.rewards.reward_ledger\n    direction: in\n    what: Read for the league report.\n",
  "team/repos/demo-reddit/repo.yml": "name: demo-reddit\nsummary: Posts of Reddit.\nconnections:\n  - id: kinesis:reddit-{env}\n    direction: out\n    what: Posts.\n",
};
/** The repo itself: only its name on GitHub is real. */
const STAND_IN: Record<string, string> = {
  ".git/config": '[remote "origin"]\n\turl = git@github.com:Example-Science-Lab/demo-rewards.git\n',
  "rewards/src/config/constants.py": "ITEMS = {}\n",
};

/** Both on disk, with the app set up for them. `folder` = the name of the repo's folder. */
export function rulesHome(t: TestContext, folder = "demo-rewards") {
  const home = tempHome();
  t.after(home.cleanup);
  const dir = realpathSync(home.dir);
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  for (const [path, text] of Object.entries(RULES_REPO)) put(path, text);
  for (const [path, text] of Object.entries(STAND_IN)) put(`${folder}/${path}`, text);
  mkdirSync(join(dir, "data"));
  const { db, bus, store, stream } = newStore();
  const team = createTeam({ db, store, dataDir: join(dir, "data") });
  team.settings.update({ teamRepo: join(dir, "team") });
  const project = store.createProject({ title: folder, rootPath: join(dir, folder) });
  const start = (agent: string | null) => store.createThread({ projectId: project.id, model: "m", runtimeMode: "full-access", workspaceKind: "new", agentType: agent, agentSnapshot: agent === null ? null : team.agents.snapshot(project.id, agent) });
  return { dir, put, team, db, bus, store, stream, project, start };
}
