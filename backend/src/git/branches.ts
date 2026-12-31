import { tmpdir } from "node:os";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { basename, dirname, join, sep } from "node:path";
import { branchFrom, branchProblem, typedBranch } from "../../../shared/branchName.ts";
import type { BranchList, BranchRow, ChatFrom, CopyLeftover, CopyStay, RepoName } from "../../../shared/work.ts";
import { type ChatStore, threadNotFound } from "../chats/store.ts";
import type { Project, Thread } from "../chats/types.ts";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import { isPlainFolder } from "../lib/folders.ts";
import type { ExecOptions, ExecResult } from "../lib/exec.ts";
import { KeyedLock } from "../lib/keyedLock.ts";
import { realPath } from "../lib/realPath.ts";
import type { SettingsStore } from "../settings/store.ts";
import { tilde } from "../skills/places.ts";
import { type Packages, setupFolders } from "../workspace/packages.ts";
import type { Brought } from "../workspace/settingFiles.ts";
import { gitProblem, type GitAccess } from "./access.ts";
import { forward, MAIN_LINES } from "./forward.ts";
import type { Clones } from "./clones.ts";
import { git } from "./git.ts";
import { emptyInner, fillInner, gitDataOf, holdPointers, type InnerCopy, innerRepos, isElsewhere, partsIn, remotesIn, removeInner, repairInner, repoOf, submodulesOf, under, within, without } from "./inner.ts";
import { comesBack, inside, type Inside, together } from "./inside.ts";
import { parseRemote, repoKey } from "./remote.ts";

const ALREADY_OPEN = /already (checked out|used by worktree)/;
/** Leaves big files as the pointers they are, whether Git LFS is there or not. */
const NO_LFS = ["-c", "filter.lfs.process=", "-c", "filter.lfs.smudge=", "-c", "filter.lfs.required=false"];

/** A branch in a folder of its own. Chats on one branch share it. */
export interface Copy {
  path: string;
  projectId: string;
  branch: string;
  /** `making` = nothing was ever worked on in it. */
  state: "making" | "ready";
  /** The branch did not exist before. */
  isNew: boolean;
  /** The branch it goes back into, and the commit it began at. */
  baseBranch: string | null;
  baseSha: string | null;
  /** Repos inside the repo that have a worktree in it, by their path. */
  inner?: Record<string, InnerCopy>;
}

interface Remote {
  /** What git calls it here, usually "origin". */
  name: string;
  /** Null: not on GitHub. */
  repo: RepoName | null;
}

export interface BranchesDeps {
  /** A folder is about to be taken away: what still runs in it ends. */
  leaving?: (path: string) => Promise<void>;
  store: ChatStore;
  access: GitAccess;
  settings: SettingsStore;
  /** A short name from the first message. Null = none could be made. */
  nameFor?: ((text: string, signal: AbortSignal) => Promise<string | null>) | undefined;
  /** The number of the chat's ticket. It begins the name, so Jira shows the branch on the ticket. */
  ticketOf?: ((threadId: string) => string | null) | undefined;
  changes?: Changes;
  /** What is installed in the user's folder, for its copies. */
  packages?: Pick<Packages, "bringAll"> | undefined;
  /** Repos that are not on this computer yet. */
  clones?: Pick<Clones, "coming" | "bring"> | undefined;
}

type CopyFrom = Exclude<ChatFrom, { here: true }>;
/** What a new chat works in. */
export interface Reserved {
  kind: Thread["workspaceKind"];
  branch: string | null;
  path: string | null;
  base: string | null;
}

const SHOWN = 50;
const FETCH_MS = 5 * 60_000;
/** A chat waits this long for GitHub before it begins with what is here. */
const FRESH_WAIT_MS = 20_000;
/** What was asked for so shortly before is new enough. */
const FRESH_MS = 60_000;
const COPY_COLUMNS = "path, project_id, branch, state, is_new, base_branch, base_sha";
const ALL_COLUMNS = `${COPY_COLUMNS}, inner_json`;
const NO_COMMITS = "This repo is empty. Add a first file on GitHub (a README, for example) or make a first commit, then try again.";

/** "APP-140" and "app-140-weekly-export" → "APP-140-weekly-export". */
function withTicket(ticket: string | null, name: string): string {
  if (ticket === null) return name;
  const rest = `${name}-`.replace(`${ticket.toLowerCase()}-`, "").replace(/-+$/, "");
  return rest === "" ? ticket : `${ticket}-${rest}`;
}

/**
 * The branches of a repo and the copies of it that chats work in. A chat can also work in the user's own folder;
 * then nothing is copied. That folder is only read, but for one thing: before a chat begins its branches go forward to what
 * GitHub has (`freshen`). Nothing is switched, saved or taken along there.
 */
export class Branches {
  private readonly deps: BranchesDeps;
  /** One change to a repo's branches and copies at a time. */
  private readonly seen = new Set<string>();
  private readonly lock = new KeyedLock();
  /** Repos GitHub did not answer for, and why. */
  private readonly fetchProblems = new Map<string, string>();
  private readonly fetching = new Map<string, Promise<string | null>>();
  /** When GitHub was last asked for all branches of a folder's repo. */
  private readonly fetchedAt = new Map<string, number>();
  /** What was said about repos inside a copy. */
  private readonly toldInner = new Set<string>();
  /** What GitHub said about repos that are not here. */
  private readonly away = new Map<string, { main: string | null; names: string[]; problem: string | null }>();

  constructor(deps: BranchesDeps) {
    this.deps = deps;
  }

  // ---------- what there is ----------

  async list(projectId: string, search = ""): Promise<BranchList> {
    const project = this.project(projectId);
    const root = project.rootPath;
    // Asked in there, git would answer for a repo further up.
    if (isPlainFolder(root)) return { own: { folder: tilde(root), branch: null, chats: this.deps.store.listThreads({ projectId }).filter((t) => t.worktreePath === root).length }, main: null, rows: [], more: 0, unsaved: false, problem: null, onGitHub: null, account: null, plain: true };
    const [remote, folders, dirty] = await Promise.all([this.remote(root), this.folders(root), this.isDirty(root)]);
    const main = await this.mainBranch(root, remote);
    const refs = await this.refs(root, remote);
    const chats = new Map<string, number>();
    for (const t of this.deps.store.listThreads({ projectId })) if (t.worktreePath !== null && t.worktreePath !== root) chats.set(t.worktreePath, (chats.get(t.worktreePath) ?? 0) + 1);
    const rows: BranchRow[] = [];
    const copies = this.copies(projectId);
    const wanted = search.trim().toLowerCase();
    for (const [name, { here, there }] of refs) {
      if (name === main || !name.toLowerCase().includes(wanted)) continue;
      const copy = copies.find((c) => c.branch.toLowerCase() === name.toLowerCase());
      const mine = folders.get(name);
      const where = copy ? "open" : mine !== undefined ? "folder" : here ? "here" : "github";
      if (where === "github" && !there) continue;
      rows.push({ name, where, chats: copy ? (chats.get(copy.path) ?? 0) : 0 });
    }
    // A branch whose chat has not started yet is not in git.
    for (const c of copies) if (!refs.has(c.branch) && c.branch.toLowerCase().includes(wanted) && chats.has(c.path)) rows.unshift({ name: c.branch, where: "open", chats: chats.get(c.path)! });
    rows.sort((a, b) => Number(b.where === "open") - Number(a.where === "open"));
    const [account] = remote?.repo ? this.deps.access.accountsFor(remote.repo) : [];
    return {
      own: { folder: tilde(root), branch: await this.branchAt(root), chats: this.deps.store.listThreads({ projectId }).filter((t) => t.worktreePath === root).length },
      main,
      rows: rows.slice(0, SHOWN),
      more: Math.max(0, rows.length - SHOWN),
      unsaved: dirty,
      problem: this.fetchProblems.get(projectId) ?? null,
      onGitHub: remote?.repo ?? null,
      account: account ?? null,
    };
  }

