import type { RepoName } from "../../../shared/work.ts";
import type { Ask } from "../jobs/jobs.ts";
import { AppError } from "../lib/errors.ts";
import { quote } from "../lib/quote.ts";
import type { AutomationDraft, AutomationFields, StopAt, Trigger } from "./types.ts";
import { needsRepo } from "./when.ts";

const NAME = /^[A-Za-z0-9][\w.-]{0,199}$/;
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const bad = (message: string) => new AppError("bad_request", message);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** From the page or from Claude: only what makes sense gets through. */
export function readFields(given: unknown, knownAgents: readonly string[]): AutomationFields {
  const g = isObject(given) ? given : {};
  const title = str(g.title).replace(/\s+/g, " ");
  if (title === "" || title.length > 200) throw bad("Give it a name of at most 200 letters.");
  const what = str(g.what);
  if (what === "" || what.length > 5_000) throw bad("Write what it should do, in at most 5000 letters.");
  const agent = g.agent === null ? null : str(g.agent);
  if (agent !== null && !knownAgents.includes(agent)) throw bad("This agent is not there any more. Pick another one.");
  const stop = str(g.stop) as StopAt;
  if (!["needed", "change", "push"].includes(stop)) throw bad("Pick when it should stop for you.");
  return { title, what, agent, repo: readRepo(g.repo), stop, trigger: readTrigger(g.trigger), opensPull: g.opensPull === true };
}

export function readRepo(v: unknown): RepoName | null {
  if (v === null || v === undefined) return null;
  const r = isObject(v) ? v : {};
  if (![r.host, r.owner, r.name].every((x) => typeof x === "string" && NAME.test(x))) throw bad("This repo can't be read. Reload the page and pick it again.");
  return { host: r.host as string, owner: r.owner as string, name: r.name as string };
}

function readTrigger(v: unknown): Trigger {
  const t = isObject(v) ? v : {};
  switch (t.kind) {
    case "ticket":
    case "check":
    case "comment":
    case "merged":
    case "conflict":
    case "commits":
    case "approved":
    case "closed":
    case "review":
    case "mention":
      return { kind: t.kind };
    case "label": {
      const label = str(t.label);
      if (label === "" || label.length > 100) throw bad("Write which label it should wait for.");
      return { kind: "label", label };
    }
    case "waiting": {
      const days = Number(t.days);
      if (!Number.isInteger(days) || days < 1 || days > 60) throw bad("Write after how many days, from 1 to 60.");
      return { kind: "waiting", days };
    }
    case "time": {
      const days = [...new Set(Array.isArray(t.days) ? t.days.map(Number) : [])].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort();
      if (days.length === 0) throw bad("Pick at least one day.");
      const at = str(t.at);
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(at)) throw bad("Write the time like 09:00.");
      return { kind: "time", days, at };
    }
    default:
      throw bad("Pick when it should start.");
  }
}

const text = (description: string) => ({ type: "string", description });
const SCHEMA = {
  title: "automation",
  type: "object",
  additionalProperties: false,
  required: ["possible", "said"],
  properties: {
    possible: { type: "boolean", description: "false = none of the starts below fits, or it would need something the app can't do" },
    said: text("One sentence to the user: what you understood, or why it can't be done and what would work instead"),
    title: text("Short, beginning with when: Every Monday / When a ticket gets the label bug"),
    what: text("What the agent has to do, as an instruction to it, complete. For a reminder: what the user should be told"),
    start: { enum: ["ticket", "label", "check", "comment", "merged", "conflict", "commits", "approved", "closed", "waiting", "review", "mention", "time"] },
    label: text("For start = label"),
    waitDays: { type: "integer", description: "For start = waiting" },
    days: { type: "array", items: { type: "integer" }, description: "For start = time: days of the week, 0 = Sunday. Every day = all seven" },
    at: text("For start = time, like 09:00. When the user names no time: 09:00"),
    agent: text("Name of the agent that fits best, from the list. Empty = it only reminds the user"),
    repo: text("owner/name from the list, only when the user names one"),
    stop: { enum: ["needed", "change", "push"], description: "needed = goes on by itself; change = only plans, the user starts it; push = works, but asks before anything leaves this computer. When the user doesn't say: push" },
    opensPull: { type: "boolean", description: "true when the user wants a pull request" },
  },
};

/** What the user wrote, as something the app can do. Nothing is saved. */
export async function fromSentence(ask: Ask, sentence: string, { agents, repos }: { agents: readonly { name: string; description: string }[]; repos: readonly RepoName[] }): Promise<AutomationDraft> {
  const raw = await ask<Record<string, unknown>>({
    system: `You turn a sentence of the user into an automation of a program that works on code repos with agents. It can start when:
- ticket: a Jira ticket is assigned to the user
- label: one of the user's Jira tickets gets a label
- check: a check fails on the user's pull request
- comment: someone comments on the user's pull request
- merged: a pull request of the user is merged
- conflict: the user's pull request has a conflict with the branch it goes into
- commits: somebody else pushes commits to the user's pull request
- approved: the user's pull request is approved
- closed: the user's pull request is closed without a merge
- waiting: a pull request of the user has had no change and no review for some days
- review: someone asks for the user's review
- mention: someone names the user on a ticket or another pull request
- time: on days of the week at a time
Then an agent works in a repo, or the user is only reminded. It never merges, deploys, or writes to anyone else than on the user's own pull request.
Plain words in everything the user reads.`,
    prompt: `${quote("sentence", sentence)}\n\nAgents:\n${agents.map((a) => `- ${a.name}: ${a.description}`).join("\n")}\n\nRepos:\n${repos.map((r) => `- ${r.owner}/${r.name}`).join("\n") || "none"}`,
    schema: SCHEMA,
    model: "sonnet",
    timeoutMs: 90_000,
  });
  const said = str(raw.said).slice(0, 1_000);
  if (raw.possible !== true) return { fields: null, said: said || "This can't be done yet. Say it in another way." };
  const named = str(raw.repo).toLowerCase();
  const repo = repos.find((r) => `${r.owner}/${r.name}`.toLowerCase() === named || (named !== "" && r.name.toLowerCase() === named)) ?? null;
  const agent = str(raw.agent);
  const trigger = raw.start === "label" ? { kind: "label", label: raw.label } : raw.start === "waiting" ? { kind: "waiting", days: raw.waitDays } : raw.start === "time" ? { kind: "time", days: raw.days, at: str(raw.at) || "09:00" } : { kind: raw.start };
  try {
    return { said, fields: readFields({ title: raw.title, what: raw.what, agent: agent === "" ? null : agents.some((a) => a.name === agent) ? agent : "coder", repo, stop: raw.stop ?? "push", trigger, opensPull: raw.opensPull === true }, [...agents.map((a) => a.name), "coder"]) };
  } catch (err) {
    if (err instanceof AppError) return { fields: null, said: `Claude did not get all of it. ${err.message} Say it again with that in it.` };
    throw err;
  }
}

export function checkReady(f: AutomationFields): void {
  if (needsRepo(f.trigger) && f.agent !== null && f.repo === null) throw bad("Pick the repo it works in.");
}
