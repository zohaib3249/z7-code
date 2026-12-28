// How much of an agent's view is taken before the user says a word, part by part. `node dev/sizes.ts`, with `--json` for a script.
// It reads the made-up world and calls nobody.
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { guessTokens } from "../shared/context.ts";
import type { ChatMode } from "../shared/work.ts";
import { buildQueryOptions } from "../backend/src/providers/claude/options.ts";
import { BUILTIN_AGENTS, RULE_WRITER } from "../backend/src/skills/builtin.ts";
import { looksOnly } from "../shared/modes.ts";
import { ChatNotes } from "../backend/src/workspace/chatNotes.ts";
import { chatTools, modeStart } from "../backend/src/tools/chatTools.ts";
import { createTeam } from "../backend/src/team.ts";
import { newStore } from "../backend/src/test/fixtures.ts";

const WORLD = join(import.meta.dirname, "world/acme");
const dir = realpathSync(mkdtempSync(join(tmpdir(), "z7-sizes-")));
/** What stands under a heading, by who wrote it. */
const PARTS: [RegExp, string][] = [
  [/^# Rules|^<rules|^## (Only for|For every|Pages in)|^Read these before/, "rules and pages"],
  [/^# How you work/, "how to answer"],
  [/^# Finish the whole job/, "finish the whole job"],
  [/^# (Skills|Helpers|Your own helpers)/, "how to work with skills and helpers"],
  [/^# What the rules ask/, "duty: rules"],
  [/^# (Connected repos|What you owe)/, "other repos"],
  [/^# Tools \(MCP\)/, "tool hints"],
  [/^# (Where you work|In Z7 Code|What is open)/, "place and guardrails"],
  [/^# (You work in|Folders of)/, "folders"],
  [/^# (Checklist|When the user asks)/, "checklist"],
  [/^The user can write to an agent/, "words of the user in between"],
  [/^# Mode/, "mode"],
];
const partsOf = (text: string): Record<string, number> => {
  const out: Record<string, number> = {};
  let now = "prompt";
  for (const block of text.split("\n\n")) {
    now = PARTS.find(([r]) => r.test(block))?.[1] ?? (/^# /.test(block) ? "other" : now);
    out[now] = (out[now] ?? 0) + block.length + 2;
  }
  return out;
};
const all: { who: string; parts: Record<string, number> }[] = [];
const put = (who: string, parts: Record<string, number>) => all.push({ who, parts: Object.fromEntries(Object.entries(parts).filter(([, n]) => n > 0)) });

try {
  cpSync(join(WORLD, "team-skills"), join(dir, "team"), { recursive: true });
  cpSync(join(WORLD, "web-app"), join(dir, "web-app"), { recursive: true });
  // The agents of the app itself are what is measured.
  rmSync(join(dir, "team/global/skills/agents"), { recursive: true, force: true });
  mkdirSync(join(dir, "web-app/.git"), { recursive: true });
  writeFileSync(join(dir, "web-app/.git/config"), '[remote "origin"]\n\turl = git@github.com:acme/web-app.git\n');
  mkdirSync(join(dir, "data"));
  const { db, store } = newStore();
  const team = createTeam({ db, store, dataDir: join(dir, "data") });
  team.settings.update({ teamRepo: join(dir, "team") });
  const project = store.createProject({ title: "web-app", rootPath: join(dir, "web-app") });
  const notes = new ChatNotes({ store, agreed: undefined!, plans: undefined!, attachments: undefined!, ticketOf: () => null });
  const always = (tools: readonly { always?: boolean; about: string; takes: object; mayTake?: object; shape?: object }[]) => tools.filter((t) => t.always).reduce((n, t) => n + t.about.length + JSON.stringify(t.shape ?? { ...t.takes, ...t.mayTake }).length, 0);

  for (const mode of ["auto", "brainstorm", "plan", "investigate", "debug"] as ChatMode[]) {
    const thread = store.createThread({ projectId: project.id, mode, model: "claude-sonnet-4-5", runtimeMode: "full-access", workspaceKind: "new", agentType: null, agentSnapshot: null, interactionMode: looksOnly(mode) ? "plan" : "default" });
    const skills = team.skillsFor(thread);
    const plan = looksOnly(mode);
    const options = buildQueryOptions({ threadId: "t", nativeSessionId: "s", resume: false, cwd: dir, title: "T", model: { model: "claude-sonnet-4-5", effort: null }, mode: "full-access", interactionMode: plan ? "plan" : "default", repoSettings: false, skills }, { env: {}, managedMcp: false, canUseTool: undefined!, spawn: undefined!, locked: true });
    const { prompt: append } = options.systemPrompt as { prompt: string };
    const helpers = skills.agent!.helpers;
    const list = team.skillFiles.used(project.id).reduce((n, s) => n + s.name.length + s.description.length + 8, 0);
    put(`chat: ${mode}`, { ...partsOf(append), "the app around it": append.length - skills.instructions.length, "mode, with the first message": modeStart(mode).length, "skill list": list, "helper list": helpers.reduce((n, h) => n + h.name.length + h.description.length + 4, 0), "tools in view": always([...chatTools(mode), notes.tool("t")]) });
    if (mode !== "auto") continue;
    const agents = options.agents ?? {};
    for (const a of BUILTIN_AGENTS) {
      if (a.name === "lead" || a.name === RULE_WRITER) continue;
      const prompt = agents[a.name]!.prompt;
      put(`helper: ${a.name}`, { ...partsOf(prompt), "skill list": list });
    }
  }
  if (process.argv.includes("--json")) console.log(JSON.stringify(all));
  else
    for (const { who, parts } of all) {
      const total = Object.values(parts).reduce((a, b) => a + b, 0);
      console.log(`\n${who}: ${total} letters, about ${guessTokens(total)} tokens`);
      for (const [name, n] of Object.entries(parts).sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(6)}  ${name}`);
    }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