  /** The same for a repo that is not on this computer. `projectId` = a chat waits for it already. */
  async listAway(repo: RepoName, projectId: string | null, search = ""): Promise<BranchList> {
    if (!this.away.has(repoKey(repo))) await this.refreshAway(repo);
    const { main, names, problem } = this.away.get(repoKey(repo))!;
    const copies = projectId === null ? [] : this.copies(projectId);
    const chats = (c: Copy) => this.others(c, null);
    const wanted = search.trim().toLowerCase();
    const rows: BranchRow[] = [
      ...copies.filter((c) => chats(c) > 0).map((c): BranchRow => ({ name: c.branch, where: "open", chats: chats(c) })),
      ...names.filter((n) => n !== main && !copies.some((c) => c.branch === n && chats(c) > 0)).map((name): BranchRow => ({ name, where: "github", chats: 0 })),
    ].filter((r) => r.name.toLowerCase().includes(wanted));
    return { own: null, main: main ?? (problem === null ? null : (this.defaultBranch(repo) ?? "main")), rows: rows.slice(0, SHOWN), more: Math.max(0, rows.length - SHOWN), unsaved: false, problem, onGitHub: repo, account: this.deps.access.accountsFor(repo)[0] ?? null };
  }

  /** Only asks; nothing is written to the disk. */
  async refreshAway(repo: RepoName): Promise<void> {
    const key = repoKey(repo);
    const running = this.fetching.get(key);
    if (running) return void (await running);
    const ask = async () => {
      const { result } = await this.deps.access.run(tmpdir(), repo, (url) => ["ls-remote", "--symref", "--", url, "HEAD", "refs/heads/*"], { timeoutMs: 60_000 });
      const before = this.away.get(key);
      if (result.code !== 0) {
        const kind = gitProblem(result);
        const problem = kind === "denied" ? `None of your accounts can open ${repo.owner}/${repo.name} on GitHub. Sign in with the account that has access.` : "GitHub can't be reached, so its branches are not shown. Check the internet connection.";
        this.away.set(key, { main: before?.main ?? null, names: before?.names ?? [], problem });
        return problem;
      }
      const names = [...result.stdout.matchAll(/^[0-9a-f]+\trefs\/heads\/(.+)$/gm)].map((m) => m[1]!);
      const head = /^ref: refs\/heads\/(.+)\tHEAD$/m.exec(result.stdout)?.[1];
      this.away.set(key, { main: head !== undefined && names.includes(head) ? head : (["main", "master", "trunk", "develop"].find((n) => names.includes(n)) ?? names[0] ?? null), names, problem: null });
      return null;
    };
    const asked = ask().finally(() => this.fetching.delete(key));
    this.fetching.set(key, asked);
    await asked;
  }

  /** Ask GitHub what is new. Two askers share one answer. The result says what went wrong, for the user. */
  refresh(projectId: string, signal?: AbortSignal): Promise<string | null> {
    const running = this.fetching.get(projectId);
    if (running) return running;
    const asked = this.fetch(this.project(projectId), signal).finally(() => this.fetching.delete(projectId));
    this.fetching.set(projectId, asked);
    return asked;
  }

  private async fetch(project: Project, signal: AbortSignal | undefined): Promise<string | null> {
    const root = project.rootPath;
    if (isPlainFolder(root)) return null;
    const remote = await this.remote(root);
    if (remote === null) return null;
    const args = (from: string) => ["fetch", "--prune", "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head", "--quiet", "--end-of-options", from, `+refs/heads/*:refs/remotes/${remote.name}/*`];
    const options = { timeoutMs: FETCH_MS, ...(signal === undefined ? {} : { signal }) };
    const result = remote.repo ? (await this.deps.access.run(root, remote.repo, args, options)).result : await git(root, args(remote.name), { ...options, apart: true });
    if (result.code === 0) {
      this.fetchedAt.set(root, Date.now());
      this.fetchProblems.delete(project.id);
      return null;
    }
    if (signal?.aborted) return null;
    const kind = gitProblem(result);
    const problem =
      kind === "denied"
        ? "None of your accounts can open this repo on GitHub, so the list may be out of date. Sign in with the account that has access."
        : kind === "space"
          ? "There is no room left on this computer. Free some space, then try again."
          : "GitHub can't be reached. A new branch starts from what is on this computer.";
    if (kind === "other") console.error(`could not fetch ${root} (exit ${result.code})`);
    this.fetchProblems.set(project.id, problem);
    return problem;
  }

  // ---------- before a chat starts ----------

  /** What a new chat gets at once. Its folder is made with the first message; until then only the name and the place are taken. */
  async reserve(projectId: string, from: ChatFrom): Promise<Reserved> {
    const project = this.project(projectId);
    const root = project.rootPath;
    const coming = this.deps.clones?.coming(projectId) ?? null;
    if (!coming && isPlainFolder(root)) {
      if (!("here" in from)) throw new AppError("conflict", `${project.title} is a folder without git, so there are no branches. Start the chat in the folder itself.`);
      return { kind: "existing", path: root, branch: null, base: null };
    }
    if ("here" in from) {
      if (coming) return { kind: "existing", branch: null, path: null, base: null };
      if (!existsSync(join(root, ".git"))) throw missing(project);
      return { kind: "existing", path: root, ...(await this.workAt(root)) };
    }
    return { kind: "new", ...(await (coming ? this.reserveComing(project, from) : this.reserveCopy(project, from))) };
  }

  private async reserveCopy(project: Project, from: CopyFrom): Promise<Omit<Reserved, "kind">> {
    const { id: projectId, rootPath: root } = project;
    if (!existsSync(join(root, ".git"))) throw missing(project);
    if ("branch" in from) {
      return this.lock.run(projectId, async () => {
        const known = this.copyOf(projectId, from.branch);
        if (known) return { branch: known.branch, path: known.path, base: known.baseBranch };
        const remote = await this.remote(root);
        const main = await this.mainBranch(root, remote);
        if (from.branch === main) throw new AppError("conflict", `A chat with its own copy can’t be on ${main}, so that ${main} stays clean. Start a new branch from it.`);
        if ((await this.folders(root)).has(from.branch)) throw new AppError("conflict", `${from.branch} is open in a folder of yours, and one branch can't be open twice. Start a new branch from it, or switch that folder to another branch.`);
        if (!(await this.has(root, `refs/heads/${from.branch}`)) && !(remote && (await this.has(root, `refs/remotes/${remote.name}/${from.branch}`)))) throw gone(from.branch);
        const copy = this.take(project, from.branch, false, main, null);
        return { branch: copy.branch, path: copy.path, base: main };
      });
    }
    const base = from.base ?? null;
    if (from.new === null) return { branch: null, path: null, base };
    const name = typedBranch(from.new);
    const problem = branchProblem(name);
    if (problem) throw new AppError("bad_request", problem);
    return this.lock.run(projectId, async () => {
      if ((await this.freeName(projectId, root, name)) !== name) throw new AppError("conflict", `There is already a branch with this name or one that begins the same way. Pick it from the list, or choose another name.`);
      const copy = this.take(project, name, true, base, null);
      return { branch: name, path: copy.path, base };
    });
  }

  /** The repo is not here, so git can't be asked. What does not fit shows when the copy is made. */
  private async reserveComing(project: Project, from: CopyFrom): Promise<Omit<Reserved, "kind">> {
    const base = "branch" in from ? null : (from.base ?? null);
    if (!("branch" in from) && from.new === null) return { branch: null, path: null, base };
    const name = "branch" in from ? from.branch : typedBranch(from.new!);
    const problem = branchProblem(name);
    if (problem) throw new AppError("bad_request", problem);
    return this.lock.run(project.id, () => {
      const known = this.copyOf(project.id, name);
      if (known && !("branch" in from)) throw new AppError("conflict", "There is already a branch with this name. Pick it from the list, or choose another name.");
      const copy = known ?? this.take(project, name, !("branch" in from), base, null);
      return { branch: copy.branch, path: copy.path, base: copy.baseBranch };
    });
  }

