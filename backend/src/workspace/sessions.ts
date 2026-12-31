import { randomUUID } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { AGENT_OF } from "../../../shared/modes.ts";
import { claudes } from "../../../shared/providers.ts";
import { WITHOUT_REPO } from "../../../shared/withoutRepo.ts";
import type { Attachment, Bringing, ClaudeSessionLine, ClaudeSessions, OpenIn, RepoName, SessionPlace } from "../../../shared/work.ts";
import { OLD_NAME } from "../lib/oldName.ts";
import type { Attachments } from "../chats/attachments.ts";
import { MAX_FILES } from "../chats/attachments.ts";
import { type ChatStore, threadNotFound } from "../chats/store.ts";
import { copyHistory, idsInSession, runsUpTo } from "../chats/fork.ts";
import { TerminalRuns, type ReadTurn } from "../chats/terminalRuns.ts";
import { turnItems } from "../chats/turnItems.ts";
import type { Thread } from "../chats/types.ts";
import type { Branches, Reserved } from "../git/branches.ts";
import type { Clones } from "../git/clones.ts";
import { repoKey } from "../git/remote.ts";
import { cloneAt, worktreesOf, type CloneAt } from "../lib/clone.ts";
import { AppError } from "../lib/errors.ts";
import { openProject } from "../lib/folders.ts";
import { KeyedLock } from "../lib/keyedLock.ts";
import { realPath } from "../lib/realPath.ts";
import { CLAUDE_MODELS } from "../providers/claude/models.ts";
import { claudeFolder, findSession, isIn, SessionList, type SessionAbout, type SessionFile } from "../providers/claude/sessions/files.ts";
import { forkAfter } from "../providers/claude/sessions/fork.ts";
import { openElsewhere } from "../providers/claude/sessions/open.ts";
import { HelperFiles, readTurns, type Place, type Turn } from "../providers/claude/sessions/read.ts";
import type { RunManager } from "../runs/RunManager.ts";
import { tilde } from "../skills/places.ts";
import type { Team } from "../team.ts";
import { MODES, PLAIN } from "./chats.ts";

const NOT_THERE = "This session is no longer on this computer. Claude Code deletes old ones after a while. Pick another one, or start a new chat.";
const NOT_READABLE = "What was said in this session could not be read. Go on with it in the terminal, or start a new chat.";
const SPLIT = "In the terminal it went on from an earlier message. Claude does not know what was said here after that.";
const LEFT_OUT = "More was said in the terminal before this than is shown here. Claude knows all of it.";
/** What is written into a chat at once when it was used in the terminal for long. */
/** How Claude Code calls the app in what it writes. */
const OURS = ["z7-code", OLD_NAME];
const NEWS_MAX = 100;
/** How long it is still said what was brought in. */
const TOLD_MS = 10 * 60_000;
const TELL_MS = 200;
const THROWAWAY = [...new Set(["/tmp", "/private/tmp", "/private/var/folders", tmpdir(), realPath(tmpdir())])];

export interface SessionsDeps {
  db: DatabaseSync;
  store: ChatStore;
  branches: Branches;
  clones: Pick<Clones, "coming">;
  attachments: Attachments;
  team: Team;
  runs: () => RunManager;
  /** What a folder is on GitHub. */
  nameAt: (folder: string) => Promise<RepoName | null>;
  /** Where Claude Code keeps its sessions; tests have their own. */
  env?: NodeJS.ProcessEnv | undefined;
}

/** Which repo a session belongs to. */
interface Belongs {
  /** The clone its folder is in, or was in. */
  at: CloneAt | null;
  /** The same repo on GitHub, in whatever folder. */
  key: string | null;
  /** The repo in the list that is this clone, or that is known to have been there. */
  project: string | null;
  /** The main folder of all that, or the folder itself. */
  place: string;
}

/** What stays the same from one to the next when many are brought in, or two hundred would take a minute. */
interface Many {
  places: Awaited<ReturnType<Sessions["places"]>> | null;
  /** What git said about a folder. */
  at: Map<string, Reserved>;
}

interface Job extends Bringing {
  queue: { id: string; projectId: string | null }[];
  endedAt: number;
}

/**
 * The sessions of Claude Code on this computer. A chat of the app is one of them too: the same file in Claude's own folder, so the
 * terminal and the app can take turns. That file is only read here; Claude Code alone writes in it.
 */
