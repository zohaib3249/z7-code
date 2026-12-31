import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import type { SetupFolder, SetupFoldersView } from "../../../shared/work.ts";
import type { ChatStore } from "../chats/store.ts";
import type { Project } from "../chats/types.ts";
import { parseRemote, repoKey } from "../git/remote.ts";
import type { RepoName } from "../../../shared/work.ts";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import { openFolder } from "../lib/folders.ts";
import { hasLaunch } from "../preview/launch.ts";
import { type Packages, setupFolders, venvsIn } from "./packages.ts";
import { settingFiles } from "./settingFiles.ts";

// A repo may be on this computer twice: once where the user works and everything is set up, once in the working folder,
// fresh from GitHub. Copies are made from the second and get their `.env`, packages and launch file from the first.

export interface SetupFromDeps {
  store: ChatStore;
  changes: Changes;
  packages: Pick<Packages, "bringAll">;
  nameAt: (folder: string) => Promise<RepoName | null>;
  /** The chats' own folders of a repo that are there now. */
  copiesOf: (projectId: string) => string[];
  /** Where to look. */
  home?: string;
}

/** Big, or none of it is code. */
const NOT_IN = new Set(["Library", "Applications", "Movies", "Music", "Pictures", "Public", "node_modules", "dist", "build", "venv", "target", "vendor"]);
const DEPTH = 5;
const MAX_FOLDERS = 20_000;
const LOOK_MS = 6000;

export class SetupFrom {
  private readonly deps: SetupFromDeps;

  constructor(deps: SetupFromDeps) {
    this.deps = deps;
  }

  /** The folders on this computer with the same repo, those with the most in them first. */
  async look(projectId: string): Promise<SetupFoldersView> {
    const project = this.project(projectId);
    const name = await this.deps.nameAt(project.rootPath);
    const skip = new Set([project.rootPath, ...this.deps.copiesOf(projectId)].map(real));
    const found = name === null ? [] : (await clonesOf(name, this.deps.home ?? homedir())).filter((p) => !skip.has(real(p)));
    const all = [...new Set([...(project.setupFrom === null ? [] : [project.setupFrom]), ...found])];
    const [own, ...others] = await Promise.all([project.rootPath, ...all].map(whatIsIn));
    return { own: own!, from: project.setupFrom, found: others.sort((a, b) => b.has.length - a.has.length) };
  }

  /** Copies that are there already get it too. Null = only the user's own folder. */
  async set(projectId: string, given: string | null): Promise<void> {
    const project = this.project(projectId);
    const path = given === null ? null : openFolder(given);
    if (path !== null) {
      if (path === real(project.rootPath)) throw new AppError("bad_request", "This is the repo's own folder, which is used already. Pick another folder that has the same repo.");
      if (this.deps.copiesOf(projectId).some((c) => path === real(c) || path.startsWith(real(c) + sep))) throw new AppError("bad_request", "This is a copy that belongs to a chat, and it goes away with it. Pick the folder where you set the project up yourself.");
      const [mine, theirs] = await Promise.all([this.deps.nameAt(project.rootPath), this.deps.nameAt(path)]);
      if (theirs === null || mine === null || repoKey(mine) !== repoKey(theirs)) throw new AppError("conflict", `${path} is not the same repo as ${project.title}. Pick a folder that was cloned from the same place.`);
    }
    if (path === project.setupFrom) return;
    const now = this.deps.store.setSetupFrom(projectId, path);
    this.deps.changes.tell("repos");
    for (const copy of path === null ? [] : this.deps.copiesOf(projectId)) {
      if (!existsSync(join(copy, ".git"))) continue;
      await this.deps.packages.bringAll(setupFolders(now), copy, true).catch((err: unknown) => console.error(`the setup could not be brought to ${copy}`, err));
    }
    this.deps.changes.tell("preview");
  }

  private project(id: string): Project {
    const project = this.deps.store.getProject(id);
    if (!project) throw new AppError("not_found", "This repo is no longer in the list. Reload the page to see the current list.");
    return project;
  }
}

async function whatIsIn(path: string): Promise<SetupFolder> {
  const settings = await settingFiles(path).catch(() => []);
  const inner = names(path).filter((n) => existsSync(join(path, n, "node_modules")));
  return { path, has: [...(settings.some((f) => /(^|\/)\.env/.test(f)) || names(path).some((n) => existsSync(join(path, n, ".env"))) ? [".env"] : []), ...(venvsIn(path).length > 0 ? ["Python packages"] : []), ...(existsSync(join(path, "node_modules")) || inner.length > 0 ? ["Node packages"] : []), ...(hasLaunch(path) && existsSync(join(path, ".vscode", "launch.json")) ? ["VS Code launch file"] : [])] };
}

/** Only `.git/config` of each is read. Second working copies (`.git` as a file) are left out: they come and go. */
export async function clonesOf(repo: RepoName, home: string): Promise<string[]> {
  const out: string[] = [];
  const until = Date.now() + LOOK_MS;
  let left = MAX_FOLDERS;
  let row = [home];
  for (let depth = 0; depth <= DEPTH && row.length > 0; depth++) {
    const next: string[] = [];
    for (const at of row) {
      if (left-- <= 0 || Date.now() > until) return out;
      // The app goes on answering meanwhile.
      if (left % 200 === 0) await new Promise((r) => setImmediate(r));
      if (isClone(at, repo)) out.push(at);
      if (depth === DEPTH) continue;
      try {
        for (const e of readdirSync(at, { withFileTypes: true })) if (e.isDirectory() && !e.name.startsWith(".") && !NOT_IN.has(e.name)) next.push(join(at, e.name));
      } catch {
        // not for this app to see
      }
    }
    row = next;
  }
  return out;
}

/** Is `file` the one at `rel` in another clone of the repo in `own`? */
export function isInSameRepo(file: string, rel: string, own: string): boolean {
  if (!file.endsWith(sep + rel)) return false;
  const name = parseRemote(originOf(own) ?? "");
  return name !== null && isClone(file.slice(0, -rel.length - 1), name);
}

function originOf(folder: string): string | undefined {
  try {
    return /\[remote "origin"\][^[]*?\burl\s*=\s*(\S+)/.exec(readFileSync(join(folder, ".git", "config"), "utf8"))?.[1];
  } catch {
    return undefined;
  }
}

function isClone(folder: string, repo: RepoName): boolean {
  const url = originOf(folder);
  const name = url === undefined ? null : parseRemote(url, [repo.host]);
  return name !== null && repoKey(name) === repoKey(repo);
}

const names = (folder: string): string[] => {
  try {
    return readdirSync(folder, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith(".") && e.name !== "node_modules").map((e) => e.name);
  } catch {
    return [];
  }
};
const real = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};