  /**
   * The folder of this chat, made if it is not there yet. `notes` = what the user should know about it.
   * Throws an AppError with the reason when it can't be made; the next message tries again.
   */
  async prepare(thread: Thread, text: string, signal: AbortSignal): Promise<{ path: string; notes: string[] }> {
    const { store } = this.deps;
    const project = this.project(thread.projectId);
    if (thread.workspaceKind === "existing") {
      const notes = (await this.deps.clones?.bring(project.id, signal)) ?? [];
      const path = thread.worktreePath ?? this.project(project.id).rootPath;
      if (thread.worktreePath === null) {
        store.setWorkspace(thread.id, { worktreePath: path, worktreeState: "ready" });
        this.deps.changes?.tell("files");
      }
      await this.follow(thread.id);
      return { path, notes };
    }
    const known = thread.worktreePath === null ? null : this.copyAt(thread.worktreePath);
    if (known?.state === "ready" && existsSync(join(known.path, ".git"))) {
      if (thread.worktreeState !== "ready") store.setWorkspace(thread.id, { worktreeState: "ready" });
      return { path: known.path, notes: [...(await this.lock.run(project.id, () => this.fillCopy(project.id, known.path, false, signal))), ...(await this.furnish(project, known.path, false))] };
    }
    store.setWorkspace(thread.id, { worktreeState: "creating" });
    try {
      const arrived = (await this.deps.clones?.bring(project.id, signal)) ?? [];
      if (arrived.length > 0) {
        // The clone may have gone to another folder than was planned.
        const { path, notes } = await this.make(this.project(project.id), thread, known, text, signal);
        return { path, notes: [...arrived, ...notes, ...(await this.furnish(this.project(project.id), path, true))] };
      }
      const made = await (known?.state === "ready" ? this.lock.run(project.id, () => this.remake(project, known, signal)) : this.make(project, thread, known, text, signal));
      return { path: made.path, notes: [...made.notes, ...(await this.furnish(project, made.path, true))] };
    } catch (err) {
      if (store.getThread(thread.id)) store.setWorkspace(thread.id, { worktreeState: "failed" });
      throw err;
    }
  }

  /**
   * The code of the repos inside, for a copy that was made before they came along. Quick when all of it is there.
   * The result is for the user.
   */
  async fill(threadId: string): Promise<string[]> {
    const thread = this.deps.store.getThread(threadId);
    const copy = thread?.worktreePath ? this.copyAt(thread.worktreePath) : null;
    if (!thread || thread.workspaceKind !== "new" || copy?.state !== "ready" || !existsSync(join(copy.path, ".git"))) return [];
    const project = this.project(thread.projectId);
    const { id, rootPath } = project;
    if (!existsSync(join(rootPath, ".git"))) return [];
    const before = Object.keys(copy.inner ?? {}).length;
    const notes = await this.lock.run(id, () => this.fillCopy(id, copy.path, false));
    if (Object.keys(this.copyAt(copy.path)?.inner ?? {}).length === before) return notes;
    this.deps.changes?.tell("files");
    return [...notes, ...((await this.deps.packages?.bringAll(setupFolders(project), copy.path, false)) ?? [])];
  }

  /** The user looks at a chat. Once for each since the app runs; what there is to say stands in the chat. */
  async opened(threadId: string): Promise<void> {
    if (this.seen.has(threadId)) return;
    this.seen.add(threadId);
    try {
      const notes = await this.fill(threadId);
      const run = this.db.prepare("SELECT id FROM runs WHERE thread_id = ? AND status NOT IN ('queued', 'cancelled') ORDER BY ordinal DESC LIMIT 1").get(threadId) as { id: string } | undefined;
      if (run) notes.forEach((text, i) => this.deps.store.upsertItem({ id: `${run.id}:inner-${i}`, threadId, runId: run.id, type: "notice", status: "completed", text, payload: {} }));
    } catch (err) {
      // The next message tries again and says what is wrong.
      console.error(`could not bring the repos inside along for the chat ${threadId}`, err);
    }
  }

  /** One branch from GitHub. False = GitHub was not reached, or it has none like it. */
  private async fetchOne(at: string, branch: string, signal?: AbortSignal): Promise<boolean> {
    const remote = await this.remote(at);
    if (remote === null) return false;
    const args = (from: string) => ["fetch", "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head", "--quiet", "--end-of-options", from, `+refs/heads/${branch}:refs/remotes/${remote.name}/${branch}`];
    const options = { timeoutMs: 60_000, ...(signal === undefined ? {} : { signal }) };
    return (await (remote.repo ? this.deps.access.run(at, remote.repo, args, options).then((r) => r.result) : git(at, args(remote.name), { ...options, apart: true }))).code === 0;
  }

  private async fillCopy(projectId: string, path: string, fresh: boolean, signal?: AbortSignal): Promise<string[]> {
    const { rootPath: root } = this.project(projectId);
    const copy = this.copyAt(path);
    if (!copy) return [];
    const inner = { ...copy.inner };
    const notes = await fillInner(
      {
        sha: (at, ref) => this.sha(at, ref),
        remote: (at) => this.remote(at),
        mainBranch: async (at) => this.mainBranch(at, await this.remote(at)),
        online: async (at, args, options) => this.online(at, await this.remote(at), args, options),
        fetchBranch: async (at, branch, stop) => void (await this.fetchOne(at, branch, stop)),
      },
      {
        root,
        copy,
        known: { ...inner },
        fresh,
        keep: (rel, made) => {
          inner[rel] = made;
          this.db.prepare("UPDATE copies SET inner_json = ? WHERE path = ?").run(JSON.stringify(inner), path);
        },
        told: this.toldInner,
        signal,
      },
    );
    await holdPointers(path);
    return notes;
  }

  /** A repo inside a chat's folder, for a pull request. `start` = where the chat began in it. Null = it is not there. */
  async innerPlace(folder: string, rel: string): Promise<{ path: string; repo: RepoName | null; remote: string; branch: string | null; base: string; start: string | null; isNew: boolean } | null> {
    if (!(await innerRepos(folder)).includes(rel)) return null;
    const path = join(folder, rel);
    const [remote, branch, base] = await Promise.all([this.remote(path), this.branchAt(path), this.innerBase(folder, rel)]);
    return { path, repo: remote?.repo ?? null, remote: remote?.name ?? "origin", branch, base: base.branch ?? "main", start: base.sha, isNew: this.copyAt(folder)?.inner?.[rel]?.isNew ?? false };
  }
  /** What GitHub has of a repo inside now. Only these branches: nothing else of the user's repo is touched. */
  async refreshInner(path: string, branches: readonly string[]): Promise<string | null> {
    const got = [];
    for (const b of new Set(branches)) got.push(await this.fetchOne(path, b));
    return got.includes(true) ? null : "GitHub can't be reached. Try again in a minute.";
  }

  /** The branch a repo inside a chat's folder goes back into, and the commit it began at. */
  async innerBase(folder: string, rel: string): Promise<{ branch: string | null; sha: string | null }> {
    const made = this.copyAt(folder)?.inner?.[rel];
    if (made) return { branch: made.baseBranch, sha: made.baseSha };
    const at = join(folder, rel);
    return { branch: await this.mainBranch(at, await this.remote(at)), sha: null };
  }

  /** The packages that are not in git. The copy counts as used. */
  private async furnish(project: Project, path: string, isNew: boolean): Promise<string[]> {
    this.used(path);
    return (await this.deps.packages?.bringAll(setupFolders(project), path, isNew)) ?? [];
  }

  /** Somebody works in it. */
  used(path: string): void {
    this.db.prepare("UPDATE copies SET used_at = ? WHERE path = ?").run(new Date().toISOString(), path);
  }

  /** A pull request of its branch was merged with this as its last commit. */
  merged(path: string, sha: string, rel = ""): void {
    if (!/^[0-9a-f]{40,64}$/.test(sha)) return;
    const made = rel === "" ? null : this.copyAt(path)?.inner;
    if (made?.[rel]) this.db.prepare("UPDATE copies SET inner_json = ? WHERE path = ?").run(JSON.stringify({ ...made, [rel]: { ...made[rel], merged: sha } }), path);
    if (rel === "") this.db.prepare("UPDATE copies SET merged_sha = ? WHERE path = ?").run(sha, path);
  }

