import { randomUUID } from "node:crypto";
import { isAbsolute, relative, sep } from "node:path";
import type { ChatStore } from "../chats/store.ts";
import { pathsOf } from "../guardrails/rules.ts";
import { readCommandLine } from "../guardrails/shell.ts";
import { realPath } from "../lib/realPath.ts";
import type { SessionAgent, ToolCall, ToolVerdict } from "../providers/types.ts";
import { GET_REPO } from "../rules/mapTool.ts";
import type { RepoMap } from "../rules/repoMap.ts";
import { OwnToolError } from "../tools/ownServer.ts";
import { PLAN } from "../tools/planTool.ts";
import { LOOKS, type Elsewhere } from "./elsewhere.ts";
import { ADD_FOLDER } from "./folders.ts";

const CHANGES_FILES = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
/** A command of only these has not looked into anything. */
const NO_LOOK = new Set(["cd", "ls", "pwd", "echo", "printf", "which", "true", "mdfind"]);

export interface OtherCodeDeps {
  store: ChatStore;
  elsewhere: Pick<Elsewhere, "find" | "stateOf" | "rootsOf">;
  map: Pick<RepoMap, "of" | "whole">;
  /** Where the code of a repo is on this computer. */
  folderOf: (repo: string) => string | null;
  /** The same clone as for `get_repo`. `step` = how far it is. */
  bring: (github: string, step: (words: string) => void) => Promise<string>;
}

interface Answer {
  runId: string | null;
  /** Repos that use something this answer is about. */
  named: Set<string>;
  told: boolean;
}

/**
 * The code of the repos connected to a chat's one: it is here before their helper starts, and a repo that uses the
 * same thing is not left out without a word. Both happen whatever the agents were told.
 */
export class OtherCode {
  private readonly deps: OtherCodeDeps;
  private readonly answers = new Map<string, Answer>();
  /** By chat: repos whose code somebody looked into, and those whose helper was started. */
  private readonly opened = new Map<string, Set<string>>();
  private readonly started = new Map<string, Set<string>>();
  /** By chat and helper: what it is told about its folder when it starts. */
  private readonly folders = new Map<string, string>();
  /** Why the code of a repo could not be fetched. */
  private readonly missing = new Map<string, string>();

  constructor(deps: OtherCodeDeps) {
    this.deps = deps;
  }

  /** Before each call of a chat, with what the other checks said. */
  async check(threadId: string, agent: SessionAgent | null, call: ToolCall, checked: () => ToolVerdict | Promise<ToolVerdict>): Promise<ToolVerdict> {
    const verdict = await checked();
    if (verdict.decision === "block") return verdict;
    const starts = (call.tool === "Agent" || call.tool === "Task") && typeof call.input.subagent_type === "string" ? agent?.helpers.find((h) => h.name === call.input.subagent_type) : undefined;
    const goesOn = call.helper === null && (call.tool === PLAN || call.tool === ADD_FOLDER || CHANGES_FILES.has(call.tool) || starts?.uses.includes("change") === true);
    const open = goesOn ? this.takeOpen(threadId, new Set([...this.of(this.opened, threadId), ...this.of(this.started, threadId)])) : [];
    if (open.length > 0) return { decision: "block", reason: `Blocked: not yet. ${this.list(open)}\nLook there first: start their helpers together, or read the lines yourself. If you leave one out, say so in your answer, for each by name: not checked, and why. Then do this again; it is not stopped a second time.` };
    this.saw(threadId, call);
    if (starts?.repo === undefined) return verdict;
    const said = await this.ready(threadId, starts.repo, starts.name);
    return { ...verdict, note: [verdict.note, said].filter(Boolean).join("\n\n") };
  }

  /** What a helper of another repo is told when it starts. */
  told(threadId: string, helper: string | undefined): string | null {
    return (helper !== undefined && this.folders.get(`${threadId}\n${helper}`)) || null;
  }

  /** `connections` said that these use what was asked for. */
  named(threadId: string, repos: readonly string[]): void {
    if (repos.length < 2) return;
    const { named } = this.answer(threadId);
    const own = this.ownRepo(threadId);
    for (const r of repos) if (r !== own) named.add(r);
  }

