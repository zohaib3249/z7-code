import { existsSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import type { ChatStore } from "../chats/store.ts";
import { mayUseRepoSettings } from "../tools/repoSettings.ts";
import { innerOf } from "../git/inner.ts";
import { pathsOf } from "../guardrails/rules.ts";
import { type CommandLine, readCommandLine } from "../guardrails/shell.ts";
import type { SessionAgent, ToolCall } from "../providers/types.ts";
import { insideId } from "../skills/places.ts";
import type { SkillFiles } from "../skills/skillFiles.ts";
import type { ForFiles, Rules } from "./rules.ts";

/** Claude makes several calls at once. One so soon after a stopped one was written before it could read why. */
const AT_ONCE_MS = 1000;
const MOST_CALLS = 500;
/** Of a long message; what it is about stands at the top. */
const MOST_TEXT = 4_000;
/** Commands that write the files they name. Of others, like a test run, it is not known. */
const WRITERS = new Set(["cp", "mv", "tee", "touch", "sed", "perl", "install", "ln", "patch"]);

/** For the user, with the call it came with. */
export interface RulesGiven {
  titles: string[];
  stopped: boolean;
}
interface Known {
  /** Claude's own session: another one knows nothing of what was given here. */
  session: string | null;
  /** By agent and rule: it was given, or the agent opened it itself. */
  had: Set<string>;
  /** By agent and rule: when a change was stopped for it. */
  stopped: Map<string, number>;
  /** By agent and skill: files were changed that it is for, and it was not opened. */
  owed: Map<string, { who: string; name: string; open: string; path: string; file: string; asked: boolean }>;
  /** What the main agent wrote to the ones it starts, by its call. */
  tasks: Map<string, string>;
}

/**
 * Hands an agent what is written about a kind of file before it changes one: with the file when it reads it first, else
 * the change is stopped once. Every agent has its own view, so each gets it once.
 */
export class RuleNotes {
  private readonly rules: Rules;
  private readonly skills: SkillFiles;
  private readonly store: ChatStore;
  private readonly now: () => number;
  private readonly chats = new Map<string, Known>();
  /** By call: what was handed over with it, for the user. */
  private readonly given = new Map<string, RulesGiven>();

  constructor(rules: Rules, skills: SkillFiles, store: ChatStore, now: () => number = Date.now) {
    this.rules = rules;
    this.skills = skills;
    this.store = store;
    this.now = now;
  }

  newMessage(threadId: string, session: string | null): void {
    const known = this.chats.get(threadId);
    if (!known) return;
    if (known.session !== null && known.session !== session) this.chats.delete(threadId);
    else known.session = session;
  }

  /** The talk was shortened: what was given may be gone from Claude's view. */
  forget(threadId: string): void {
    this.chats.delete(threadId);
  }

  handed(callId: string): RulesGiven | null {
    return this.given.get(callId) ?? null;
  }

  /** True the first time this agent does something of that kind. */
  first(threadId: string, { helper, helperId }: ToolCall, what: string): boolean {
    const { had } = this.known(threadId);
    const key = `${helperId ?? helper ?? ""}|${what}`;
    return !had.has(key) && had.add(key) !== null;
  }

  /** The skills a message or a task is about, by name and with why, so that nobody has to find them in a long list. Each once. */
  named(threadId: string, text: string, open: Readonly<Record<string, string>> | undefined, who = ""): string {
    const project = this.store.getThread(threadId)?.projectId;
    if (project === undefined || !open) return "";
    const { had } = this.known(threadId);
    const fits = this.skills.forTask(this.store.getProject(project) ? project : null, text.slice(0, MOST_TEXT)).filter((s) => Object.hasOwn(open, s.name) && !text.includes(`/${s.name}`) && !had.has(`${who}|skill:${s.name}`) && !had.has(`${who}|named:${s.name}`));
    for (const s of fits) had.add(`${who}|named:${s.name}`);
    return fits.length === 0 ? "" : `Skills that seem to fit this task. Before you look at code or change anything ${fits.length === 1 ? "open it" : "open those that do"}, and follow it; is one about something else, leave it:\n${fits.map((s) => `- ${s.name}, because ${s.why}: ${open[s.name]}. ${s.description}`).join("\n")}`;
  }

  /** The same for one that was started: with its first call, from the task it was given. */
  task(threadId: string, { tool, input, helper, helperId, callId, startedBy }: ToolCall, agent: SessionAgent | null, open: Readonly<Record<string, string>> | undefined): string {
    const { tasks, had } = this.known(threadId);
    if ((tool === "Agent" || tool === "Task") && callId !== undefined && typeof input.prompt === "string") tasks.set(callId, input.prompt);
    if (helperId === undefined || startedBy === undefined || had.has(`${helperId}|task`)) return "";
    had.add(`${helperId}|task`);
    const text = tasks.get(startedBy);
    tasks.delete(startedBy);
    // One of another repo has skills of its own.
    return text === undefined || agent?.helpers.find((h) => h.name === helper)?.repo !== undefined ? "" : this.named(threadId, text, open, helperId);
  }

  /**
   * Files were changed, and the skill made for them was never opened. Said once for each agent and skill, when it wants to
   * end: after that it may end. The user sees it too. Null = nothing is owed.
   */
  unread(threadId: string, who = "", title = "Claude"): string | null {
    const known = this.chats.get(threadId);
    if (!known) return null;
    const open = [...known.owed.values()].filter((o) => o.who === who && !o.asked && !known.had.has(`${who}|skill:${o.name}`) && !known.had.has(`${who}|${o.path}`));
    if (open.length === 0) return null;
    for (const o of open) o.asked = true;
    const run = this.store.runNow(threadId);
    if (run) for (const o of open) this.store.upsertItem({ id: `skill:${run.id}:${who}:${o.name}`, threadId, runId: run.id, type: "notice", status: "completed", text: `${title} changed ${o.file} without reading the skill ${o.name}, which is for such files. It was told to read it now and check its change.`, payload: {} });
    return `From Z7 Code: before you end, you changed files that a skill is made for, and you did not open it:\n${open.map((o) => `- ${o.file}: open ${o.open}`).join("\n")}\nOpen it, hold your change against it, and put right what doesn't fit. Then end with your answer. You are told this once.`;
  }

  private known(threadId: string): Known {
    let known = this.chats.get(threadId);
    if (!known) this.chats.set(threadId, (known = { session: this.store.getThread(threadId)?.claudeSessionId ?? null, had: new Set(), stopped: new Map(), owed: new Map(), tasks: new Map() }));
    return known;
  }

  before(threadId: string, call: ToolCall, agent: SessionAgent | null): { note: string } | { decision: "block"; reason: string } | null {
    const { tool, input, cwd, helper, helperId, callId } = call;
    const thread = this.store.getThread(threadId);
    const project = thread && this.store.getProject(thread.projectId);
    if (!thread || !project) return null;
    const { had, stopped, owed } = this.known(threadId);
    const as = (key: string) => `${helperId ?? helper ?? ""}|${key}`;
    const me = helper === null ? agent : agent?.helpers.find((h) => h.name === helper);
    if (tool === "Skill" && typeof input.skill === "string") had.add(as(`skill:${input.skill.split(":").at(-1)}`));

    const line = typeof input.command === "string" ? readCommandLine(input.command) : null;
    const paths = [...pathsOf({ tool, input, cwd, line }), ...(line?.hidden ? inScript(String(input.command), cwd) : [])];
    if (paths.length === 0) return null;
    for (const p of paths) if (!p.changes) had.add(as(p.path));
    // Whoever only looks something up has no use for them. The reviewer checks against them.
    if (me && !me.uses.includes("change") && me.name !== "reviewer") return null;
    const changes = paths.some((p) => p.changes);
    if (!changes && tool !== "Read") return null;

    const base = thread.worktreePath ?? project.rootPath;
    const about = (changes ? paths.filter((p) => p.changes) : paths).map((p) => p.path);
    const inner = new Set(about.map((p) => innerOf(base, p)).filter((rel) => rel !== ""));
    const parts = [...inner].flatMap((rel) => {
      // The user's own folder, as for the outer repo; one that was fetched for this chat is only here.
      const own = join(project.rootPath, rel);
      const id = insideId(existsSync(join(own, ".git")) ? own : join(base, rel));
      return [...this.rules.forFiles(id, join(base, rel), about, true), ...this.skills.forFiles(id, join(base, rel), about, true)];
    });
    const byItself = mayUseRepoSettings(project, base);
    const all = [...new Map([...this.rules.forFiles(project.id, base, about, false, byItself), ...this.skills.forFiles(project.id, base, about, false, byItself), ...parts].map((r) => [r.key, r])).values()];
    // It comes with the file, so it is not said twice.
    if (tool === "Read") for (const r of all) if (r.byItself) had.add(as(r.key));
    const now = this.now();
    const stops = changes && (line === null || writes(line) || (line.hidden && WRITES_IN_SCRIPT.test(String(input.command))));
    const fresh = all.filter((r) => !had.has(as(r.opened)) && (!had.has(as(r.key)) || (stops && now - (stopped.get(as(r.key)) ?? -Infinity) < AT_ONCE_MS)));
    // Counted when the change goes through, not when it is stopped to be told about it.
    if (changes && !(stops && fresh.length > 0))
      for (const { must, opened } of all) if (must && !had.has(as(opened)) && !had.has(as(must.path)) && !owed.has(as(must.name))) owed.set(as(must.name), { ...must, who: as("").slice(0, -1), file: relative(base, about[0]!), asked: false });
    if (fresh.length === 0) return null;
    for (const r of fresh) {
      had.add(as(r.key));
      if (stops && !stopped.has(as(r.key))) stopped.set(as(r.key), now);
    }
    if (callId !== undefined) {
      this.given.set(callId, { titles: fresh.map((r) => r.title), stopped: stops });
      if (this.given.size > MOST_CALLS) this.given.delete(this.given.keys().next().value!);
    }
    const text = textOf(fresh);
    return stops ? { decision: "block", reason: `Not changed yet. This is written about such files, and you have not had it in view:\n\n${text}\n\nMake the change so that it follows this, then call the tool again. You are not stopped for it again.` } : { note: text };
  }
}

/** `python3 - <<EOF … open("a.py", "w") …`: agents change files like this too, and the checks can't see inside. */
const WRITES_IN_SCRIPT = /\bopen\([^)]*,\s*(mode=)?["'][wax]|\bwrite(_text|_bytes|File|FileSync)?\(|\bFile\.write\b/;
function inScript(command: string, cwd: string): { path: string; changes: boolean }[] {
  if (!WRITES_IN_SCRIPT.test(command)) return [];
  return [...new Set([...command.matchAll(/["'`]([\w@.~-]*(?:\/[\w@.~-]+)*\.\w{1,8})["'`]/g)].map((m) => resolve(cwd, m[1]!)))].map((path) => ({ path, changes: true }));
}

const textOf = (all: readonly ForFiles[]) => all.map((r) => r.text).join("\n\n");
const writes = (line: CommandLine) => line.commands.some((c) => c.writes.length > 0 || WRITERS.has(c.words[0] ?? ""));