  /**
   * Before the first message of a chat: the branch it works on, and main, dev and the like, go forward to what GitHub has,
   * in each repo of its folder. Only forward, and never over changes that are in no commit. The result is for the user.
   */
  async freshen(threadId: string, signal?: AbortSignal, waitMs = FRESH_WAIT_MS): Promise<string[]> {
    const thread = this.deps.store.getThread(threadId);
    const path = thread?.worktreePath ?? null;
    if (!thread || path === null || isPlainFolder(path) || !existsSync(join(path, ".git")) || !this.isFirst(thread)) return [];
    const root = this.project(thread.projectId).rootPath;
    const own = thread.workspaceKind === "existing" && realPath(path) !== realPath(root);
    const notes = await Promise.all(["", ...(await innerRepos(path))].map((rel) => this.freshenAt(thread, { path: join(path, rel), root: own ? null : join(root, rel), rel }, signal, waitMs)));
    // Said once, not for each repo.
    const late = notes.some((n) => n === null) ? ["GitHub could not be reached in time, so the branches may be older than there. This chat begins with what is on this computer."] : [];
    const all = [...late, ...notes.flatMap((n) => n ?? [])];
    if (all.length > 0) this.deps.changes?.tell("files");
    return all;
  }

  /** Null = GitHub did not answer. `root` = the same repo in the user's folder, which has the same branches. */
  private async freshenAt(thread: Thread, { path, root, rel }: { path: string; root: string | null; rel: string }, signal: AbortSignal | undefined, waitMs: number): Promise<string[] | null> {
    try {
      const remote = await this.remote(path);
      if (remote === null) return [];
      const asked = Date.now() - (this.fetchedAt.get(root ?? path) ?? -Infinity) < FRESH_MS ? null : rel === "" && root !== null ? this.refresh(thread.projectId).then((problem) => problem === null) : this.fetchHeads(root !== null && existsSync(root) ? root : path, remote);
      // It goes on behind: the next chat has it.
      const reached = asked === null || (await Promise.race([asked.catch(() => false), new Promise<false>((r) => {
        setTimeout(() => r(false), waitMs).unref();
        signal?.addEventListener("abort", () => r(false), { once: true });
      })]));
      if (signal?.aborted) return [];
      if (!reached) return null;
      const [current, main] = await Promise.all([this.branchAt(path), this.mainBranch(path, remote)]);
      const names = [current, thread.baseRef, main, ...MAIN_LINES].filter((n) => n !== null);
      return await this.lock.run(thread.projectId, () =>
        forward({ path, folders: root === null ? [path] : [path, root], remote: remote.name, current, names: [...new Set(names)], repo: rel, isBusy: (folder) => this.isBusyAt(folder, thread.id), merge: (at, args) => this.online(at, remote, args, { timeoutMs: null }) }),
      );
    } catch (err) {
      // The chat can work without it.
      console.error(`could not bring the branches of ${path} up to date`, err);
      return [];
    }
  }

  private async fetchHeads(at: string, remote: Remote): Promise<boolean> {
    const args = (from: string) => ["fetch", "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head", "--quiet", "--end-of-options", from, `+refs/heads/*:refs/remotes/${remote.name}/*`];
    const { code } = remote.repo ? (await this.deps.access.run(at, remote.repo, args, { timeoutMs: FETCH_MS })).result : await git(at, args(remote.name), { timeoutMs: FETCH_MS, apart: true });
    if (code === 0) this.fetchedAt.set(at, Date.now());
    return code === 0;
  }

  /** Nothing was answered in this chat yet. Of a chat with several repos, only the first one has the messages. */
  private isFirst(thread: Thread): boolean {
    const { n } = this.db.prepare("SELECT count(*) AS n FROM runs WHERE thread_id = ? AND status NOT IN ('queued', 'cancelled')").get(thread.partOf ?? thread.id) as { n: number };
    return n <= 1;
  }

  /** Another chat is changing files in there, or in a folder around it. */
  private isBusyAt(folder: string, threadId: string): boolean {
    const rows = this.db.prepare("SELECT DISTINCT t.worktree_path AS path FROM runs r JOIN threads t ON t.id = r.thread_id OR t.part_of = r.thread_id WHERE r.status IN ('running', 'waiting') AND t.worktree_path IS NOT NULL AND r.thread_id <> COALESCE((SELECT part_of FROM threads WHERE id = ?), ?)").all(threadId, threadId) as { path: string }[];
    return rows.some(({ path }) => folder === path || folder.startsWith(`${path}/`));
  }

  /** A chat in the user's own folder is on the branch that is open there; the user and the agent can switch it. Null = the main branch, or none. */
  async follow(threadId: string): Promise<string | null> {
    const { store } = this.deps;
    const thread = store.getThread(threadId);
    if (!thread || thread.workspaceKind !== "existing" || thread.worktreePath === null || !existsSync(join(thread.worktreePath, ".git"))) return thread?.branch ?? null;
    const { branch, base } = await this.workAt(thread.worktreePath);
    if (store.getThread(threadId) && (branch !== thread.branch || base !== thread.baseRef)) store.setWorkspace(threadId, { branch, baseRef: base });
    return branch;
  }

  private async workAt(folder: string): Promise<{ branch: string | null; base: string | null }> {
    const [branch, base] = await Promise.all([this.branchAt(folder), this.remote(folder).then((remote) => this.mainBranch(folder, remote))]);
    return { branch: branch === base ? null : branch, base };
  }

  private async branchAt(folder: string): Promise<string | null> {
    return (await git(folder, ["symbolic-ref", "--quiet", "--short", "HEAD"])).stdout.trim() || null;
  }

  private async make(project: Project, thread: Thread, known: Copy | null, text: string, signal: AbortSignal): Promise<{ path: string; notes: string[] }> {
    const { store } = this.deps;
    const root = project.rootPath;
    const naming = new AbortController();
    const [problem, given] = await Promise.all([this.refresh(project.id, signal), known ? null : this.nameFrom(text, AbortSignal.any([signal, naming.signal]))]);
    if (signal.aborted) throw stopped();
    return this.lock.run(project.id, async () => {
      // Another chat on this branch may have made it while we waited.
      const now = known && this.copyAt(known.path);
      if (now?.state === "ready") return this.ready(now, []);
      const remote = await this.remote(root);
      const main = await this.mainBranch(root, remote);
      if (main === null) throw new AppError("conflict", NO_COMMITS);
      const notes: string[] = [];
      const base = thread.baseRef ?? main;
      let copy = known;
      if (copy === null) {
        copy = this.take(project, await this.freeName(project.id, root, withTicket(this.deps.ticketOf?.(thread.id) ?? null, given ?? branchFrom(text))), true, base, null);
        store.setWorkspace(thread.id, { branch: copy.branch, worktreePath: copy.path });
      }
      if (copy.isNew) {
        const start = await this.startOf(root, remote, base);
        if (start === null) throw gone(base);
        const here = await this.sha(root, `refs/heads/${copy.branch}`);
        // One we made before something went wrong still sits where it began.
        const taken = copy.baseSha === null && remote !== null && (await this.has(root, `refs/remotes/${remote.name}/${copy.branch}`));
        if (taken || (here !== null && here !== copy.baseSha)) throw new AppError("conflict", `The branch ${copy.branch} was made by someone else meanwhile. Start a new chat and pick it from the list, or choose another name.`);
        copy = this.saveCopy({ ...copy, baseBranch: base === main || !(remote && (await this.has(root, `refs/remotes/${remote.name}/${base}`))) ? main : base, baseSha: here ?? start });
        if (here === null) await this.must(git(root, ["branch", "--no-track", "--end-of-options", copy.branch, start]));
        if (problem) notes.push(`${problem.split(". ")[0]}. This branch starts from the ${base} that is on this computer, which may be older.`);
        if (await this.isDirty(root)) notes.push("Your own folder has changes that are not committed. They stay there and are not part of this chat.");
      } else {
        if (copy.branch === main) throw new AppError("conflict", `A chat with its own copy can’t be on ${main}, so that ${main} stays clean. Start a new chat with a new branch from it.`);
        if (!(await this.has(root, `refs/heads/${copy.branch}`))) {
          const there = remote && `refs/remotes/${remote.name}/${copy.branch}`;
          if (!there || !(await this.has(root, there))) throw gone(copy.branch);
          await this.must(git(root, ["branch", "--track", "--end-of-options", copy.branch, there]));
        }
        const start = await this.startOf(root, remote, main);
        const fork = start === null ? null : (await git(root, ["merge-base", "--end-of-options", start, `refs/heads/${copy.branch}`])).stdout.trim() || null;
        copy = this.saveCopy({ ...copy, baseBranch: main, baseSha: fork });
        if (problem) notes.push(`${problem.split(". ")[0]}. This is ${copy.branch} as it was on this computer; there may be newer changes on GitHub.`);
      }
      notes.push(...(await this.checkOut(root, copy, remote, signal)));
      if (!copy.isNew && remote && (await this.has(root, `refs/remotes/${remote.name}/${copy.branch}`))) {
        const r = await git(copy.path, ["merge", "--ff-only", "--quiet", `refs/remotes/${remote.name}/${copy.branch}`]);
        if (r.code !== 0) notes.push(`${copy.branch} has commits on this computer and other ones on GitHub. Ask in the chat to bring them together before you push.`);
      }
      return this.ready(this.saveCopy({ ...copy, state: "ready" }), notes);
    });
  }