export class Sessions {
  private readonly deps: SessionsDeps;
  private readonly list: SessionList;
  private readonly runs: TerminalRuns;
  private readonly lock = new KeyedLock();
  /** How the file of a chat's session was when it was read last. */
  private readonly seen = new Map<string, string>();
  /** Folders nobody comes back to. Where Claude's own folder is in one of them, it is a try or a test. */
  private readonly temporary: string[];
  private job: Job | null = null;
  private atWork: Promise<void> = Promise.resolve();

  constructor(deps: SessionsDeps) {
    this.deps = deps;
    this.temporary = THROWAWAY.filter((t) => !isIn(realPath(claudeFolder(deps.env)), t));
    this.list = new SessionList(deps.env);
    this.runs = new TerminalRuns(deps.store);
  }

  // ---------- which there are ----------

  /** All of them, but not those the app began itself. `repo` = whose are wanted; one that is only on GitHub by its name; `onlyHere` = the others are only counted. */
  async all(repo: string | RepoName | null, onlyHere = false): Promise<ClaudeSessions> {
    const { store } = this.deps;
    const [found, look] = await Promise.all([this.list.all(), this.places()]);
    const project = typeof repo === "string" ? store.getProject(repo) : null;
    const isHere = look.isFor(repo);
    const root = project && realPath(project.rootPath);
    const chats = this.chats();
    const places = new Map<string, SessionPlace>();
    const sessions: ClaudeSessionLine[] = [];
    // Thousands ran in the same few folders: each is looked at once.
    const folders = new Map<string, { folder: string; gone: boolean }>();
    const at = (given: string) => {
      const known = folders.get(given);
      if (known) return known;
      const folder = realPath(given);
      const is = { folder, gone: !existsSync(folder) };
      folders.set(given, is);
      return is;
    };
    let temporary = 0;
    let elsewhere = 0;
    for (const s of found) {
      if (s.begunBy !== null && OURS.includes(s.begunBy)) continue;
      const { folder, gone } = at(s.folder);
      const belongs = await look.of(folder);
      const here = isHere(belongs);
      if (this.isTemporary(folder) && !(here && root && this.isTemporary(root))) {
        temporary += 1;
        continue;
      }
      if (onlyHere && !here) {
        elsewhere += 1;
        continue;
      }
      const place = tilde(belongs.place);
      if (!places.has(place)) {
        const home = look.homeOf(belongs);
        places.set(place, { folder: place, repo: home?.title ?? null, goes: home ? "repo" : belongs.at ? "new" : "none" });
      }
      sessions.push({ id: s.id, title: s.title, lastUsedAt: s.lastUsedAt, folder: tilde(folder), place, here, gone, branch: s.branch, messages: s.messages, threadId: chats.get(s.id) ?? null });
    }
    return { root: root && tilde(root), sessions, elsewhere, places: [...places.values()], temporary };
  }

  private chats(): Map<string, string> {
    return new Map((this.deps.db.prepare("SELECT claude_session_id AS session, id FROM threads WHERE deleted_at IS NULL AND claude_session_id IS NOT NULL").all() as { session: string; id: string }[]).map((t) => [t.session, t.id]));
  }
  private isTemporary(folder: string): boolean {
    return this.temporary.some((t) => isIn(folder, t));
  }

