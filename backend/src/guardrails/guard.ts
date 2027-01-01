import { readFileSync } from "node:fs";
import { DIRECT } from "../tools/direct.ts";
import { homedir } from "node:os";
import { basename, join, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { ChatStore } from "../chats/store.ts";
import type { Thread } from "../chats/types.ts";
import type { Changes } from "../lib/changes.ts";
import { realPath } from "../lib/realPath.ts";
import { scriptsAt } from "../workspace/scripts.ts";
import { AppError } from "../lib/errors.ts";
import type { SessionAgent, ToolCall, ToolVerdict } from "../providers/types.ts";
import type { Closed } from "../lib/lock.ts";
import { titleOf } from "../../../shared/agentName.ts";
import { whoAnswers } from "../../../shared/providers.ts";
import type { SettingsStore } from "../settings/store.ts";
import { pathInside, readText, UnreadableFile, writeText } from "../skills/files.ts";
import { ALWAYS_FINE, asStarted } from "../skills/forClaude.ts";
import { ASK_MAIN, ASK_USER } from "../tools/askUser.ts";
import { CODE_MAP } from "../codemap/tool.ts";
import { PROBLEMS } from "../language/tool.ts";
import { MEMORY } from "../memory/tool.ts";
import { CHAT_NOTES } from "../workspace/chatNotes.ts";
import { gitDataOf, innerHere } from "../git/inner.ts";
import { tilde } from "../skills/places.ts";
import { active, actionFromText, BUILT_IN_GUARDRAILS, decide, type Active } from "./engine.ts";
import { Limits } from "./limits.ts";
import { readCommandLine } from "./shell.ts";
import { pathsOf, readRule, RuleError, type Rule } from "./rules.ts";
import type { GuardLevel, GuardrailList, GuardVerdict, StoppedAction } from "./types.ts";

const FILE = [".code", "guardrails.json"] as const;
const WEEK_MS = 7 * 24 * 60 * 60_000;
/** The same try again within this time is one line with a number. */
const AGAIN_MS = 10 * 60_000;

export interface GuardDeps {
  db: DatabaseSync;
  store: ChatStore;
  settings: SettingsStore;
  changes: Changes;
  dataDir: string;
}

interface RepoFile {
  never: string[];
  ask: string[];
}

/** All guardrails, and the one check that real actions and "Test an action" share. */
export class Guard {
  private readonly deps: GuardDeps;
  /** The agents a repo sees; set by whoever knows them. */
  agentsOf: (projectId: string | null) => (Pick<SessionAgent, "title" | "name" | "never" | "ask"> & { href: string })[] = () => [];
  /** One of them as it would work in a chat there: by itself or as a helper of the main agent. */
  testAs: (projectId: string | null, agent: string) => { agent: SessionAgent; helper: string | null } = () => {
    throw new AppError("not_found", "This agent is not there any more. Pick another one.");
  };
  /** What the user is asked about besides the guardrails: some folders for the chat's list, and getting a repo. Null = nothing to ask. */
  asksFirst: (threadId: string, call: ToolCall) => { words: string; reason: string } | null = () => null;
  /** Main folders of the repos a file belongs to, wherever it is. */
  rootsOf: (path: string) => string[] = () => [];
  readonly limits: Limits;

  constructor(deps: GuardDeps) {
    this.deps = deps;
    this.limits = new Limits(deps.db, deps.settings);
  }

  /**
   * Before every tool call of a chat. Refused ones are written down. Also for the words of the card when the user
   * is asked: `again` = this call was checked before, so it is not written down twice.
   */
  check(threadId: string, call: ToolCall, agent: SessionAgent | null, { again = false } = {}): GuardVerdict {
    const thread = this.deps.store.getThread(threadId);
    const project = thread ? this.deps.store.getProject(thread.projectId) : null;
    const root = project?.rootPath ?? null;
    const verdict = this.decide(call, agent, [...new Set([root, thread?.worktreePath ?? null].filter((r) => r !== null))], this.deps.store.foldersOf(threadId), this.scriptsOf(threadId));
    if (verdict.decision === "block") {
      if (!again) this.stopped(threadId, thread?.projectId ?? null, call.helper ? (agent?.helpers.find((h) => h.name === call.helper)?.title ?? titleOf(call.helper)) : (agent?.title ?? whoAnswers(thread?.model ?? "")), verdict);
      return verdict;
    }
    if (!thread || ALWAYS_FINE.includes(call.tool) || call.tool === ASK_USER || call.tool === DIRECT || call.tool === ASK_MAIN || call.tool === "SendMessage" || call.tool === CHAT_NOTES || call.tool === MEMORY || call.tool === CODE_MAP || call.tool === PROBLEMS) return verdict;
    const limit = this.limits.reached(threadId);
    const first = limit || verdict.decision !== "allow" || this.free.all ? null : this.asksFirst(threadId, call);
    if (first) return { ...verdict, decision: "ask", words: first.words, reason: first.reason, unsure: first.reason };
    if (!limit) return verdict;
    const n = plainNumber(limit.limit);
    return { ...verdict, decision: "ask", title: `${n} minutes in one chat`, scope: "global", reason: `This chat reached its limit of ${n} minutes. Go on?`, limit };
  }

  /** What the user opened for agents in Settings. */
  get free(): { secrets: boolean; all: boolean } {
    const { seeSecrets, allowAll } = this.deps.settings.get();
    return { secrets: seeSecrets || allowAll, all: allowAll };
  }

  /** For the provider: the same answer in its own words. */
  forProvider(threadId: string, call: ToolCall, agent: SessionAgent | null): ToolVerdict {
    const { decision, reason, limit } = this.check(threadId, call, agent);
    return decision === "allow" ? { decision } : { decision, reason, ...(limit ? { limit: true } : {}) };
  }

  /**
   * For the lock around a chat's process: what holds for everybody in it. Guardrails of a single helper are left out,
   * they all share that process. `needed` = programs the chat's own tools start with. `asks` false = the program may not
   * ask, so what the user wants to be asked about is closed too.
   */
  closed(thread: Pick<Thread, "projectId" | "worktreePath">, agent: SessionAgent | null, needed: readonly string[] = [], asks = true): Closed {
    if (this.free.all) return { roots: [], rules: [], free: true };
    const isClosed = (level: GuardLevel) => level === "never" || !asks;
    const root = this.deps.store.getProject(thread.projectId)?.rootPath ?? null;
    const roots = [...new Set([root, thread.worktreePath].filter((r) => r !== null))];
    const busy = new Set(needed.map((n) => basename(n)).flatMap((n) => (n === "npx" ? [n, "npm"] : n === "uvx" ? [n, "uv"] : [n])));
    const rules = [...this.globalRules(), ...roots.flatMap((r) => this.repoRules(r).rules), ...(agent ? agentRules(agent) : [])].flatMap((g) => (isClosed(g.level) && g.closes && !(g.closes.how === "run" && busy.has(g.closes.program)) ? [g.closes] : []));
    // The files that repos inside close, seen from the outer one. What may not be run there may still be needed in the others.
    for (const r of roots)
      for (const rel of innerHere(r))
        for (const { level, closes } of this.repoRules(join(r, rel)).rules) {
          if (!isClosed(level) || !closes || closes.how === "run") continue;
          const { how, path } = closes;
          if (/^[~/]/.test(path)) rules.push(closes);
          else rules.push(...[path, ...(path.includes("/") ? [] : [`**/${path}`])].map((p) => ({ how, path: `${rel}/${p}` })));
        }
    return { roots: root === null ? [] : [root], rules: [...new Map(rules.map((r) => [JSON.stringify(r), r])).values()] };
  }

  /** Where the scripts of the chat's repo lie: its agents write and run them without asking. */
  scriptsOf(threadId: string): string[] {
    const thread = this.deps.store.getThread(threadId);
    const project = thread ? this.deps.store.getProject(thread.projectId) : null;
    return project ? [scriptsAt(this.deps.dataDir, project)].flatMap((f) => [f, realPath(f)]) : [];
  }

  /** The user lets the chat go on past its limit. */
  more(threadId: string): void {
    this.limits.more(threadId);
  }

  /** "Test an action". Null project = only what holds for every repo, null agent = for every agent. */
  test(projectId: string | null, text: string, agent: string | null = null): GuardVerdict {
    const root = projectId === null ? null : this.root(projectId);
    const as = agent === null ? { agent: null, helper: null } : this.testAs(projectId, agent);
    return this.decide({ ...actionFromText(text), cwd: root ?? join(homedir(), "repo"), helper: as.helper }, as.agent, root === null ? [] : [root]);
  }

  list(projectId: string | null): GuardrailList {
    const root = projectId === null ? null : this.root(projectId);
    const repo = root === null ? { rules: [], broken: null } : this.repoRules(root);
    const plain = ({ matches: _, closes: __, ...g }: Active) => g;
    return { guardrails: [...BUILT_IN_GUARDRAILS, ...this.globalRules().map(plain), ...repo.rules.map(plain), ...this.agentsOf(projectId).flatMap((a) => agentRules(a).map((g) => ({ ...plain(g), href: a.href })))], broken: repo.broken };
  }

  /**
   * Add one (`id` null) or change one. `projectId` null = for every repo. A rule that stops everything is only
   * saved when the user is `sure`.
   */
  save(projectId: string | null, id: string | null, level: GuardLevel, text: string, sure: boolean): { saved: boolean } {
    let rule: Rule;
    try {
      rule = readRule(text);
    } catch (err) {
      throw err instanceof RuleError ? new AppError("bad_request", err.message) : err;
    }
    const inRepo = id === null ? projectId !== null : id.startsWith("repo:");
    const same = (inRepo ? this.repoRules(this.root(projectId!)).rules : this.globalRules()).find((g) => g.rule === rule.text && g.id !== id);
    if (same) throw new AppError("conflict", `"${same.title}" is already there${same.level === level ? "" : ` under "${same.level === "never" ? "Never" : "Ask me first"}". Change that one`}.`);
    if (rule.broad && !sure) return { saved: false };
    if (inRepo) {
      this.editRepoFile(projectId!, (file) => {
        const old = id === null ? null : fromRepoId(id);
        if (old && !file[old.level].includes(old.text)) throw gone();
        if (old && old.level === level) file[level] = file[level].map((t) => (t === old.text ? rule.text : t));
        else {
          if (old) file[old.level] = file[old.level].filter((t) => t !== old.text);
          file[level].push(rule.text);
        }
      });
    } else if (id === null) this.deps.db.prepare("INSERT INTO guardrails (level, rule) VALUES (?, ?)").run(level, rule.text);
    else if (Number(this.deps.db.prepare("UPDATE guardrails SET level = ?, rule = ? WHERE id = ?").run(level, rule.text, globalId(id)).changes) === 0) throw gone();
    this.deps.changes.tell("guardrails");
    return { saved: true };
  }

  /** Twice is fine: it is gone either way. */
  remove(projectId: string | null, id: string): void {
    if (id.startsWith("repo:")) {
      if (projectId === null) throw gone();
      const { level, text } = fromRepoId(id);
      this.editRepoFile(projectId, (file) => (file[level] = file[level].filter((t) => t !== text)));
    } else this.deps.db.prepare("DELETE FROM guardrails WHERE id = ?").run(globalId(id));
    this.deps.changes.tell("guardrails");
  }

  /** What was refused in the last seven days, the newest first. */
  lastWeek(): StoppedAction[] {
    const rows = this.deps.db
      .prepare(
        `SELECT s.*, p.title AS repo, t.title AS chat FROM guard_stops s LEFT JOIN projects p ON p.id = s.project_id LEFT JOIN threads t ON t.id = s.thread_id AND t.deleted_at IS NULL
         WHERE s.at > ? ORDER BY s.at DESC, s.id DESC LIMIT 100`,
      )
      .all(new Date(Date.now() - WEEK_MS).toISOString()) as Record<string, string | number | null>[];
    return rows.map((r) => ({ id: Number(r.id), at: String(r.at), agent: String(r.agent), words: String(r.words), guardrail: String(r.guardrail), repo: r.repo === null ? null : String(r.repo), chat: r.chat === null ? null : { id: String(r.thread_id), title: String(r.chat) }, times: Number(r.times) }));
  }

  private decide(call: ToolCall, given: SessionAgent | null, roots: readonly string[], folders: readonly string[] = [], scripts: readonly string[] = []): GuardVerdict {
    const { agent, above } = asStarted(given, call);
    const { db, dataDir, settings } = this.deps;
    const helper = agent?.helpers.find((h) => h.name === call.helper);
    // The repo's own folder and the chat's copy: taking a guardrail out in a branch doesn't switch it off. And the
    // repo of a helper that comes from another one.
    const looksIn = (agent?.repos ?? []).filter((r) => pathsOf({ ...call, line: null }).some((p) => p.path === r || p.path.startsWith(r + sep)));
    // A chat may look in any repo of the user; the guardrails there hold for it too.
    const touched = pathsOf({ ...call, line: typeof call.input.command === "string" ? readCommandLine(call.input.command) : null }).flatMap((p) => this.rootsOf(p.path));
    const all = [...new Set([...roots, ...touched, ...(helper?.root === undefined ? [] : [helper.root]), ...looksIn])];
    const repos = all.map((r) => this.repoRules(r));
    const jira = db.prepare("SELECT site FROM jira").get() as { site: string } | undefined;
    return decide(call, {
      guardrails: [...this.globalRules(), ...repos.flatMap((r) => r.rules), ...[agent, helper, ...above].flatMap((a) => (a ? agentRules(a) : []))],
      broken: repos.some((r) => r.broken !== null),
      agent,
      roots: all,
      jiraHost: jira ? (URL.parse(jira.site)?.hostname ?? null) : null,
      mainBranches: all.flatMap(mainBranch),
      free: this.free,
      own: { folder: dataDir, copies: settings.get().copiesFolder, open: folders, scripts },
    });
  }

  private root(projectId: string): string {
    const project = this.deps.store.getProject(projectId);
    if (!project) throw new AppError("not_found", "This repo is no longer in the list. Reload the page to see the current list.");
    return project.rootPath;
  }

  private globalRules(): Active[] {
    return (this.deps.db.prepare("SELECT id, level, rule FROM guardrails ORDER BY id").all() as { id: number; level: GuardLevel; rule: string }[]).map((r) => active(readRule(r.rule), { id: `every:${r.id}`, level: r.level, scope: "global", where: "Every repo" }));
  }

  private repoRules(root: string): { rules: Active[]; broken: GuardrailList["broken"] } {
    const where = root.split("/").at(-1)!;
    try {
      const file = readRepoFile(root);
      const rules = (["never", "ask"] as const).flatMap((level) => file[level].map((text) => active(readRule(text), { id: `repo:${level}:${text}`, level, scope: "repo", where })));
      return { rules, broken: null };
    } catch (err) {
      if (!(err instanceof RuleError || err instanceof UnreadableFile || err instanceof AppError)) console.error(`guardrails of ${root} could not be read`, err);
      const why = err instanceof RuleError || err instanceof UnreadableFile || err instanceof AppError ? err.message : "It could not be read.";
      return { rules: [], broken: { path: tilde(join(root, ...FILE)), why } };
    }
  }

  private editRepoFile(projectId: string, edit: (file: RepoFile) => void): void {
    const root = this.root(projectId);
    let file: RepoFile;
    try {
      file = readRepoFile(root);
    } catch (err) {
      throw new AppError("conflict", `The guardrail file of this repo can't be read, so nothing was changed. Fix ${tilde(join(root, ...FILE))} first. ${err instanceof Error && !(err instanceof SyntaxError) ? err.message : ""}`.trim());
    }
    edit(file);
    writeText(pathInside(root, FILE), `${JSON.stringify(file, null, 2)}\n`);
  }

  private stopped(threadId: string, projectId: string | null, agent: string, { words, title }: GuardVerdict): void {
    const { db, changes } = this.deps;
    const now = new Date();
    try {
      const before = new Date(now.getTime() - AGAIN_MS).toISOString();
      const again = db.prepare("UPDATE guard_stops SET times = times + 1, at = ? WHERE id = (SELECT id FROM guard_stops WHERE thread_id = ? AND agent = ? AND words = ? AND guardrail = ? AND at > ? ORDER BY id DESC LIMIT 1)").run(now.toISOString(), threadId, agent, words, title ?? "", before);
      if (Number(again.changes) === 0) db.prepare("INSERT INTO guard_stops (at, thread_id, project_id, agent, words, guardrail) VALUES (?, ?, ?, ?, ?, ?)").run(now.toISOString(), threadId, projectId, agent, words, title ?? "");
      changes.tell("guardrails");
    } catch (err) {
      console.error("could not write down a stopped action", err); // it is stopped all the same
    }
  }
}

const gone = () => new AppError("not_found", "This guardrail is not there any more. It may have been removed in another tab.");
const plainNumber = (n: number) => String(Math.round(n * 100) / 100);

function globalId(id: string): number {
  const n = Number(/^every:(\d+)$/.exec(id)?.[1]);
  if (!Number.isInteger(n)) throw new AppError("bad_request", "This guardrail can't be changed.");
  return n;
}
function fromRepoId(id: string): { level: GuardLevel; text: string } {
  const [, level, text] = /^repo:(never|ask):(.+)$/s.exec(id) ?? [];
  if (!level || !text) throw gone();
  return { level: level as GuardLevel, text };
}

const agentRules = ({ title, name, never, ask }: Pick<SessionAgent, "title" | "name" | "never" | "ask">): Active[] => [
  ...never.map((t) => active(readRule(t), { id: `agent:${name}:never:${t}`, level: "never", scope: "agent", where: title })),
  ...ask.map((t) => active(readRule(t), { id: `agent:${name}:ask:${t}`, level: "ask", scope: "agent", where: title })),
];

function readRepoFile(root: string): RepoFile {
  const text = readText(join(root, ...FILE));
  if (text === null) return { never: [], ask: [] };
  let given: unknown;
  try {
    given = JSON.parse(text);
  } catch {
    throw new UnreadableFile("It is not valid JSON. Look for a missing comma or quote.");
  }
  if (typeof given !== "object" || given === null || Array.isArray(given)) throw new UnreadableFile('It should hold two lists, "never" and "ask".');
  const file: RepoFile = { never: [], ask: [] };
  for (const [key, value] of Object.entries(given)) {
    if (key !== "never" && key !== "ask") throw new UnreadableFile(`It has a part called "${key.slice(0, 50)}" that is not known. Only "never" and "ask" are.`);
    if (!Array.isArray(value) || value.some((v) => typeof v !== "string")) throw new UnreadableFile(`"${key}" should be a list of texts, for example ["change migrations/old"].`);
    file[key] = (value as string[]).map((v) => readRule(v).text);
  }
  return file;
}

/** What GitHub calls the main branch of this repo, when it is known here. */
export function mainBranch(root: string): string[] {
  try {
    const name = /^ref: refs\/remotes\/origin\/(\S+)/.exec(readFileSync(join(gitDataOf(root), "refs/remotes/origin/HEAD"), "utf8"))?.[1];
    return name ? [name] : [];
  } catch {
    return [];
  }
}
