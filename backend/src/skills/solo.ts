import { join } from "node:path";
import { MODE_NAMES } from "../../../shared/modes.ts";
import type { ChatMode } from "../../../shared/work.ts";
import type { SessionAgent } from "../providers/types.ts";
import { LEAD } from "./builtin.ts";
import { pageLine } from "./know.ts";
import { DOES_WHOLE_JOBS, WHOLE_JOB } from "./wholeJob.ts";
import type { AgentSnapshot, AgentUse } from "./types.ts";

// With another program than Claude one agent does the whole work by itself. It may start others with a tool of the app,
// that tells of itself (`providers/agents/tool.ts`); not every program takes tools, so nothing here may name one.

const TEAM_OF_ONE = `You do the whole piece of work yourself. It is good when the user has what they asked for, and you saw proof of every claim in your answer.
1. Look at the code before you change it: follow the flow from start to end and find who else uses what you change. If something is wrong, list where its data comes from and check each hop from there to the result until you find the first that is not right.
2. Make a change that does all of what was asked, in the simplest way. Reuse what the repo has, and change nothing beside it.
3. Run the tests that belong to it, and read your own change once more as a stranger would.
If something only the user knows changes the result, ask at the end of your answer, with the choices and your pick.
End with what changed, how it was checked, and what is still open. A test that was not run has not passed.`;

/** What such a program can be given. */
const ONLY: readonly AgentUse[] = ["read", "change", "commands", "web"];

/** The chat's agent for another program than Claude. `mode` stands right behind who it is. */
export function soloAgent(snapshot: AgentSnapshot, mode: string, parts: readonly string[], /** Where its pages were copied to. */ pages: string | null = null): { agent: SessionAgent; instructions: string } {
  const team = snapshot.name === LEAD;
  // Alone it does what the team would have done.
  const all = team ? [snapshot, ...snapshot.helpers].flatMap((a) => a.uses) : snapshot.uses;
  const uses = ONLY.filter((u) => all.includes(u));
  const files = snapshot.context.filter((c) => c.always).map((c) => `<context name="${c.name}">\n${c.text.trimEnd()}\n</context>`);
  const others = snapshot.context.filter((c) => !c.always);
  const plain = (a: { uses: AgentUse[] }) => ONLY.filter((u) => a.uses.includes(u));
  return {
    agent: { name: snapshot.name, title: snapshot.title, uses, tools: [], never: snapshot.never ?? [], ask: snapshot.ask ?? [], helpers: snapshot.helpers.filter((h) => !h.of).map((h) => ({ name: h.name, title: h.title, description: h.description, prompt: "", model: h.model, uses: plain(h), tools: [], never: h.never ?? [], ask: h.ask ?? [], skills: [] })) },
    instructions: [
      `# Agent: ${snapshot.title}\n${team ? TEAM_OF_ONE : `You are "${snapshot.title}": ${snapshot.description}\n\n${snapshot.instructions}`}`,
      mode,
      uses.includes("change") && (team || DOES_WHOLE_JOBS.includes(snapshot.name)) ? WHOLE_JOB : "",
      ...files,
      others.length > 0 && pages !== null ? `Pages about your work. Open each when you get to it, not all at the start. They are in ${join(pages, "context")}:\n${others.map((c) => `- ${pageLine(c)}`).join("\n")}` : "",
      (snapshot.stopForOk ?? null) === null ? "" : `Stop and get the user's OK: ${snapshot.stopForOk}. Ask at the end of your answer and wait. No answer is not an OK.`,
      uses.includes("change") ? "" : "You may not change files in this chat, also not with a command. If something has to change, say what and where.",
      ...parts,
    ]
      .filter(Boolean)
      .join("\n\n"),
  };
}

export const soloNoRepoText = (open: boolean) => `# Where you work: no repo
This goes before what is said above. This chat is not in one repo, and your own folder is empty. ${open ? "The user lets agents do everything, so here too you may read and change files, run commands and work in any repo on this computer, when that is what the user asks for. Look at `git status` and the branch first: what is not committed there is the user's." : "You can't change files here. When something has to change in a repo, say in which and what; the user can connect it to this chat."}`;

/** Only what there is and what it is for: the steps are read when they are needed. `copies` = where they lie. */
export const soloSkills = (copies: string | null, skills: readonly { name: string; description: string }[]): string =>
  copies === null || skills.length === 0 ? "" : `# Skills\nSteps for some kinds of work. If one fits what is asked, read its file before you start and follow it. The files are ${join(copies, "skills")}/<name>/SKILL.md:\n${skills.map((s) => `- ${s.name}: ${short(s.description)}`).join("\n")}`;
const short = (text: string) => (text.length > 240 ? `${text.slice(0, 239).trimEnd()}…` : text).replace(/\s+/g, " ");

const WAYS: Partial<Record<ChatMode, string>> = {
  auto: "Go from step to step by yourself until it is done. If something is to be found out, answer it. If something doesn't work, find the cause and prove it before you fix it. If something should change, change it, with a test, without asking whether you may. Ask only what only the user knows. Commit if the rules let you. Pushing and pull requests are the user's click.",
  brainstorm: "Work out with the user what should be built and why, without planning or building it. Every answer is a short chat message of at most 150 words, without headings, tables or lists of files, with your opinion if they asked for it and at most one question.",
  investigate: "Find something out and change nothing. The answer comes first, then the evidence with file and line, then how sure you are and what you could not check, in at most 150 words. Propose no fix unless the user asks.",
  debug: "Find the first place where it goes wrong and prove it before you change anything in the repo. Then make the smallest fix, with a test that fails without it. The answer names the cause first, in at most 150 words.",
  plan: "Work out one change in full, so that the user can correct it before anything changes and somebody who was not here could build it without asking. Get the facts from the code, with file and line. Ask only what only the user knows and would change the plan. Then show it with the plan tool of Z7 Code, never as text, and say in one or two sentences what it changes. Change nothing; the user starts it.",
};
/** Every way of working. Detail shows its plan with a tool of the app: a program that takes none can't work there. */
export const SOLO_MODES = Object.keys(MODE_NAMES) as ChatMode[];
export const soloModes = (takesTools: boolean): ChatMode[] => SOLO_MODES.filter((m) => takesTools || m !== "plan");

export const soloMode = (mode: ChatMode | null): string => (mode === null || WAYS[mode] === undefined ? "" : `# Mode: ${MODE_NAMES[mode]}\n${WAYS[mode]}`);