  /** The folder was deleted by hand. What was committed is still in the branch. */
  private async remake(project: Project, copy: Copy, signal: AbortSignal): Promise<{ path: string; notes: string[] }> {
    const root = project.rootPath;
    if (existsSync(join(copy.path, ".git"))) return this.ready(copy, []);
    if (existsSync(copy.path)) throw new AppError("conflict", `${copy.path} is no longer a copy of ${project.title}. Move that folder away, then send your message again: it is made new from the branch.`);
    if (!(await this.has(root, `refs/heads/${copy.branch}`))) throw new AppError("not_found", `The folder of this chat and its branch ${copy.branch} were both deleted, so there is nothing left to go on with. Start a new chat.`);
    const notes = await this.checkOut(root, copy, await this.remote(root), signal);
    const { removed_at: byUs } = this.db.prepare("SELECT removed_at FROM copies WHERE path = ?").get(copy.path) as { removed_at: string | null };
    this.db.prepare("UPDATE copies SET removed_at = NULL WHERE path = ?").run(copy.path);
    return this.ready(copy, [byUs === null ? "The folder of this chat was deleted. It was made again from the branch. Changes that were not committed are gone." : "The copy of this chat was removed to save room. It was made again from its branch, so you can go on.", ...notes]);
  }

  /** Put the branch's files into its folder. Leaves nothing behind when it fails. */
  private async checkOut(root: string, copy: Copy, remote: Remote | null, signal: AbortSignal): Promise<string[]> {
    const notes: string[] = [];
    const clear = async () => {
      await this.forget(root, copy.path);
      // Only a folder nobody has worked in: ours to take away.
      await rm(copy.path, { recursive: true, force: true, maxRetries: 3 });
      await this.forget(root, copy.path);
    };
    await clear();
    mkdirSync(dirname(copy.path), { recursive: true });
    const add = (before: string[]) => this.online(root, remote, [...before, "worktree", "add", "--quiet", "--end-of-options", copy.path, copy.branch], { timeoutMs: null, signal });
    let r = await add([]);
    if (r.code !== 0 && !signal.aborted && gitProblem(r) !== "space" && !ALREADY_OPEN.test(r.stderr)) {
      // Most likely the big files: a program for them that fails has many ways to say so. Once more without it.
      await clear();
      r = await add(NO_LFS);
    }
    if (r.code !== 0) {
      await clear();
      if (signal.aborted) throw stopped();
      if (gitProblem(r) === "space") throw new AppError("internal", "There is no room left on this computer for a separate copy of the repo. Free some space, then send your message again.");
      if (ALREADY_OPEN.test(r.stderr)) throw new AppError("conflict", `${copy.branch} is open in another folder of yours, and one branch can't be open twice. Switch that folder to another branch, then send your message again.`);
      console.error(`could not make the copy ${copy.path} (exit ${r.code}): ${r.stderr.slice(0, 500)}`);
      throw new AppError("internal", `The separate copy of the repo could not be made in ${dirname(copy.path)}. Check that this folder can be written to, then send your message again.`);
    }
    const lfs = await this.lfsNote(copy.path);
    if (lfs) notes.push(lfs);
    try {
      notes.push(...(await this.fillCopy(copy.projectId, copy.path, true, signal)));
    } catch (err) {
      await removeInner(root, copy.path, this.copyAt(copy.path)?.inner ?? {});
      await clear();
      throw err;
    }
    return notes;
  }

  /** Big files that are still only a pointer to where they are. Git says nothing about them when Git LFS was never set up. */
  private async lfsNote(path: string): Promise<string | null> {
    const files = (await git(path, ["ls-files", "-z", "--", ":(attr:filter=lfs)"])).stdout.split("\0").filter(Boolean);
    const missing = files.slice(0, 200).some((f) => {
      const stat = lstatSync(join(path, f), { throwIfNoEntry: false });
      return stat?.isFile() && stat.size < 1024 && readFileSync(join(path, f), "utf8").startsWith("version https://git-lfs");
    });
    if (!missing) return null;
    const installed = (await git(path, ["lfs", "version"])).code === 0;
    return installed
      ? "The big files of this repo (Git LFS) could not be fetched. The chat works, but these files hold only a short text instead."
      : "This repo keeps its big files in Git LFS, which is not installed on this computer. The chat works, but these files hold only a short text instead. Install Git LFS to get them.";
  }

  private ready(copy: Copy, notes: string[]): { path: string; notes: string[] } {
    const { store } = this.deps;
    for (const t of store.listThreads({ projectId: copy.projectId, includeArchived: true })) {
      if (t.worktreePath === copy.path) store.setWorkspace(t.id, { branch: copy.branch, worktreeState: "ready", baseRef: copy.baseBranch });
    }
    // Pages that show the chat's files looked when there were none.
    this.deps.changes?.tell("files");
    return { path: copy.path, notes };
  }

  // ---------- pushing ----------

  /** Send the chat's commits to its branch on GitHub. Never to the main branch, never over someone else's work. */
  async push(threadId: string, rel = ""): Promise<{ sha: string; account: string | null }> {
    if (rel !== "") return this.pushInner(threadId, rel);
    await this.follow(threadId);
    const thread = this.deps.store.getThread(threadId);
    if (!thread) throw threadNotFound();
    const { worktreePath: path, branch } = thread;
    const copy = path === null ? null : thread.workspaceKind === "existing" ? (branch === null ? null : { path, branch, baseBranch: thread.baseRef, state: "ready" as const }) : this.copyAt(path);
    if (!copy || copy.state !== "ready") throw new AppError("conflict", "This chat has no branch of its own yet, so there is nothing to push.");
    const { rootPath } = this.project(thread.projectId);
    // The user's folder can be another clone than the one in the list: its branch is only there.
    return this.lock.run(thread.projectId, () => this.send(thread.workspaceKind === "existing" ? copy.path : rootPath, copy));
  }

  /** Where the repo in a folder is on GitHub, and the branch everything goes back into. Null = it is not there. */
  async onGitHub(folder: string): Promise<{ repo: RepoName; remote: string; main: string } | null> {
    const remote = await this.remote(folder);
    return remote?.repo ? { repo: remote.repo, remote: remote.name, main: (await this.mainBranch(folder, remote)) ?? "main" } : null;
  }

  /** Any branch of the repo in this folder, whether a chat works on it or not. Only from a click of the user. */
  pushBranch(projectId: string, folder: string, branch: string, base: string): Promise<{ sha: string; account: string | null }> {
    return this.lock.run(projectId, () => this.send(folder, { path: folder, branch, baseBranch: base }, true));
  }

