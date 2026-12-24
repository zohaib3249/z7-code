import { existsSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { OLD_RULES_FOLDER } from "../lib/oldName.ts";
import { AGENT_FILE } from "../skills/agents.ts";
import { namesIn } from "../skills/files.ts";
import { remoteName, tilde } from "../skills/places.ts";
import { SKILL_FILE } from "../skills/skillFiles.ts";

const NAMES = ["team-skills", OLD_RULES_FOLDER];
/** The folder of Z7 Code itself. */
const APP = fileURLToPath(new URL("../../../", import.meta.url));

const isFolder = (path: string) => statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;

/** The team's rules, when nobody said where they are: in or beside this app, in the working folder, or beside a repo in the list. */
export function findRules({ workingFolder, repos, app = APP }: { workingFolder: string | null; repos: readonly string[]; app?: string }): string | null {
  const folders = new Set([app, dirname(join(app, ".")), ...(workingFolder === null ? [] : [workingFolder]), ...repos.map((r) => dirname(r))]);
  for (const path of [...folders].flatMap((f) => NAMES.map((n) => join(f, n)))) {
    try {
      // Someone else's folder with the same name has other things in it.
      if (isFolder(join(path, "global")) && isFolder(join(path, "repos"))) return realpathSync(path);
    } catch {
      // Not allowed to look there.
    }
  }
  return null;
}

/** What a folder holds, looked at before it is taken as the skills repo and shown in Settings after. */
export interface SkillsRepoLook {
  /** With "~" for the user's own folder. */
  path: string;
  name: string;
  there: boolean;
  /** One of the two folders it needs; the other one may be missing. */
  usable: boolean;
  missing: ("global" | "repos")[];
  repos: number;
  /** Repos with a `repo.yml`: only these are in the picture of connections. */
  mapped: number;
  skills: number;
  agents: number;
  rules: number;
}

export function lookAt(path: string): SkillsRepoLook {
  const there = isFolder(path);
  const missing = (["global", "repos"] as const).filter((f) => !isFolder(join(path, f)));
  const repos = namesIn(join(path, "repos"), "folders").map((n) => join(path, "repos", n));
  const count = (folders: readonly string[], file: string) => folders.reduce((sum, f) => sum + namesIn(f, "folders").filter((n) => existsSync(join(f, n, file))).length, 0);
  return {
    path: tilde(path),
    name: remoteName(path) ?? basename(path),
    there,
    usable: there && missing.length < 2,
    missing,
    repos: repos.length,
    mapped: repos.filter((r) => existsSync(join(r, "repo.yml"))).length,
    skills: count([join(path, "global/skills"), join(path, "skills"), ...repos.map((r) => join(r, "skills"))], SKILL_FILE),
    agents: count([join(path, "global/skills/agents"), join(path, "skills/agents"), ...repos.map((r) => join(r, "agents"))], AGENT_FILE),
    rules: namesIn(join(path, "global/rules"), "files").filter((n) => n.endsWith(".md")).length,
  };
}
