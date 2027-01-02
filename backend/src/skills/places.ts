import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve, sep } from "node:path";
import { readNotHere } from "../../../shared/notHere.ts";
import { WITHOUT_REPO } from "../../../shared/withoutRepo.ts";
import type { ChatStore } from "../chats/store.ts";
import { AppError } from "../lib/errors.ts";
import { once } from "../lib/once.ts";
import { git } from "../git/git.ts";
import { parseRemote } from "../git/remote.ts";
import type { SettingsStore } from "../settings/store.ts";
import { isFolder, namesIn } from "./files.ts";
import type { SkillPlace } from "./types.ts";

export interface Place {
  place: Exclude<SkillPlace, "builtin" | "plugin">;
  /** Everything written for this place stays below it. */
  root: string;
  /** The user said no to the files for Claude in `.claude` of this repo. */
  noClaude?: boolean;
}

const INSIDE = "inside:";
/** What to ask with for a repo that lies in another one's folder and may not be in the list. */
export const insideId = (root: string): string => `${INSIDE}${root}`;

export interface PlacesDeps {
  store: ChatStore;
  settings: SettingsStore;
  dataDir: string;
}

/** Finds the folders with agents and rules: this computer's own, the team rules repo, and one repo. */
export class Places {
  private readonly deps: PlacesDeps;

  constructor(deps: PlacesDeps) {
    this.deps = deps;
  }

  /** The most general first. `projectId` null = only what holds for every repo; one that is not here yet goes by its name. */
  all(projectId: string | null): Place[] {
    return once(`places:${projectId}`, () => this.look(projectId));
  }
  private look(projectId: string | null): Place[] {
    const { settings, dataDir } = this.deps;
    const { teamRepo } = settings.get();
    const out: Place[] = [{ place: "computer", root: dataDir }];
    const away = readNotHere(projectId);
    const repo = projectId === null || projectId === WITHOUT_REPO || away ? null : this.repo(projectId);
    if (teamRepo !== null && isFolder(teamRepo)) {
      out.push({ place: "team", root: teamRepo });
      const name = away || repo ? this.teamName(teamRepo, away?.name ?? remoteName(repo!) ?? basename(repo!)) : null;
      if (name) out.push({ place: "teamRepo", root: join(teamRepo, "repos", name) });
    }
    if (repo) out.push({ place: "repo", root: repo, ...(this.deps.store.getProject(projectId!)?.settingsUse === "off" ? { noClaude: true } : {}) });
    return out;
  }

  get(projectId: string | null, place: SkillPlace): Place {
    if (place === "repo" && readNotHere(projectId)) throw notHereYet();
    const found = this.all(projectId).find((p) => p.place === place);
    if (!found) throw new AppError("not_found", place === "repo" || place === "teamRepo" ? "Pick a repo first." : "The skills repo is not there. Check it in Settings.");
    return found;
  }

  /** Where something new for every repo is written: with the team if there is a rules repo, else on this computer. */
  everyRepo(): Place {
    const all = this.all(null);
    return all.find((p) => p.place === "team") ?? all[0]!;
  }

  /** Set, but not there (an external disk, a moved folder). */
  teamMissing(): string | null {
    const { teamRepo } = this.deps.settings.get();
    return teamRepo !== null && !isFolder(teamRepo) ? `The skills repo is not at ${tilde(teamRepo)} any more, so its agents and rules are not used. Put it back or change it in Settings.` : null;
  }

  repo(projectId: string): string {
    if (readNotHere(projectId)) throw notHereYet();
    if (projectId.startsWith(INSIDE)) return projectId.slice(INSIDE.length);
    const project = this.deps.store.getProject(projectId);
    if (!project) throw new AppError("not_found", "This repo is no longer in the list. Reload the page to see the current list.");
    return project.rootPath;
  }

  /** The folder of this repo under `repos/`: named like on GitHub. Only a repo that is not there goes by its folder here. */
  private teamName(teamRepo: string, given: string): string | null {
    const name = given.toLowerCase();
    return once(`repos:${teamRepo}`, () => namesIn(join(teamRepo, "repos"), "folders")).find((t) => t.toLowerCase() === name) ?? null;
  }

  /** After a file was written: is it shared yet, and is this copy of the repo up to date? */
  async afterSaving({ place, root }: Place): Promise<string[]> {
    if (place === "computer") return [];
    const notes = [place === "repo" ? "Saved in your folder of this repo. It is not committed yet: commit it so others get it too." : "Saved in the skills repo on this computer. It is not committed yet: commit and push it so your team gets it."];
    const behind = Number((await git(root, ["rev-list", "--count", "HEAD..@{upstream}"])).stdout) || 0;
    if (behind > 0) notes.push(`This repo is ${behind} ${behind === 1 ? "change" : "changes"} behind GitHub. Get the latest before you commit.`);
    return notes;
  }
}

const notHereYet = () => new AppError("conflict", "This repo is not on this computer yet. It is cloned when its first chat starts.");

/** What it is called on GitHub. */
export const remoteName = (repo: string): string | null => remoteUrl(repo)?.replace(/\/+$/, "").replace(/\.git$/, "").split(/[/:]/).at(-1) || null;

/** Read without git, so it can be asked often. */
export function remoteUrl(repo: string): string | null {
  try {
    const path = join(gitFolder(repo), "config");
    if (!existsSync(path)) return null;
    return /\[remote "origin"\][^[]*?\n\s*url\s*=\s*(\S+)/.exec(readFileSync(path, "utf8"))?.[1] ?? null;
  } catch {
    return null;
  }
}

/** Every repo on GitHub this folder is a checkout of: a fork has two. "owner/name" in small letters, by the name of the remote. */
export function remotesOf(repo: string): ReadonlyMap<string, string> {
  return once(`remotes:${repo}`, () => readRemotes(repo));
}
function readRemotes(repo: string): Map<string, string> {
  try {
    const text = readFileSync(join(gitFolder(repo), "config"), "utf8");
    return new Map([...text.matchAll(/\[remote "([^"\n]+)"\]([^[]*)/g)].flatMap(([, remote, rest]) => {
      const at = parseRemote(/\n\s*url\s*=\s*(\S+)/.exec(rest!)?.[1] ?? "");
      return at?.host === "github.com" ? [[remote!, `${at.owner}/${at.name}`.toLowerCase()] as const] : [];
    }));
  } catch {
    return new Map();
  }
}

/** A worktree has a file `.git` that names the folder of the real one. */
function gitFolder(repo: string): string {
  const link = statSync(join(repo, ".git")).isFile() ? /^gitdir: (.+?)(?:\/worktrees\/[^/]+)?\s*$/.exec(readFileSync(join(repo, ".git"), "utf8"))?.[1] : null;
  return link ? resolve(repo, link) : join(repo, ".git");
}

export const tilde = (path: string) => (path === homedir() || path.startsWith(`${homedir()}${sep}`) ? `~${path.slice(homedir().length)}` : path);
