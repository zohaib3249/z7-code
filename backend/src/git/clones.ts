import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, realpathSync, renameSync } from "node:fs";
import { rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { CloneView, RepoName } from "../../../shared/work.ts";
import type { ChatStore } from "../chats/store.ts";
import type { Project } from "../chats/types.ts";
import type { GitHub } from "../github/github.ts";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import { KeyedLock } from "../lib/keyedLock.ts";
import type { SettingsStore } from "../settings/store.ts";
import { tilde } from "../skills/places.ts";
import { gitProblem, type GitAccess } from "./access.ts";
import { git } from "./git.ts";
import { parseRemote, repoKey } from "./remote.ts";

type Problem = NonNullable<CloneView["problem"]>;
interface Row {
  project_id: string;
  host: string;
  owner: string;
  name: string;
  problem_kind: Problem["kind"] | null;
  problem_text: string | null;
}
interface Running {
  stop: AbortController;
  done: Promise<void>;
  /** Chats that wait for it. */
  waiting: number;
  step: string | null;
  percent: number | null;
  account: string | null;
  notes: string[];
}

export interface ClonesDeps {
  store: ChatStore;
  github: GitHub;
  access: GitAccess;
  settings: SettingsStore;
  changes: Changes;
  /** The repo of the list that is this one on GitHub. */
  localOf: (repo: RepoName) => Promise<string | null>;
  /** Where repos go when the user never chose a folder. */
  suggestedFolder: () => string;
}

/** Steps git tells about, in order, and how much of the whole each is. */
const STEPS: [RegExp, string, number, number][] = [
  [/^remote: Counting/, "Getting ready", 0, 2],
  [/^remote: Compressing/, "Getting ready", 2, 5],
  [/^Receiving objects/, "Downloading", 5, 85],
  [/^Resolving deltas/, "Putting it together", 85, 95],
  [/^(Updating files|Filtering content)/, "Writing files", 95, 100],
];
const TELL_EVERY_MS = 300;

/**
 * Repos that a chat was started in and that are not on this computer yet. Such a repo is in the list from its first
 * message on; the chat's first step clones it. A clone grows in a hidden folder beside its place and is moved there
 * when it is whole, so half of one is never taken for a repo.
 */
export class Clones {
  private readonly deps: ClonesDeps;
  private readonly running = new Map<string, Running>();
  private readonly lock = new KeyedLock();
  /** What came up while a repo was put in the list. Its first chat says it. */
  private readonly unsaid = new Map<string, string[]>();
  private closing = false;
  /** Why nothing big is put on the disk now. */
  noRoom: () => Promise<string | null> = async () => null;

  constructor(deps: ClonesDeps) {
    this.deps = deps;
  }

  /** What nobody waits for any more goes away. Call at start-up. */
  async recover(): Promise<void> {
    for (const { project_id: id } of this.db.prepare("SELECT project_id FROM clones").all() as { project_id: string }[]) await this.tidy(id);
  }

  async stop(): Promise<void> {
    this.closing = true;
    const all = [...this.running.values()];
    for (const r of all) r.stop.abort();
    await Promise.all(all.map((r) => r.done));
  }

  /** Do something with this repo of the list. It is put there, without a folder yet, if it isn't; and taken out again when that fails. */
  async use<T>(repo: RepoName, work: (projectId: string) => T | Promise<T>): Promise<T> {
    checkRepo(repo);
    let projectId: string | null = null;
    try {
      return await this.lock.run(repoKey(repo), async () => work((projectId = await this.projectOf(repo))));
    } catch (err) {
      if (projectId !== null) await this.tidy(projectId);
      throw err;
    }
  }

  private async projectOf(repo: RepoName): Promise<string> {
    const known = await this.deps.localOf(repo);
    if (known !== null) return known;
    const { store, changes } = this.deps;
    const place = await this.placeFor(repo, null);
    const key = `${repo.host}/${repo.owner}/${repo.name}`;
    const before = this.db.prepare("SELECT repo_key FROM projects WHERE root_path = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC LIMIT 1").get(place.path) as { repo_key: string | null } | undefined;
    // It was here once: its chats come back too.
    const project = (before?.repo_key?.toLowerCase() === repoKey(repo) ? store.reviveProject(place.path) : null) ?? store.createProject({ title: repo.name, rootPath: place.path });
    this.db.prepare("UPDATE projects SET repo_key = ? WHERE id = ?").run(key, project.id);
    if (!place.here) this.db.prepare("INSERT OR REPLACE INTO clones (project_id, host, owner, name) VALUES (?, ?, ?, ?)").run(project.id, repo.host, repo.owner, repo.name);
    this.unsaid.set(project.id, [...(place.here ? [usedFrom(repo, place.path)] : []), ...place.notes]);
    changes.tell("repos");
    return project.id;
  }

  /** Its name on GitHub while it is not here yet. Null = it is here, or not one of ours to get. */
  coming(projectId: string): RepoName | null {
    const row = this.row(projectId);
    return row && nameOf(row);
  }

  view(projectId: string): CloneView | null {
    const row = this.row(projectId);
    const project = this.deps.store.getProject(projectId);
    if (!row || !project) return null;
    const run = this.running.get(projectId);
    return {
      repo: nameOf(row),
      state: run ? "cloning" : row.problem_kind ? "failed" : "waiting",
      step: run?.step ?? null,
      percent: run?.percent ?? null,
      problem: !run && row.problem_kind ? { kind: row.problem_kind, message: row.problem_text ?? "" } : null,
      folder: tilde(project.rootPath),
      account: run?.account ?? this.deps.access.accountsFor(nameOf(row))[0] ?? null,
    };
  }

  /**
   * Resolves when the repo is here; several askers share one clone. `signal` = this one no longer waits; when nobody
   * does, the clone is called off and nothing is left of it. The result = what the user should know.
   */
  async bring(projectId: string, signal: AbortSignal): Promise<string[]> {
    if (!this.row(projectId)) return this.say(projectId);
    if (signal.aborted) throw stopped();
    const run = this.running.get(projectId) ?? this.launch(projectId);
    run.waiting++;
    try {
      const over = new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
      await Promise.race([run.done, over]);
      // Closing the app is not calling it off: the chat clones again next time.
      if (this.closing) await over;
    } finally {
      if (--run.waiting === 0 && signal.aborted) {
        run.stop.abort();
        await run.done;
      }
    }
    if (signal.aborted) throw stopped();
    const row = this.row(projectId);
    if (row) throw new AppError("conflict", row.problem_text ?? "The clone was stopped. Try again.");
    return [...run.notes, ...this.say(projectId)];
  }

  private say(projectId: string): string[] {
    const notes = this.unsaid.get(projectId) ?? [];
    this.unsaid.delete(projectId);
    return notes;
  }

  /** Out of the list again when no chat is left that wanted it. A repo that is here stays. */
  async tidy(projectId: string): Promise<void> {
    const row = this.row(projectId);
    if (!row || this.running.has(projectId)) return;
    const { store, changes } = this.deps;
    await this.lock.run(repoKey(nameOf(row)), async () => {
      const project = store.getProject(projectId);
      if (project && store.listThreads({ projectId, includeArchived: true }).length > 0) return;
      if (project) await rm(halfOf(project.rootPath, row), { recursive: true, force: true, maxRetries: 3 });
      // Both at once: a repo without its row would look like one whose folder is gone.
      this.db.prepare("DELETE FROM clones WHERE project_id = ?").run(projectId);
      this.unsaid.delete(projectId);
      if (project) {
        // Its place is free: a repo the user puts there is a new one.
        store.moveProject(projectId, `${project.rootPath}#${projectId}`);
        store.removeProject(projectId);
      }
      changes.tell("repos");
    });
  }

  private launch(projectId: string): Running {
    const run: Running = { stop: new AbortController(), done: Promise.resolve(), waiting: 0, step: null, percent: null, account: null, notes: [] };
    this.running.set(projectId, run);
    this.db.prepare("UPDATE clones SET problem_kind = NULL, problem_text = NULL WHERE project_id = ?").run(projectId);
    run.done = this.clone(projectId, run)
      .catch((err: unknown) => {
        console.error(`the clone for ${projectId} broke off`, err);
        this.fail(projectId, { kind: "other", message: "The clone did not work. Try again." });
      })
      .finally(() => {
        this.running.delete(projectId);
        this.deps.changes.tell("clones");
        this.deps.changes.tell("repos");
      });
    this.deps.changes.tell("clones");
    return run;
  }

  private async clone(projectId: string, run: Running): Promise<void> {
    const { store, access, changes } = this.deps;
    const repo = nameOf(this.row(projectId)!);
    let place: Place;
    try {
      // Asked again: since it was put in the list another folder may have been chosen, or something else be there.
      place = await this.placeFor(repo, projectId);
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      return this.fail(projectId, { kind: "folder", message: err.message });
    }
    const half = halfOf(place.path, repo);
    const clean = () => rm(half, { recursive: true, force: true, maxRetries: 3 });
    const full = place.here ? null : await this.noRoom();
    if (full !== null) return this.fail(projectId, { kind: "space", message: full });
    if (!place.here) {
      await clean();
      let told = 0;
      const { result } = await access.run(dirname(place.path), repo, (url) => ["clone", "--progress", "--", url, half], {
        timeoutMs: null,
        signal: run.stop.signal,
        onAccount: (login) => (run.account = login),
        onStderr: (text) => {
          for (const line of text.split(/[\r\n]+/)) {
            const step = STEPS.find(([is]) => is.test(line));
            const percent = /(\d+)%/.exec(line)?.[1];
            if (!step || percent === undefined) continue;
            run.step = step[1];
            run.percent = Math.round(step[2] + ((step[3] - step[2]) * Number(percent)) / 100);
          }
          if (Date.now() - told < TELL_EVERY_MS) return;
          told = Date.now();
          changes.tell("clones");
        },
      });
      if (run.stop.signal.aborted || result.code !== 0) {
        await clean();
        return run.stop.signal.aborted ? undefined : this.fail(projectId, problemOf(gitProblem(result), repo));
      }
      await this.setAddress(half, repo);
      try {
        renameSync(half, place.path);
      } catch {
        // Something else was put there meanwhile.
        const next = await this.placeFor(repo, projectId);
        if (!next.here) renameSync(half, next.path);
        else await clean();
        place = next;
      }
    }
    if (store.getProject(projectId)?.rootPath !== place.path) store.moveProject(projectId, place.path);
    this.db.prepare("DELETE FROM clones WHERE project_id = ?").run(projectId);
    run.notes = [place.here ? usedFrom(repo, place.path) : `Got ${repo.name} from GitHub into ${tilde(place.path)}.${place.taken ? ` There was already something else in ${tilde(place.taken)}.` : ""}`, ...place.notes];
  }

  /** Where it goes: under its own name in the working folder, with a number behind it when that is taken. */
  private async placeFor(repo: RepoName, projectId: string | null): Promise<Place> {
    const { settings, store, suggestedFolder } = this.deps;
    const notes: string[] = [];
    let working = settings.get().workingFolder;
    if (working === null) {
      working = suggestedFolder();
      settings.update({ workingFolder: working }, true);
      working = settings.get().workingFolder!;
      notes.push(`Your repos go into ${tilde(working)} from now on. You can choose another folder in Settings.`);
    }
    try {
      mkdirSync(working, { recursive: true });
      working = realpathSync(working);
    } catch {
      throw new AppError("conflict", `The working folder ${tilde(working)} is not there and can't be made. Connect its disk or choose another folder in Settings, then try again.`);
    }
    const others = new Set(store.listProjects().filter((p: Project) => p.id !== projectId).map((p) => p.rootPath));
    for (let n = 1; ; n++) {
      const path = join(working, n === 1 ? repo.name : `${repo.name}-${n}`);
      const here = existsSync(path) && !isEmpty(path);
      if (others.has(path) || (here && !(await this.isSame(path, repo)))) continue;
      return { path, here, taken: n === 1 ? null : join(working, repo.name), notes };
    }
  }

  /** So the user's own git reaches GitHub the way they set it up. The app itself does not depend on it. */
  private async setAddress(folder: string, { host, owner, name }: RepoName): Promise<void> {
    const r = await this.deps.github.gh(["config", "get", "git_protocol", "--host", host]);
    const url = r.stdout.trim() === "ssh" ? `git@${host}:${owner}/${name}.git` : `https://${host}/${owner}/${name}.git`;
    await git(folder, ["remote", "set-url", "origin", url]);
  }

  private async isSame(folder: string, repo: RepoName): Promise<boolean> {
    if (!existsSync(join(folder, ".git"))) return false;
    const r = await git(folder, ["config", "--get-regexp", "^remote\\..*\\.url$"], { timeoutMs: 10_000 });
    return r.stdout.split("\n").some((line) => {
      const name = parseRemote(line.slice(line.indexOf(" ") + 1), [repo.host]);
      return name !== null && repoKey(name) === repoKey(repo);
    });
  }

  private fail(projectId: string, { kind, message }: Problem): void {
    this.db.prepare("UPDATE clones SET problem_kind = ?, problem_text = ? WHERE project_id = ?").run(kind, message, projectId);
  }

  private row(projectId: string): Row | null {
    return (this.db.prepare("SELECT * FROM clones WHERE project_id = ?").get(projectId) as Row | undefined) ?? null;
  }

  private get db() {
    return this.deps.store.db;
  }
}

interface Place {
  path: string;
  /** The same repo lies there already. */
  here: boolean;
  /** Its own name was taken by this. */
  taken: string | null;
  notes: string[];
}

const nameOf = ({ host, owner, name }: RepoName): RepoName => ({ host, owner, name });
const halfOf = (path: string, repo: RepoName) => join(dirname(path), `.z7-clone-${createHash("sha256").update(repoKey(repo)).digest("hex").slice(0, 12)}`);
const usedFrom = (repo: RepoName, path: string) => `${repo.name} was already in ${tilde(path)}, so it is used from there.`;
const stopped = () => new AppError("conflict", "Stopped.");

function problemOf(kind: ReturnType<typeof gitProblem>, { owner, name }: RepoName): Problem {
  switch (kind) {
    case "space":
      return { kind, message: "There is no room left on this computer. Free some space, then try again." };
    case "denied":
      return { kind, message: `None of your accounts can open ${owner}/${name}. Ask for access, or sign in with the account that has it.` };
    case "network":
      return { kind, message: "The connection to GitHub was lost. Check the internet connection, then try again." };
    default:
      return { kind, message: "The clone did not work. Try again." };
  }
}

/** The names become part of an address. */
export function checkRepo({ host, owner, name }: RepoName): void {
  if (![host, owner, name].every((x) => /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/.test(x) || /^\.[A-Za-z0-9_-][A-Za-z0-9_.-]{0,98}$/.test(x))) throw new AppError("bad_request", "This is not the address of a repo. Pick the repo from the list.");
}

const isEmpty = (path: string) => {
  try {
    return readdirSync(path).length === 0;
  } catch {
    return false;
  }
};