  /** The same for a repo inside: its own branch, to where it lies on GitHub. */
  private async pushInner(threadId: string, rel: string): Promise<{ sha: string; account: string | null }> {
    const thread = this.deps.store.getThread(threadId);
    if (!thread) throw threadNotFound();
    const folder = thread.worktreePath;
    if (folder === null || !(await innerRepos(folder)).includes(rel)) throw new AppError("not_found", "This repo is no longer in the chat's folder. Reload the page to see how it is now.");
    const path = join(folder, rel);
    const branch = await this.branchAt(path);
    if (branch === null) throw new AppError("conflict", `${rel} is on no branch, so there is nothing to push. Ask in the chat to put the work on a branch.`);
    const { branch: baseBranch } = await this.innerBase(folder, rel);
    return this.lock.run(thread.projectId, () => this.send(path, { path, branch, baseBranch }, true));
  }

  /** `inner` = nothing is written into the settings of the user's repo. */
  private async send(root: string, copy: Pick<Copy, "path" | "branch" | "baseBranch">, inner = false): Promise<{ sha: string; account: string | null }> {
    const remote = await this.remote(root);
    if (!remote?.repo) throw new AppError("conflict", "This repo is not on GitHub, so there is nowhere to push.");
    const main = await this.mainBranch(root, remote);
    if (copy.branch.toLowerCase() === main?.toLowerCase() || copy.branch.toLowerCase() === copy.baseBranch?.toLowerCase()) throw new AppError("conflict", `Z7 Code never pushes to ${copy.branch}. Work on a branch of its own.`);
    const sha = await this.sha(root, `refs/heads/${copy.branch}`);
    if (sha === null) throw gone(copy.branch);
    const { result, account } = await this.deps.access.run(copy.path, remote.repo, (url) => ["push", "--porcelain", "--no-follow-tags", "--end-of-options", url, `${sha}:refs/heads/${copy.branch}`], { timeoutMs: null });
    if (result.code !== 0) throw pushProblem(result, copy.branch);
    await git(root, ["update-ref", `refs/remotes/${remote.name}/${copy.branch}`, sha]);
    if (!inner) {
      await git(root, ["config", `branch.${copy.branch}.remote`, remote.name]);
      await git(root, ["config", `branch.${copy.branch}.merge`, `refs/heads/${copy.branch}`]);
    }
    return { sha, account };
  }

  // ---------- after a chat ----------

  /** What is only in this chat's folder. Null = it has none of its own, or others still use it. */
  async leftover(path: string | null, threadId: string): Promise<CopyLeftover | null> {
    const copy = path === null ? null : this.copyAt(path);
    if (!copy || copy.state !== "ready" || this.others(copy, threadId) > 0 || !existsSync(join(copy.path, ".git"))) return null;
    return this.lookIn(copy);
  }

  /** What would be lost with this folder, whoever uses it. */
  async lookIn(copy: Pick<Copy, "projectId" | "path" | "branch">): Promise<CopyLeftover> {
    const { stays } = await this.inside(copy.projectId, copy.path);
    const count = (...what: CopyStay["what"][]) => stays.reduce((n, s) => n + (what.includes(s.what) ? ("count" in s ? s.count : 1) : 0), 0);
    const own = stays.find((s) => s.what === "own");
    // What git can't tell counts as something to keep.
    return { path: copy.path, branch: copy.branch, files: count("changes") || count("unknown"), commits: count("commits", "loose") || count("halfway"), own: own ? { count: own.count, files: own.files } : { count: 0, files: [] } };
  }

  /** What is in a copy, looked at the same way wherever it may be removed. */
  async inside(projectId: string, path: string): Promise<Inside> {
    const { rootPath } = this.project(projectId);
    const row = this.db.prepare("SELECT base_branch, merged_sha FROM copies WHERE path = ?").get(path) as { base_branch: string | null; merged_sha: string | null } | undefined;
    const brought = this.broughtTo(path);
    const inner = await innerRepos(path);
    const top = await inside({ path, own: rootPath, base: row?.base_branch ?? null, remote: await this.remoteName(projectId), merged: row?.merged_sha ?? null, brought, inner });
    const parts = await Promise.all(
      inner.map(async (rel) => {
        const [at, own] = [join(path, rel), join(rootPath, rel)];
        const { branch, sha } = await this.innerBase(path, rel);
        // What the chat began with was there before it. Fetched right into the copy, its commits go with it.
        const alone = gitDataOf(at) !== gitDataOf(own);
        return { rel, ...(await inside({ path: at, own, base: alone ? null : branch, remote: (await this.remote(at))?.name ?? null, merged: this.copyAt(path)?.inner?.[rel]?.merged ?? (sha !== null && (await isElsewhere(at, sha)) ? sha : null), brought: this.broughtTo(at), inner: partsIn(rel, inner), alone })) };
      }),
    );
    // Git is blind for what lies in the folder of a submodule that has no code.
    const hidden = (await emptyInner(path)).flatMap((rel) => filesIn(path, rel)).filter((p) => !comesBack(p));
    return together(top, parts, hidden);
  }

  /** The settings files of the user's folder a copy got, as they were then. */
  broughtTo(folder: string): Brought {
    const { path, rel } = this.copyOver(folder);
    const all = this.broughtIn(path);
    return rel === "" ? all : Object.fromEntries(Object.entries(all).flatMap(([p, mark]) => (p.startsWith(`${rel}/`) ? [[within(p, rel), mark]] : [])));
  }
  keepBrought(folder: string, brought: Brought): void {
    const { path, rel } = this.copyOver(folder);
    const all = rel === "" ? {} : this.broughtIn(path);
    // What the repos inside got is written down with it.
    const inner = Object.keys(this.copyAt(path)?.inner ?? {});
    const others = rel === "" ? Object.fromEntries(Object.entries(this.broughtIn(path)).filter(([p]) => repoOf(p, inner) !== "")) : all;
    for (const [p, mark] of Object.entries(brought)) others[under(rel, p)] = mark;
    this.db.prepare("UPDATE copies SET settings_json = ? WHERE path = ?").run(JSON.stringify(others), path);
  }
  private broughtIn(path: string): Brought {
    const row = this.db.prepare("SELECT settings_json FROM copies WHERE path = ?").get(path) as { settings_json: string | null } | undefined;
    return row?.settings_json ? (JSON.parse(row.settings_json) as Brought) : {};
  }

  /** The copy a folder is or lies in, and where in it. */
  copyOver(folder: string): { path: string; rel: string } {
    for (let at = folder; dirname(at) !== at; at = dirname(at)) if (this.copyAt(at)) return { path: at, rel: at === folder ? "" : folder.slice(at.length + 1) };
    return { path: folder, rel: "" };
  }

  /** The chat is gone: its folder goes too, unless something in it is nowhere else. The branch always stays. */
  async release(path: string, left: CopyLeftover | null): Promise<void> {
    const copy = this.copyAt(path);
    if (!copy) return;
    await this.lock.run(copy.projectId, async () => {
      if (this.others(copy, null) > 0) return;
      const root = this.deps.store.getProject(copy.projectId)?.rootPath;
      if (copy.state === "ready" && existsSync(copy.path)) {
        if (left === null || isSomething(left) || root === undefined) return;
        await this.deps.leaving?.(copy.path);
        await removeInner(root, copy.path, copy.inner ?? {});
        const r = await git(root, ["worktree", "remove", "--force", "--end-of-options", copy.path], { timeoutMs: null });
        if (r.code !== 0) return console.error(`could not take away the copy ${copy.path} (exit ${r.code})`);
      }
      if (root !== undefined) {
        await removeInner(root, copy.path, copy.inner ?? {});
        await this.forget(root, copy.path);
      }
      this.db.prepare("DELETE FROM copies WHERE path = ?").run(copy.path);
    });
  }

  /** The folder of a branch that is merged. Its chats stay; `prepare` makes it again when one goes on. Whoever asks has looked that nothing in it gets lost. */
  async removeFolder(path: string): Promise<void> {
    const copy = this.copyAt(path);
    if (!copy) throw new AppError("conflict", "Z7 Code did not make this folder, so it stays.");
    await this.lock.run(copy.projectId, async () => {
      const { rootPath: root } = this.project(copy.projectId);
      await this.deps.leaving?.(copy.path);
      // Git takes away no folder with submodules in it unless it is told to, and then it does not look any more.
      const parted = (await submodulesOf(copy.path)).length > 0 || (await innerRepos(copy.path)).length > 0;
      if (parted && (await this.inside(copy.projectId, copy.path)).stays.some((s) => s.what !== "commits")) throw new AppError("conflict", "Something in the folder is nowhere else, so it stays. Commit it or put it away, then try again.");
      if (parted) await removeInner(root, copy.path, copy.inner ?? {});
      const r = await git(root, ["worktree", "remove", ...(parted ? ["--force"] : []), "--end-of-options", copy.path], { timeoutMs: null });
      if (r.code !== 0) throw new AppError("internal", "The folder could not be removed. Close programs that use it and try again.");
      this.wasRemoved(copy.path);
    });
  }