  /** The answer is about to end with `text`. What is left out is said once; null = it may end. */
  ending(threadId: string, text: string): string | null {
    const open = this.takeOpen(threadId, this.of(this.opened, threadId), text);
    this.answers.delete(threadId);
    if (open.length === 0) return null;
    return `Before you end: ${this.list(open)}\nYour answer doesn't name them. Look there now if it matters for what was asked, or add one line for each: not checked, and why. Write only what is new; the user has the rest already.`;
  }

  /** Runs something that takes a while, with one line about it in the chat. */
  async showing<T>(threadId: string, begins: string, work: (step: (words: string) => void) => Promise<T>, ends: (done: T | null, why: string) => string): Promise<T> {
    const run = this.running(threadId);
    const id = `${run ?? ""}:code-${randomUUID()}`;
    const say = (text: string) => {
      try {
        if (run !== null) this.deps.store.upsertItem({ id, threadId, runId: run, type: "notice", status: "completed", text, payload: { progress: true } });
      } catch (err) {
        console.error("could not say how far a repo is", err); // the chat may be gone
      }
    };
    say(begins);
    try {
      const done = await work((words) => say(`${begins} ${words}`));
      say(ends(done, ""));
      return done;
    } catch (err) {
      say(ends(null, err instanceof OwnToolError ? err.message : "Something went wrong."));
      throw err;
    }
  }

  /** The whole repo, from GitHub. */
  bring(threadId: string, github: string): Promise<string> {
    const name = github.split("/")[1]!;
    return this.showing(threadId, `Getting the code of ${name} from GitHub.`, (step) => this.deps.bring(github, step), (folder, why) => (folder === null ? `The code of ${name} could not be fetched. ${forUser(why)}` : `Got the code of ${name} from GitHub.`));
  }

  /** Only some files of it. */
  files<T extends { files: readonly string[] }>(threadId: string, { name }: { name: string }, work: () => Promise<T>): Promise<T> {
    return this.showing(threadId, `Getting files of ${name} from GitHub.`, work, (got, why) => (got === null ? `The files of ${name} could not be fetched. ${/^.*?[.](?=\s|$)/.exec(why)?.[0] ?? ""}` : `Got ${got.files.length === 1 ? "1 file" : `${got.files.length} files`} of ${name} from GitHub.`));
  }

  /** Its code is here before the helper begins. The result is for the agent that starts it. */
  private async ready(threadId: string, repo: string, helper: string): Promise<string> {
    const { folderOf, elsewhere } = this.deps;
    this.of(this.started, threadId).add(repo);
    const tell = (text: string) => void this.folders.set(`${threadId}\n${helper}`, text);
    let root = folderOf(repo);
    let came = false;
    try {
      const github = this.deps.map.whole().repos.find((r) => r.name === repo)?.github ?? null;
      if (root === null) {
        if (github === null) throw new OwnToolError("The skills repo doesn't say where it is on GitHub.");
        root = await this.bring(threadId, github);
        came = true;
      }
      const [owner, name] = github?.split("/") ?? [];
      const state = await elsewhere.stateOf(root, owner && name && !came ? { host: "github.com", owner, name } : null);
      this.missing.delete(repo);
      tell(`The code of ${repo} is in ${root}. ${state} Only read there.`);
      return `The code of ${repo} is in ${root}${came ? ", fetched just now" : ""}; its helper knows that. ${state}`.trim();
    } catch (err) {
      if (!(err instanceof OwnToolError)) console.error(`the code of ${repo} could not be made ready`, err);
      const why = err instanceof OwnToolError ? err.message : "Something went wrong.";
      this.missing.set(repo, why);
      tell(`The code of ${repo} is not on this computer and could not be fetched: ${why} Work from its pages, and say in your answer that the code was not checked and why.`);
      return `The code of ${repo} could not be fetched: ${why} Its helper works from the pages only. Say in your answer to the user that the code of ${repo} was not checked, and why.`;
    }
  }