  /** Tells for each folder which repo it belongs to. The same repo counts wherever it was cloned to. */
  private async places() {
    const { store, db, clones, nameAt } = this.deps;
    const keyAt = async (folder: string) => {
      const name = await nameAt(folder);
      return name && repoKey(name);
    };
    const stored = new Map((db.prepare("SELECT id, repo_key FROM projects").all() as { id: string; repo_key: string | null }[]).map((r) => [r.id, r.repo_key?.toLowerCase() ?? null]));
    const projects = await Promise.all(store.listProjects().map(async ({ id, title, rootPath }) => {
      const root = realPath(rootPath);
      const at = clones.coming(id) ? null : cloneAt(root);
      const is = at?.top === root ? at : null;
      return { id, title, root, data: is?.data ?? null, key: (is && (await keyAt(root))) ?? stored.get(id) ?? null };
    }));
    const keys = new Map<string, Promise<string | null>>();
    const known = new Map<string, Belongs>();

    /** Where repos of the list, their copies and worktrees were, for what is gone now. */
    let paths: { path: string; project: string | null; key: string | null }[] | null = null;
    const pathsKnown = () => {
      if (paths) return paths;
      const keyOf = new Map(projects.map((p) => [p.id, p.key]));
      const rows = [
        ...projects.flatMap((p) => [p.root, ...(p.data === null ? [] : worktreesOf(p.data))].map((path) => ({ path, project: p.id }))),
        ...(db.prepare("SELECT path, project_id AS project FROM copies UNION SELECT worktree_path, project_id FROM threads WHERE worktree_path IS NOT NULL UNION SELECT root_path, id FROM projects WHERE root_path <> ''").all() as { path: string; project: string }[]),
      ];
      return (paths = rows.filter((r) => r.project !== WITHOUT_REPO).map((r) => ({ path: realPath(r.path), project: keyOf.has(r.project) ? r.project : null, key: keyOf.get(r.project) ?? stored.get(r.project) ?? null })));
    };
    const wasIn = (folder: string) => {
      const over = pathsKnown().filter((k) => isIn(folder, k.path)).toSorted((a, b) => b.path.length - a.path.length || Number(b.project !== null) - Number(a.project !== null))[0];
      if (over) return over;
      // A worktree that was moved keeps its name.
      const named = pathsKnown().filter((k) => k.project !== null && basename(k.path) === basename(folder) && !projects.some((p) => p.root === k.path));
      return new Set(named.map((n) => n.project)).size === 1 ? { ...named[0]!, path: folder } : null;
    };

    const look = async (folder: string): Promise<Belongs> => {
      const at = cloneAt(folder);
      const was = existsSync(folder) ? null : wasIn(folder);
      if (was && (at === null || at.top.length < was.path.length)) return { at: null, key: was.key, project: was.project, place: projects.find((p) => p.id === was.project)?.root ?? was.path };
      if (at === null) return { at, key: null, project: null, place: /^(.+?)\/\.claude\/worktrees\//.exec(folder)?.[1] ?? folder };
      if (!keys.has(at.data)) keys.set(at.data, keyAt(at.main));
      return { at, key: (await keys.get(at.data)) ?? null, project: projects.find((p) => p.data === at.data)?.id ?? null, place: at.main };
    };
    return {
      of: async (folder: string) => {
        const have = known.get(folder);
        if (have) return have;
        const is = await look(folder);
        known.set(folder, is);
        return is;
      },
      isFor: (repo: string | RepoName | null) => {
        const id = typeof repo === "string" ? repo : null;
        const key = repo === null ? null : typeof repo === "string" ? (projects.find((p) => p.id === repo)?.key ?? null) : repoKey(repo);
        return (b: Belongs) => (id !== null && b.project === id) || (key !== null && b.key === key);
      },
      /** The repo in the list its chats go to: this very clone, else another one of the same repo. */
      homeOf: (b: Belongs) => projects.find((p) => p.id === b.project) ?? (b.key === null ? undefined : (projects.filter((p) => p.key === b.key).toSorted((x, y) => Number(y.data !== null) - Number(x.data !== null))[0])) ?? null,
      has: (id: string) => id === WITHOUT_REPO || projects.some((p) => p.id === id),
      /** Undefined: it was not in the list. */
      dataOf: (id: string) => projects.find((p) => p.id === id)?.data,
    };
  }

  // ---------- a session becomes a chat ----------

  /**
   * Nothing is asked of Claude: the chat shows what was said, and the next message goes on in the same session.
   * `projectId` null = wherever it belongs. `many` = one of a lot: nobody is asked, and it stands where it was used last.
   */
  open(projectId: string | null, sessionId: string, place: "copy" | "own" | null, many?: Many): Promise<{ threadId: string }> {
    const { store, branches, team } = this.deps;
    return this.lock.run(sessionId, async () => {
      const known = this.chats().get(sessionId);
      if (known !== undefined) return { threadId: known };
      if (projectId !== null && !store.getProject(projectId)) throw new AppError("not_found", "This repo is no longer in the list. Reload the page to see the current list.");
      const file = await findSession(sessionId, this.deps.env);
      const about = file && (await this.list.about(file));
      if (!file || !about) throw new AppError("not_found", NOT_THERE);
      const folder = realPath(about.folder);
      const look = many?.places ?? (await this.places());
      if (many) many.places = look;
      const belongs = await look.of(folder);
      if (projectId !== null && !look.isFor(projectId)(belongs)) throw new AppError("not_found", NOT_THERE);
      const there = existsSync(folder);
      if (there) mayRead(folder);
      const { turns, older } = await this.read(file, {});
      if (turns.length === 0) throw new AppError("conflict", NOT_READABLE);

      const id = projectId ?? look.homeOf(belongs)?.id ?? (belongs.at ? this.addRepo(belongs.at.main) : WITHOUT_REPO);
      if (many && !look.has(id)) many.places = null;
      const plain = id === WITHOUT_REPO;
      const agent = plain ? null : team.agents.snapshot(id, AGENT_OF.brainstorm);
      const at = plain ? { kind: "existing" as const, branch: null, path: there ? folder : null, base: null } : await this.placeFor(id, about, folder, belongs, place ?? (many ? "own" : null), many?.at);
      let thread = store.createThread({
        projectId: id,
        title: about.title.slice(0, 200),
        // The conversation is Claude's.
        model: claudes(agent?.model) ?? store.getProject(id)?.defaultModel ?? CLAUDE_MODELS[0]!.id,
        // Whatever it was allowed in the terminal: here it asks first until the user picks another way.
        ...(plain ? PLAIN : { ...MODES.brainstorm, mode: "brainstorm" as const, agentType: AGENT_OF.brainstorm, agentSnapshot: agent }),
        workspaceKind: at.kind,
        branch: at.branch,
        worktreePath: at.path,
        baseRef: at.base,
      });
      const asOld = () => many && store.setLastUsed(thread.id, about.lastUsedAt);
      asOld();
      try {
        if (at.path === null || !many?.at.has(at.path)) await branches.follow(thread.id);
        thread = store.setClaudeSession(thread.id, sessionId, true);
        asOld();
        const read = await this.itemsOf(thread.id, file, turns);
        const last = read.at(-1)!;
        const own = look.dataOf(id);
        if (plain && !there) addNotice(last, "folder", `The folder of this session is gone: ${tilde(folder)}. Claude still knows what was said and goes on in an empty folder.`);
        else if (!there && at.kind === "existing") addNotice(last, "folder", `The folder of this session is gone: ${tilde(folder)}. Claude still knows what was said and goes on in ${tilde(at.path ?? "")}.`);
        else if (belongs.at && own !== undefined && own !== belongs.at.data) addNotice(last, "folder", `This ran in ${tilde(belongs.at.top)}, another folder with this repo. Claude goes on there.`);
        const now = at.path === null ? null : (thread.branch ?? thread.baseRef);
        if (about.branch !== null && now !== null && now !== about.branch) addNotice(last, "branch", `This was on the branch ${about.branch}. Its folder is on ${now} now, and Claude goes on there.`);
        if (at.kind === "existing" && at.path !== null) many?.at.set(at.path, { ...at, branch: thread.branch, base: thread.baseRef });
        this.runs.before(thread.id, read, older);
        this.seen.set(thread.id, keyOf(file));
      } catch (err) {
        store.deleteThread(thread.id);
        if (at.kind === "new" && at.path !== null) await branches.release(at.path, null);
        throw err;
      }
      return { threadId: thread.id };
    });
  }

  private addRepo(folder: string): string {
    const { id } = openProject(this.deps.store, folder);
    this.deps.team.changes.tell("repos");
    return id;
  }

  private async placeFor(projectId: string, about: SessionAbout, folder: string, { at }: Belongs, place: "copy" | "own" | null, asked?: Many["at"]): Promise<Reserved> {
    const { branches, db, store } = this.deps;
    const root = store.getProject(projectId)!.rootPath;
    const own = () => asked?.get(root) ?? branches.reserve(projectId, { here: true });
    const copies = (db.prepare("SELECT path FROM copies WHERE project_id = ?").all(projectId) as { path: string }[]).filter((c) => isIn(folder, realPath(c.path)));
    const copy = copies[0] && branches.copyAt(copies[0].path);
    // One of the app's own is made again from its branch when it is gone.
    if (copy) return { kind: "new", branch: copy.branch, path: copy.path, base: copy.baseBranch };
    if (existsSync(folder) && at) return at.top === realPath(root) ? own() : (asked?.get(at.top) ?? { kind: "existing", branch: null, path: at.top, base: null });
    if (place === "own") return own();
    if (place === null) throw new AppError("conflict", `The folder of this session is gone: ${tilde(about.folder)}. Pick where Claude should go on.`);
    try {
      if (about.branch !== null) return await branches.reserve(projectId, { branch: about.branch });
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      // It is the main branch, is open elsewhere or is gone: a new one then.
    }
    return branches.reserve(projectId, { new: null });
  }

  // ---------- many at once ----------

  /** More of them while it is at it: they come after the others. */
  bring(projectId: string | null, ids: readonly string[]): Bringing {
    if (!this.job?.running) {
      this.job = { total: 0, done: 0, failed: [], running: true, stopped: false, queue: [], endedAt: 0 };
      this.atWork = this.work(this.job);
    }
    const { job } = this;
    const waiting = new Set(job.queue.map((q) => q.id));
    const more = [...new Set(ids)].filter((id) => !waiting.has(id));
    job.stopped = false;
    job.queue.push(...more.map((id) => ({ id, projectId })));
    job.total += more.length;
    this.deps.team.changes.tell("sessions");
    return this.bringing()!;
  }

  private async work(job: Job): Promise<void> {
    const { changes } = this.deps.team;
    const asked: Many = { places: null, at: new Map() };
    let told = 0;
    // The first one begins after whoever asked has the answer.
    await new Promise((r) => setImmediate(r));
    for (let next = job.queue.shift(); next !== undefined; next = job.queue.shift()) {
      try {
        await this.open(next.projectId, next.id, null, asked);
        job.done += 1;
      } catch (err) {
        if (!(err instanceof AppError)) console.error(`could not bring in the session ${next.id}`, err);
        const file = await findSession(next.id, this.deps.env).catch(() => null);
        const about = file && (await this.list.about(file).catch(() => null));
        job.failed.push({ id: next.id, title: about?.title ?? "A session", why: err instanceof AppError ? err.message : "Something went wrong. Try it again." });
      }
      if (Date.now() - told > TELL_MS) {
        told = Date.now();
        changes.tell("sessions");
      }
    }
    job.running = false;
    job.endedAt = Date.now();
    changes.tell("sessions");
    // The list of what there is asks again: these are chats now.
    changes.tell("repos");
  }

  bringing(): Bringing | null {
    const { job } = this;
    if (job === null || (!job.running && Date.now() - job.endedAt > TOLD_MS)) return null;
    const { total, done, failed, running, stopped } = job;
    return { total, done, failed, running, stopped };
  }

  stop(): void {
    if (this.job?.running) {
      this.job.stopped = true;
      this.job.queue = [];
    } else this.job = null;
    this.deps.team.changes.tell("sessions");
  }
  /** When the one it is at is done. */
  brought(): Promise<void> {
    return this.atWork;
  }

  // ---------- reading ----------

  private async read(file: SessionFile, from: { from?: Place; until?: (uuid: string) => boolean; turns?: number }) {
    try {
      const found = await readTurns(file, from);
      return { ...found, turns: found.turns.filter(isSaid) };
    } catch (err) {
      console.error(`could not read claude's session ${file.id}`, err);
      throw new AppError("internal", NOT_READABLE);
    }
  }

  private async itemsOf(threadId: string, file: SessionFile, turns: readonly Turn[]): Promise<ReadTurn[]> {
    const helpers = new HelperFiles(file);
    const out: ReadTurn[] = [];
    for (const turn of turns) {
      const runId = randomUUID();
      out.push({ runId, turn, attachments: this.pictures(threadId, turn), items: await turnItems(turn, { id: runId, threadId }, helpers) });
    }
    return out;
  }

  private pictures(threadId: string, { pictures }: Turn): unknown[] {
    const { attachments } = this.deps;
    return pictures.slice(0, MAX_FILES).flatMap(({ mediaType, data }, i) => {
      try {
        return attachments.claim([attachments.add(`Picture ${i + 1}.${mediaType.split("/")[1]}`, Buffer.from(data, "base64")).id], threadId);
      } catch (err) {
        console.error(`could not keep a picture of chat ${threadId}`, err);
        return [];
      }
    });
  }

  /** The next older messages come into the chat. */
  loadOlder(threadId: string): Promise<void> {
    return this.lock.run(threadId, async () => {
      for (let place = this.runs.older(threadId); place !== null; ) {
        const file = await this.fileOf(threadId);
        if (file === null || file.bytes < place.end) return this.runs.keepOlder(threadId, null);
        const { turns, older } = await this.read(file, { from: place });
        this.runs.before(threadId, await this.itemsOf(threadId, file, turns), older);
        if (turns.length > 0) return;
        place = older;
      }
    });
  }
  hasOlder(threadId: string): boolean {
    return this.runs.older(threadId) !== null;
  }

  private async fileOf(threadId: string): Promise<SessionFile | null> {
    const id = this.sessionOf(this.deps.store.getThread(threadId));
    return id === null ? null : findSession(id, this.deps.env);
  }
  /** Until its copy is made, a chat is still at the session it is copied from. */
  private sessionOf(thread: Thread | null): string | null {
    if (thread === null || (thread.claudeSessionId !== null && this.deps.store.programOf(thread.claudeSessionId) !== "claude")) return null;
    return thread.claudeSessionReady && thread.claudeSessionId !== null ? thread.claudeSessionId : this.deps.store.copyOf(thread.id);
  }

  // ---------- taking turns with the terminal ----------

  /** Who else has the session of this chat open. Nobody, once it goes on in a copy. */
  async openIn(threadId: string): Promise<OpenIn | null> {
    const thread = this.deps.store.getThread(threadId);
    if (!thread?.claudeSessionReady || thread.claudeSessionId === null) return null;
    return openElsewhere(thread.claudeSessionId, { ...(this.deps.env === undefined ? {} : { env: this.deps.env }), ownUntil: this.runs.ownUntil(threadId) });
  }

  /** Before Claude gets a message. What can't be read holds nothing up. */
  async beforeMessage(threadId: string): Promise<{ free: boolean; news: boolean }> {
    try {
      const free = (await this.openIn(threadId)) === null;
      return { free, news: await this.catchUp(threadId) };
    } catch (err) {
      console.error(`could not look what was said elsewhere in chat ${threadId}`, err);
      return { free: true, news: false };
    }
  }

  /** The page shows this chat. */
  async look(threadId: string): Promise<{ openIn: OpenIn | null }> {
    const { runs, store } = this.deps;
    if (!store.getThread(threadId)) throw threadNotFound();
    if (runs().isAnswering(threadId)) return { openIn: null };
    const openIn = await this.openIn(threadId);
    if (!runs().isAnswering(threadId) && (await this.catchUp(threadId))) await runs().forget(threadId);
    return { openIn };
  }

  /** Writes what was said in the terminal since into the chat. True = there was something. */
  private catchUp(threadId: string): Promise<boolean> {
    return this.lock.run(threadId, async () => {
      const file = await this.fileOf(threadId);
      if (file === null || this.seen.get(threadId) === keyOf(file)) return false;
      const { turns: found, met, older } = await this.read(file, { until: (uuid) => this.runs.runOf(threadId, uuid) !== null, turns: NEWS_MAX });
      const last = this.runs.last(threadId);
      // A history that does not lead back to what we know: only what is newer can be news.
      const turns = met || !last ? found : found.filter((t) => t.at > last.requestedAt);
      let changed = false;
      const before = met && this.runs.runOf(threadId, met.uuid);
      if (met && before?.source === "terminal" && before.completedAt !== met.endedAt) {
        this.runs.again(before, { runId: before.id, turn: met, attachments: [], items: await turnItems(met, before, new HelperFiles(file)) });
        changed = true;
      }
      if (turns.length > 0) {
        const read = await this.itemsOf(threadId, file, turns);
        if (before && last && before.ordinal < last.ordinal) addNotice(read[0]!, "split", SPLIT);
        else if (!met && older) addNotice(read[0]!, "left-out", LEFT_OUT);
        this.runs.after(threadId, read);
        changed = true;
      }
      this.seen.set(threadId, keyOf(file));
      return changed;
    });
  }

  /** The user does not want to wait for the terminal: what is said there from now on is not known here, and the other way round. */
  async copy(threadId: string): Promise<void> {
    const { store, runs } = this.deps;
    const thread = store.getThread(threadId);
    if (!thread) throw threadNotFound();
    if (runs().isAnswering(threadId)) throw new AppError("conflict", "Claude is answering in this chat right now, so nothing else has it open. Just write your message.");
    if (thread.claudeSessionReady && thread.claudeSessionId !== null) {
      await this.catchUp(threadId);
      await runs().forget(threadId);
      store.setCopyOf(threadId, thread.claudeSessionId);
      store.setClaudeSession(threadId, null, false);
    }
    runs().sessionIsFree(threadId);
  }

  // ---------- a second chat from the same beginning ----------

  /**
   * Up to this answer, or all of it (null). Claude knows everything that was said and done until there; another program, or a
   * Claude whose session is gone, gets the summary as after every change of program.
   */
  fork(threadId: string, runId: string | null): Promise<{ threadId: string }> {
    const { store, branches, runs } = this.deps;
    return this.lock.run(`fork:${threadId}`, async () => {
      const from = store.getThread(threadId);
      if (!from) throw threadNotFound();
      if (from.partOf !== null) throw new AppError("conflict", "This is a part of another chat. Fork the main chat instead.");
      if (runs().isAnswering(threadId) || ["queued", "running", "waiting"].includes(from.runState)) throw new AppError("conflict", "This chat is being answered. Fork it when the answer is done, or stop it first.");
      while (this.hasOlder(threadId)) {
        const before = JSON.stringify(this.runs.older(threadId));
        await this.loadOlder(threadId);
        if (JSON.stringify(this.runs.older(threadId)) === before) break;
      }
      const list = runsUpTo(store, threadId, runId);
      if (list.length === 0) throw new AppError("conflict", runId === null ? "Nothing was answered in this chat yet, so there is nothing to fork." : "This answer is no longer in the chat. Reload the page and try again.");
      const plain = from.projectId === WITHOUT_REPO;
      const own = plain || from.workspaceKind === "existing";
      const at = plain ? { kind: "existing" as const, branch: null, path: null, base: null } : await branches.reserve(from.projectId, own ? { here: true } : { new: null, base: from.branch ?? from.baseRef });
      const title = `${from.title.slice(0, 190)} (fork)`;
      const source = this.sessionOf(from);
      const session = source === null ? null : await forkAfter(source, idsInSession(store, list), title, this.deps.env).catch((err: unknown) => {
        console.error(`claude's session of chat ${threadId} could not be forked; the new chat gets a summary`, err);
        return null;
      });
      const { model, effort, account, runtimeMode, interactionMode, mode, agentType, agentSnapshot, projectId } = from;
      const made = store.createThread({ projectId, title, model, effort, account, runtimeMode, interactionMode, mode, agentType, agentSnapshot, workspaceKind: at.kind, branch: at.branch, worktreePath: at.path, baseRef: at.base });
      try {
        copyHistory(store, { runs: list, to: made.id, session, file: (f) => this.ownFile(f, made.id), notice: forkNotice(from, own, session !== null) });
      } catch (err) {
        store.deleteThread(made.id);
        throw err;
      }
      return { threadId: made.id };
    });
  }

  private ownFile(f: Attachment, threadId: string): Attachment {
    const { attachments } = this.deps;
    const found = attachments.read(f.id);
    if (!found) return f;
    const { id } = attachments.add(f.name, found.bytes);
    attachments.claim([id], threadId);
    return { ...f, id };
  }
}

function forkNotice({ title, branch, projectId }: Thread, own: boolean, knows: boolean): string {
  const where = projectId === WITHOUT_REPO ? "" : own ? " Both chats work in the same folder." : ` It gets a new branch${branch === null ? "" : ` from ${branch}`} with your next message. Changes that are not committed stay in the first chat.`;
  return `Forked from “${title}”. That chat stays as it is.${where}${knows ? "" : " It starts with a short summary of the messages above."}`;
}

const keyOf = (f: SessionFile) => `${f.path}:${f.bytes}:${f.changedAt}`;

/** A command that only changed something in the terminal ("/model") has no answer. */
const isSaid = (t: Turn) => !t.text.startsWith("/") || t.rows.some((r) => r.type === "assistant");

function addNotice({ runId, turn, items }: ReadTurn, id: string, text: string): void {
  items.push({ id: `${runId}:${id}`, type: "notice", status: "completed", nativeId: null, parentItemId: null, text, payload: {}, createdAt: turn.endedAt, updatedAt: turn.endedAt });
}

/** macOS can keep an app out of a folder that is there. */
function mayRead(folder: string): void {
  try {
    readdirSync(folder);
  } catch {
    throw new AppError("conflict", `${tilde(folder)} can't be opened, so Claude can't go on there. Allow it in System Settings under Privacy & Security, Files & Folders, then try again.`);
  }
}
