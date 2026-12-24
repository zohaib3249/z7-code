import { readdirSync, realpathSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import type { LocalRepo, RepoList, RepoName } from "../../../shared/work.ts";
import type { ChatStore } from "../chats/store.ts";
import type { Project } from "../chats/types.ts";
import { git } from "../git/git.ts";
import { parseRemote, repoKey } from "../git/remote.ts";
import type { GitHub } from "../github/github.ts";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import { isPlainFolder, isRepo, openFolder, openRepo } from "../lib/folders.ts";
import type { SettingsStore } from "../settings/store.ts";
import { isBusy } from "./chats.ts";

export interface ReposDeps {
  store: ChatStore;
  github: GitHub;
  settings: SettingsStore;
  changes: Changes;
  /** It is in the list, and its first chat gets it from GitHub. */
  isComing?: (projectId: string) => boolean;
}

/** The repos the left bar shows: those on this computer, and those that are only on GitHub. */
export class Repos {
  private readonly deps: ReposDeps;
  /** By folder: what git said, and the state of its settings file then. */
  private readonly names = new Map<string, { stamp: number; name: RepoName | null }>();
  private stopListening: (() => void) | undefined;

  constructor(deps: ReposDeps) {
    this.deps = deps;
  }

  start(): void {
    this.lookInWorkingFolder();
    this.stopListening = this.deps.changes.listen((what) => {
      if (what === "settings" && this.lookInWorkingFolder()) this.deps.changes.tell("repos");
    });
  }

  stop(): void {
    this.stopListening?.();
  }

  async list(): Promise<RepoList> {
    const { store, github } = this.deps;
    this.lookInWorkingFolder();
    const accounts = github.accounts();
    const hosts = [...new Set(["github.com", ...accounts.map((a) => a.host)])];
    const local = await Promise.all(store.listProjects().map(async (p): Promise<LocalRepo> => {
      const coming = this.deps.isComing?.(p.id) ?? false;
      return { projectId: p.id, coming, missing: !coming && !isRepo(p.rootPath) && !this.isPlain(p), ...(!coming && this.isPlain(p) ? { plain: true as const } : {}), github: await this.look(p, hosts), accounts: [] };
    }));
    const here = new Map<string, LocalRepo[]>();
    for (const l of local) if (l.github) here.set(repoKey(l.github), [...(here.get(repoKey(l.github)) ?? []), l]);
    const remote = github.repos().filter((r) => {
      const mine = here.get(repoKey(r));
      for (const l of mine ?? []) l.accounts = r.accounts;
      return !mine;
    });
    return { local, remote, accounts, ghMissing: github.ghMissing, checkedAt: github.checkedAt(), refreshing: github.refreshing };
  }

  /** Only a folder, without git. One that was a repo on GitHub and lost its git is not one: then something is wrong. */
  private isPlain(project: Project): boolean {
    return isPlainFolder(project.rootPath) && this.storedName(project) === null;
  }

  /** The one of the list that is this repo on GitHub; one that is really there first. */
  async find(repo: RepoName): Promise<string | null> {
    const same = (await this.list()).local.filter((l) => l.github && repoKey(l.github) === repoKey(repo));
    return (same.find((l) => !l.missing) ?? same[0])?.projectId ?? null;
  }

  /** Out of the list, not off the disk. */
  remove(projectId: string): void {
    const { store } = this.deps;
    if (!store.getProject(projectId)) return; // done already, maybe in another tab
    if (store.listThreads({ projectId, includeArchived: true }).some(isBusy)) {
      throw new AppError("conflict", "A chat is still working in this repo. Stop it first, then remove the repo from the list.");
    }
    store.removeProject(projectId);
    this.deps.changes.tell("repos");
  }

  async moved(projectId: string, path: string): Promise<void> {
    const { store } = this.deps;
    const project = store.getProject(projectId);
    if (!project) throw new AppError("not_found", "This repo is no longer in the list. Reload the page to see the current list.");
    const now = this.storedName(project) === null ? openFolder(path) : openRepo(path).path;
    if (now === project.rootPath) return;
    const twin = store.listProjects().find((p) => p.rootPath === now);
    if (twin && store.listThreads({ projectId: twin.id, includeArchived: true }).length > 0) throw new AppError("conflict", `${now} is already in the list as another repo. Pick the folder this repo was moved to, or remove this one from the list.`);
    const before = this.storedName(project);
    const found = await this.nameOf(now, ["github.com", ...this.deps.github.accounts().map((a) => a.host)]);
    if (before && (!found || repoKey(found) !== repoKey(before))) throw new AppError("conflict", `${now} is a different repo, not ${before.owner}/${before.name}. Pick the folder this repo was moved to.`);
    if (twin) {
      // Moved inside the working folder, it was added by itself as a new repo. Its place is free for this one.
      store.moveProject(twin.id, `${now}#${twin.id}`);
      store.removeProject(twin.id);
    }
    store.moveProject(projectId, now);
    this.deps.changes.tell("repos");
  }

  /** Repos that lie in the working folder are on this computer too. One the user removed is not added again. */
  private lookInWorkingFolder(): boolean {
    const { store, settings } = this.deps;
    const folder = settings.get().workingFolder;
    if (folder === null) return false;
    let added = false;
    let names: string[];
    try {
      names = readdirSync(folder);
    } catch {
      return false; // the settings page says so
    }
    for (const name of names) {
      // Names with a dot are not for people; a clone that is not ready yet has one.
      if (name.startsWith(".") || !isRepo(join(folder, name))) continue;
      try {
        const path = realpathSync(join(folder, name));
        if (store.knowsFolder(path)) continue;
        store.createProject({ title: basename(path), rootPath: path });
        added = true;
      } catch (err) {
        console.error(`could not add the repo ${name}`, err);
      }
    }
    return added;
  }

  /** What a folder is on GitHub, also one that is not in the list. */
  async nameAt(folder: string): Promise<RepoName | null> {
    return isRepo(folder) ? this.nameOf(folder, ["github.com", ...this.deps.github.accounts().map((a) => a.host)]) : null;
  }

  /** Its name on GitHub, kept for when the folder is gone: then it is the only way to know the repo again. */
  private async look(project: Project, hosts: string[]): Promise<RepoName | null> {
    if (!isRepo(project.rootPath)) return this.storedName(project);
    const name = await this.nameOf(project.rootPath, hosts);
    const key = name && `${name.host}/${name.owner}/${name.name}`;
    this.deps.store.db.prepare("UPDATE projects SET repo_key = ? WHERE id = ? AND repo_key IS NOT ?").run(key, project.id, key);
    return name;
  }

  private async nameOf(rootPath: string, hosts: string[]): Promise<RepoName | null> {
    const stamp = statSync(join(rootPath, ".git/config"), { throwIfNoEntry: false })?.mtimeMs ?? statSync(join(rootPath, ".git"), { throwIfNoEntry: false })?.mtimeMs;
    if (stamp === undefined) return null;
    const known = this.names.get(rootPath);
    if (known?.stamp === stamp) return known.name;
    const r = await git(rootPath, ["config", "--get-regexp", "^remote\\..*\\.url$"], { timeoutMs: 10_000 });
    const urls = r.stdout.split("\n").filter(Boolean).map((line) => ({ origin: line.startsWith("remote.origin.url "), url: line.slice(line.indexOf(" ") + 1) }));
    const name = urls.sort((a, b) => Number(b.origin) - Number(a.origin)).map((u) => parseRemote(u.url, hosts)).find((n) => n !== null) ?? null;
    this.names.set(rootPath, { stamp, name });
    return name;
  }

  private storedName(project: Project): RepoName | null {
    const { repo_key: key } = this.deps.store.db.prepare("SELECT repo_key FROM projects WHERE id = ?").get(project.id) as { repo_key: string | null };
    const [host, owner, name] = key?.split("/") ?? [];
    return host && owner && name ? { host, owner, name } : null;
  }
}