  private saw(threadId: string, call: ToolCall): void {
    const { store, map, folderOf, elsewhere } = this.deps;
    if (call.tool === ADD_FOLDER || call.tool === GET_REPO) {
      // It works there next; fetching alone is no look.
      if (call.tool === ADD_FOLDER) this.of(this.opened, threadId).add(this.nameOf(String(call.input.folder ?? "")));
      return;
    }
    const line = typeof call.input.command === "string" ? readCommandLine(call.input.command) : null;
    if (line?.commands.every((c) => NO_LOOK.has(c.words[0]!))) return;
    const paths = pathsOf({ tool: call.tool, input: call.input, cwd: call.cwd, line });
    const { named } = this.answer(threadId);
    const thread = store.getThread(threadId);
    if (CHANGES_FILES.has(call.tool) && thread) {
      // It changes a file in which the team wrote down that something shared is used.
      const { facts, neighbours } = map.of(thread.projectId);
      const base = thread.worktreePath ?? call.cwd;
      const files = paths.map((p) => relative(realPath(base), realPath(p.path))).filter((f) => !f.startsWith("..") && !isAbsolute(f));
      const shared = new Set(facts?.connections.filter((c) => c.files.some((f) => files.includes(f.replace(/:[\d,-]+$/, "")))).map((c) => c.id));
      for (const n of neighbours) if (n.through.some((c) => shared.has(c.id))) named.add(n.name);
    }
    if (paths.length === 0) return;
    const roots = [...new Set(paths.flatMap((p) => elsewhere.rootsOf(p.path)))].map((r) => realPath(r));
    if (roots.length === 0) return;
    const opened = this.of(this.opened, threadId);
    for (const { name, github } of map.whole().repos) {
      if (opened.has(name)) continue;
      const folder = folderOf(name);
      const some = github === null ? null : `${sep}${LOOKS}${sep}${threadId}${sep}${github.replace("/", "-")}`.toLowerCase();
      if (roots.some((r) => (folder !== null && r === realPath(folder)) || (some !== null && r.toLowerCase().endsWith(some)))) opened.add(name);
    }
  }

  /** Repos that use it and nobody looked at; only once in an answer. */
  private takeOpen(threadId: string, seen: ReadonlySet<string>, text = ""): string[] {
    const answer = this.answer(threadId);
    if (answer.told) return [];
    const open = [...answer.named].filter((r) => !seen.has(r) && !names(text, r));
    if (open.length > 0) answer.told = true;
    return open;
  }

  private list(repos: readonly string[]): string {
    return `These repos use the same thing, as the team wrote it down, and nobody looked into their code in this chat:\n${repos.map((r) => `- ${r}: ${this.deps.folderOf(r) ?? `not on this computer${this.missing.has(r) ? `, and it could not be fetched: ${this.missing.get(r)}` : `; its helper gets it, or ${GET_REPO}`}`}`).join("\n")}`;
  }

  private nameOf(given: string): string {
    try {
      const { name, github } = this.deps.elsewhere.find(given);
      const full = github && `${github.owner}/${github.name}`.toLowerCase();
      return this.deps.map.whole().repos.find((r) => r.github?.toLowerCase() === full)?.name ?? name;
    } catch {
      return given;
    }
  }

  private ownRepo(threadId: string): string | null {
    const thread = this.deps.store.getThread(threadId);
    return (thread && this.deps.map.of(thread.projectId).facts?.name) ?? null;
  }

  private answer(threadId: string): Answer {
    const runId = this.running(threadId);
    let answer = this.answers.get(threadId);
    if (!answer || answer.runId !== runId) this.answers.set(threadId, (answer = { runId, named: new Set(), told: false }));
    return answer;
  }

  private running(threadId: string): string | null {
    const row = this.deps.store.db.prepare("SELECT id FROM runs WHERE thread_id = ? AND status IN ('running', 'waiting') ORDER BY ordinal DESC LIMIT 1").get(threadId) as { id: string } | undefined;
    return row?.id ?? null;
  }

  private of(all: Map<string, Set<string>>, threadId: string): Set<string> {
    let set = all.get(threadId);
    if (!set) all.set(threadId, (set = new Set()));
    return set;
  }
}

/** As a word of its own. */
function names(text: string, name: string): boolean {
  const plain = name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^\\w-])${plain}(?![\\w-])`).test(text.toLowerCase());
}

/** Without what is meant for the agent. */
const forUser = (why: string) => why.replace(/^It could not be fetched\. /, "").replace(/ Work from its pages instead and say so\.$/, "").replace(/ Tell the user\.$/, "");