  /** The folders that are copies of a repo: those the app made, and others git knows in the app's folder. Never one of the user's. */
  async placesOf(projectId: string): Promise<{ path: string; branch: string | null; copy: Copy | null; known: boolean }[]> {
    const { rootPath: root } = this.project(projectId);
    const r = await git(root, ["worktree", "list", "--porcelain", "-z"]);
    // Git names the user's own folder first.
    const inGit = r.stdout.split("\0\0").filter(Boolean).slice(1).map((block) => {
      const lines = block.split("\0");
      const of = (word: string) => lines.find((l) => l.startsWith(`${word} `))?.slice(word.length + 1);
      return { path: of("worktree") ?? "", branch: of("branch")?.replace("refs/heads/", "") ?? null };
    });
    const mine = this.copies(projectId).filter((c) => c.state === "ready");
    const taken = new Set(mine.map((c) => realPath(c.path)));
    return [
      ...mine.map((c) => ({ path: c.path, branch: c.branch, copy: c, known: inGit.some((g) => realPath(g.path) === realPath(c.path)) })),
      ...inGit.filter((g) => !taken.has(realPath(g.path)) && this.copyAt(g.path) === null && this.isOurs(g.path) && !this.isPart(g.path)).map((g) => ({ ...g, copy: null, known: true })),
    ];
  }

  /** Takes a copy away with all that is in it; whoever asks has looked, and has the folder for itself. The branch stays, and so do its chats. */
  async takeAway(projectId: string, path: string): Promise<void> {
    await this.lock.run(projectId, async () => {
      const { rootPath: root } = this.project(projectId);
      const copy = this.copyAt(path);
      if (realPath(path) === realPath(root) || !(copy?.projectId === projectId || (copy === null && this.isOurs(path)))) throw new AppError("conflict", "Z7 Code did not make this folder, so it stays.");
      await this.deps.leaving?.(path);
      await removeInner(root, path, copy?.inner ?? {});
      const r = await this.forget(root, path);
      if (existsSync(path)) {
        console.error(`could not take away the copy ${path} (exit ${r.code})`);
        throw new AppError("internal", "The folder could not be removed. Close programs that use it and try again.");
      }
      if (copy && this.others(copy, null) === 0) this.db.prepare("DELETE FROM copies WHERE path = ?").run(path);
      else this.wasRemoved(path);
    });
  }

  private wasRemoved(path: string): void {
    this.db.prepare("UPDATE copies SET removed_at = ?, packages_json = NULL, settings_json = NULL WHERE path = ?").run(new Date().toISOString(), path);
  }

  /** Git takes away this one folder, if it is there, and what it knows of it. Not `prune`: that also forgets the user's own ones on a disk that is not connected. */
  private forget(root: string, path: string): Promise<ExecResult> {
    return git(root, ["worktree", "remove", "--force", "--force", "--end-of-options", path], { timeoutMs: null });
  }

  /** What git calls GitHub in this repo, usually "origin". */
  async remoteName(projectId: string): Promise<string | null> {
    return (await this.remote(this.project(projectId).rootPath))?.name ?? null;
  }

  async remoteAt(folder: string): Promise<string | null> {
    return (await this.remote(folder))?.name ?? null;
  }

  /** The user's own folder was moved: the copies have to find it again. */
  async repair(projectId: string): Promise<void> {
    const paths = this.copies(projectId).map((c) => c.path).filter((p) => existsSync(p));
    if (paths.length === 0) return;
    const { rootPath } = this.project(projectId);
    await git(rootPath, ["worktree", "repair", "--end-of-options", ...paths]);
    await repairInner(rootPath, paths);
  }

  copyAt(path: string): Copy | null {
    return this.copyRow("path = ?", path);
  }

  // ---------- the small parts ----------

  private others(copy: Copy, threadId: string | null): number {
    return this.deps.store.listThreads({ projectId: copy.projectId, includeArchived: true }).filter((t) => t.worktreePath === copy.path && t.id !== threadId).length;
  }

  private async nameFrom(text: string, signal: AbortSignal): Promise<string | null> {
    try {
      const name = await this.deps.nameFor?.(text, signal);
      return name ? branchFrom(name) : null;
    } catch (err) {
      if (!signal.aborted) console.error("no name for the new branch from Claude; using the words of the message", err);
      return null;
    }
  }

  /** This name, or with a number behind it: git takes no two that differ only in case, nor "a" beside "a/b". */
  private async freeName(projectId: string, root: string, name: string): Promise<string> {
    const r = await this.must(git(root, ["for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes"]));
    const taken = new Set(this.copies(projectId).map((c) => c.branch.toLowerCase()));
    for (const ref of r.stdout.split("\n").filter(Boolean)) taken.add(ref.replace(/^refs\/heads\/|^refs\/remotes\/[^/]+\//, "").toLowerCase());
    const clashes = (n: string) => {
      const low = n.toLowerCase();
      return taken.has(low) || [...taken].some((t) => t.startsWith(`${low}/`) || low.startsWith(`${t}/`));
    };
    // Inside a name that is taken no number helps: then it gets dashes for its slashes.
    const start = [...taken].some((t) => name.toLowerCase().startsWith(`${t}/`)) ? name.replaceAll("/", "-") : name;
    for (let n = 1, tried = start; ; tried = `${start}-${++n}`) if (!clashes(tried)) return tried;
  }

  /** Keeps the name and the folder for one branch. */
  private take(project: Project, branch: string, isNew: boolean, baseBranch: string | null, baseSha: string | null): Copy {
    const all = this.deps.settings.get().copiesFolder;
    const start = join(all, basename(project.rootPath), branch.replaceAll("/", "-"));
    let path = start;
    for (let n = 2; existsSync(path) || this.copyAt(path); n++) path = `${start}-${n}`;
    return this.saveCopy({ path, projectId: project.id, branch, state: "making", isNew, baseBranch, baseSha });
  }

  private saveCopy(c: Copy): Copy {
    this.db
      .prepare(
        `INSERT INTO copies (${COPY_COLUMNS}, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (path) DO UPDATE SET state = excluded.state, base_branch = excluded.base_branch, base_sha = excluded.base_sha`,
      )
      .run(c.path, c.projectId, c.branch, c.state, Number(c.isNew), c.baseBranch, c.baseSha, new Date().toISOString());
    return c;
  }

  private copyOf(projectId: string, branch: string): Copy | null {
    return this.copyRow("project_id = ? AND branch = ?", projectId, branch);
  }

  private copyRow(where: string, ...args: string[]): Copy | null {
    const row = this.db.prepare(`SELECT ${ALL_COLUMNS} FROM copies WHERE ${where}`).get(...args) as Record<string, string | number | null> | undefined;
    return row ? copyFrom(row) : null;
  }

  copies(projectId: string): Copy[] {
    return (this.db.prepare(`SELECT ${ALL_COLUMNS} FROM copies WHERE project_id = ?`).all(projectId) as Record<string, string | number | null>[]).map(copyFrom);
  }

  /** Branches by name, last changed first. */
  private async refs(root: string, remote: Remote | null): Promise<Map<string, { here: boolean; there: boolean }>> {
    const there = remote ? `refs/remotes/${remote.name}/` : null;
    const r = await git(root, ["for-each-ref", "--sort=-committerdate", "--format=%(refname)", "refs/heads", ...(there ? [there] : [])]);
    const out = new Map<string, { here: boolean; there: boolean }>();
    for (const ref of r.stdout.split("\n").filter(Boolean)) {
      const local = ref.startsWith("refs/heads/");
      const name = local ? ref.slice("refs/heads/".length) : ref.slice(there!.length);
      if (!local && name === "HEAD") continue;
      const known = out.get(name) ?? { here: false, there: false };
      out.set(name, { here: known.here || local, there: known.there || !local });
    }
    return out;
  }

  /** Branches that are open in a folder we did not make → that folder. */
  private async folders(root: string): Promise<Map<string, string>> {
    const r = await git(root, ["worktree", "list", "--porcelain", "-z"]);
    const out = new Map<string, string>();
    let folder = "";
    for (const line of r.stdout.split("\0")) {
      if (line.startsWith("worktree ")) folder = line.slice("worktree ".length);
      else if (line.startsWith("branch refs/heads/") && !this.isOurs(folder)) out.set(line.slice("branch refs/heads/".length), folder);
    }
    return out;
  }

  /** It lies in a copy of another repo, or is on its way into one: it goes with that. */
  private isPart(folder: string): boolean {
    const at = realPath(folder);
    return /[/\\]\.inner-[0-9a-f]+[/\\]/.test(at) || (this.db.prepare("SELECT path FROM copies").all() as { path: string }[]).some((c) => at.startsWith(realPath(c.path) + sep));
  }

  private isOurs(folder: string): boolean {
    if (this.copyAt(folder)) return true;
    const all = this.deps.settings.get().copiesFolder;
    return folder.startsWith(all + sep) || folder.startsWith(realPath(all) + sep);
  }

  private async remote(root: string): Promise<Remote | null> {
    const all = (await remotesIn(root)).split("\n").filter(Boolean).map((line) => {
      const at = line.indexOf(" ");
      return { name: line.slice("remote.".length, at - ".url".length), repo: parseRemote(line.slice(at + 1), ["github.com", ...this.deps.access.hosts()]) };
    });
    all.sort((a, b) => Number(b.name === "origin") - Number(a.name === "origin"));
    return all.find((x) => x.repo !== null) ?? all[0] ?? null;
  }

  /** The branch everything goes back into. Null = the repo has no commits. */
  private async mainBranch(root: string, remote: Remote | null): Promise<string | null> {
    const exists = async (name: string) => (await this.has(root, `refs/heads/${name}`)) || (remote !== null && (await this.has(root, `refs/remotes/${remote.name}/${name}`)));
    const names: string[] = [];
    const set = remote?.repo ? this.defaultBranch(remote.repo) : null;
    if (set !== null) names.push(set);
    if (remote) {
      const head = await git(root, ["symbolic-ref", "--quiet", `refs/remotes/${remote.name}/HEAD`]);
      if (head.code === 0) names.push(head.stdout.trim().slice(`refs/remotes/${remote.name}/`.length));
    }
    names.push("main", "master", "trunk", "develop");
    for (const name of names) if (name && (await exists(name))) return name;
    const own = (await git(root, ["symbolic-ref", "--quiet", "--short", "HEAD"])).stdout.trim();
    return own !== "" && (await exists(own)) ? own : null;
  }

  private defaultBranch(repo: RepoName): string | null {
    const row = this.db.prepare("SELECT default_branch FROM github_repos WHERE lower(host || '/' || owner || '/' || name) = ? AND default_branch IS NOT NULL LIMIT 1").get(repoKey(repo)) as { default_branch: string } | undefined;
    return row?.default_branch ?? null;
  }

  /** The commit a new branch from `base` begins at: as it is on GitHub, or here when it is only here. */
  private async startOf(root: string, remote: Remote | null, base: string): Promise<string | null> {
    return (remote && (await this.sha(root, `refs/remotes/${remote.name}/${base}`))) ?? (await this.sha(root, `refs/heads/${base}`));
  }

  private async sha(root: string, ref: string): Promise<string | null> {
    const r = await git(root, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`]);
    return r.code === 0 ? r.stdout.trim().split("\n").at(-1)! : null;
  }

  private async has(root: string, ref: string): Promise<boolean> {
    return (await this.sha(root, ref)) !== null;
  }

  /** True = the user's folder has changes that are in no commit. Not knowing counts as no. */
  private async isDirty(root: string): Promise<boolean> {
    for (const rel of await innerRepos(root)) if (await this.isDirtyAt(join(root, rel))) return true;
    return this.isDirtyAt(root);
  }
  private async isDirtyAt(root: string): Promise<boolean> {
    const r = await git(root, ["status", "--porcelain", "--ignore-submodules=all", "--", ".", ...without(await innerRepos(root))], { timeoutMs: 15_000 });
    return r.code === 0 && r.stdout.trim() !== "";
  }

  /** Git that may have to fetch something (big files, repos inside the repo) as the right account. */
  private async online(cwd: string, remote: Remote | null, args: string[], options: Omit<ExecOptions, "cwd">): Promise<ExecResult> {
    return remote?.repo ? this.deps.access.asAccount(cwd, remote.repo, args, options) : git(cwd, args, { ...options, apart: true });
  }

  private async must(work: Promise<ExecResult>): Promise<ExecResult> {
    const r = await work;
    if (r.code === 0) return r;
    console.error(`git did not do it (exit ${r.code}): ${r.stderr.slice(0, 500)}`);
    throw new AppError("internal", gitProblem(r) === "space" ? "There is no room left on this computer. Free some space, then try again." : "Git could not work with this repo. Check that its folder can be written to and no other git program is busy in it, then try again.");
  }

  private project(projectId: string): Project {
    const project = this.deps.store.getProject(projectId);
    if (!project) throw new AppError("not_found", "This repo is no longer in the list. Press “Open a folder” on the left and pick its folder, then try again.");
    return project;
  }

  private get db() {
    return this.deps.store.db;
  }
}

function copyFrom(r: Record<string, string | number | null>): Copy {
  return { path: String(r.path), projectId: String(r.project_id), branch: String(r.branch), state: r.state === "ready" ? "ready" : "making", isNew: r.is_new === 1, baseBranch: r.base_branch as string | null, baseSha: r.base_sha as string | null, inner: r.inner_json ? (JSON.parse(String(r.inner_json)) as Record<string, InnerCopy>) : {} };
}

/** Something in it is nowhere else. */
export const isSomething = (left: Pick<CopyLeftover, "files" | "commits" | "own">): boolean => left.files + left.commits + left.own.count > 0;

const missing = (project: Project) => new AppError("not_found", `The folder of ${project.title} is missing. Find it again in the list on the left, then start the chat.`);
const gone = (branch: string) => new AppError("not_found", `The branch ${branch} is no longer there; it may have been deleted on GitHub. Start a new chat and pick another branch.`);
const stopped = () => new AppError("conflict", "Stopped.");

/** Files in a folder git does not look into. */
function filesIn(root: string, rel: string): string[] {
  if (!existsSync(join(root, rel))) return [];
  return readdirSync(join(root, rel), { withFileTypes: true }).flatMap((e) => (comesBack(e.name) ? [] : e.isDirectory() ? filesIn(root, `${rel}/${e.name}`) : [`${rel}/${e.name}`]));
}

function pushProblem(r: ExecResult, branch: string): AppError {
  const text = `${r.stdout}\n${r.stderr}`;
  if (/non-fast-forward|fetch first|stale info/i.test(text)) return new AppError("conflict", `Someone else pushed to ${branch} meanwhile. Ask in the chat to bring in their changes, then push again.`);
  if (/workflow.*scope|without .workflow. scope/i.test(text)) return new AppError("conflict", "GitHub does not let this account change workflow files from here. Sign in again and allow it, or push this change from your terminal.");
  if (/protected branch|GH006|GH013|pre-receive hook declined|rule violations/i.test(text)) return new AppError("conflict", `The rules of this repo on GitHub don't allow this push to ${branch}. Someone who manages the repo can change them.`);
  switch (gitProblem(r)) {
    case "denied":
      return new AppError("conflict", "None of your accounts may push to this repo. Ask for access, or sign in with the account that has it.");
    case "network":
      return new AppError("internal", "The connection to GitHub was lost. Check the internet connection, then push again.");
    default:
      console.error(`push of ${branch} failed (exit ${r.code})`);
      return new AppError("internal", "GitHub did not take the push. Try again in a moment.");
  }
}
