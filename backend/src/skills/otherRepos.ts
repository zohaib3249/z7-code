import { existsSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { notHere } from "../../../shared/notHere.ts";
import { GET_REPO_LINE, MAP_TEXT } from "../rules/mapTool.ts";
import type { Neighbour } from "../rules/repoMap.ts";
import type { Rules } from "../rules/rules.ts";
import type { Agents } from "./agents.ts";
import { once } from "../lib/once.ts";
import { realPath } from "../lib/realPath.ts";
import { isFolder, namesIn } from "./files.ts";
import { remotesOf } from "./places.ts";
import { SKILL_FILE, type SkillFiles } from "./skillFiles.ts";
import type { AgentSnapshot, HelperSnapshot } from "./types.ts";

export interface OtherReposDeps {
  agents: Agents;
  rules: Rules;
  skillFiles: SkillFiles;
  /** Folders of all repos in the list. */
  roots: () => string[];
  workingFolder: () => string | null;
  /** The skills repo: the others often lie beside it. */
  teamRepo: () => string | null;
  /** "Owner/name" as the team wrote it down. */
  githubOf: (repo: string) => string | null;
}

/** A folder with a repo in it that is not in the list. */
export interface Checkout {
  path: string;
  /** "owner/name" in small letters. */
  repos: string[];
}

/**
 * The agents of the repos this one is connected to, so that the main agent can ask the one who knows. Each goes by its
 * repo's rules and pages, not by those of the chat's repo, and only looks: a change there needs a chat in that repo.
 */
export class OtherRepos {
  private readonly deps: OtherReposDeps;

  constructor(deps: OtherReposDeps) {
    this.deps = deps;
  }

  helpers(neighbours: readonly Neighbour[]): HelperSnapshot[] {
    return neighbours.flatMap(({ name: repo }) => {
      try {
        return this.of(repo);
      } catch (err) {
        console.error(`the agents of ${repo} can't be used`, err);
        return [];
      }
    });
  }

  private of(repo: string): HelperSnapshot[] {
    const { agents, rules, skillFiles } = this.deps;
    // The rules repo knows it by name; it does not have to be on this computer.
    const id = notHere({ host: "github.com", owner: "team", name: repo });
    const own = agents.list(id).agents.filter((a) => a.used && a.place === "teamRepo");
    const code = this.folderOf(repo);
    const told = rules.forAgents(id);
    const skills = skillFiles.used(id).filter((s) => s.place === "teamRepo" || s.listed === true);
    const where = code === null ? `Its code was not on this computer when this chat began. You are told its folder when you start, or why it isn't there; then work from its pages, and say what you could not check in the code.` : `Its code is in ${code}. Only read there. If it has a CLAUDE.md, .code/ or .claude/rules/ in its main folder, read that first: it wins over the rules for every repo.`;
    const text = [
      `You work for the repo ${repo}, not for the repo this chat is in. A CLAUDE.md, git status or skill that Claude Code shows you is of the chat's repo and does not count for you. ${where}`,
      told.text,
      `# How the repos hang together\n${MAP_TEXT}\n${GET_REPO_LINE}`,
      skills.length === 0 ? "" : `Skills for ${repo}. Open the file before you do such a step, and follow it:\n${skills.map((s) => `- ${s.name}: ${s.description} (${join(s.folder, SKILL_FILE)})`).join("\n")}`,
    ].filter(Boolean).join("\n\n");
    // One that has no agent of its own still gets somebody who goes by its pages and looks in its code.
    const all = own.length === 0 ? [GUIDE] : own.map((row) => agents.get(id, row));
    return all.map((a) => {
      return { ...a, name: helperName(repo, a.name), title: `${a.title}, ${repo}`, uses: a.uses.filter((u) => u !== "change"), helpers: [], skills: [], of: { repo, text, folders: [...told.readFolders, ...(code === null ? [] : [code])], ...(code === null ? {} : { root: code }) } };
    });
  }

  /** Where it is on this computer: in the list, or beside the repos that are. By what git says it is, not by the folder's name. */
  folderOf(repo: string): string | null {
    const github = this.deps.githubOf(repo)?.toLowerCase() ?? null;
    const name = repo.toLowerCase();
    const is = (repos: Iterable<string>) => [...repos].some((r) => (github === null ? r.endsWith(`/${name}`) : r === github));
    const listed = this.listed().find((c) => is(c.repos));
    if (listed !== undefined) return listed.path;
    const beside = this.beside().filter((c) => is(c.repos));
    return (beside.find((c) => basename(c.path).toLowerCase() === name) ?? beside[0])?.path ?? null;
  }

  /** Those of the list that are there. */
  private listed(): Checkout[] {
    return once("listed", () => this.deps.roots().flatMap((path) => (isFolder(path) ? [{ path, repos: [...remotesOf(path).values()] }] : [])));
  }

  /** Repos that lie beside those in the list, beside the skills repo and in the working folder. The real ones before worktrees. */
  beside(): Checkout[] {
    return once("beside", () => this.lookBeside());
  }
  private lookBeside(): Checkout[] {
    const roots = this.deps.roots();
    const [work, team] = [this.deps.workingFolder(), this.deps.teamRepo()];
    const parents = [...roots.map((r) => dirname(r)), ...(work === null ? [] : [work]), ...(team === null ? [] : [dirname(team), dirname(realPath(team))])];
    const listed = new Set(roots);
    const found = [...new Set(parents)].flatMap((p) => namesIn(p, "folders").map((n) => join(p, n))).filter((path) => !listed.has(path) && existsSync(join(path, ".git")));
    const worktree = (path: string) => Number(statSync(join(path, ".git"), { throwIfNoEntry: false })?.isFile() ?? false);
    return [...new Set(found)].sort((a, b) => worktree(a) - worktree(b)).flatMap((path) => {
      const repos = [...new Set(remotesOf(path).values())];
      return repos.length === 0 ? [] : [{ path, repos }];
    });
  }
}

const GUIDE: AgentSnapshot = {
  name: "guide",
  title: "Guide",
  description: "Looks in this repo: how it uses what it shares with others, and what a change would break here.",
  instructions: "You know this repo and answer what is asked about it. Start from its pages, then check in the code. Say in which file and line it is, and what you could not check.",
  uses: ["read", "commands"],
  helpers: [],
  model: null,
  context: [],
  never: [],
  ask: [],
  skills: [],
  stopForOk: null,
  folder: "",
};

/** `why-post-missing` of demo-twitter: two repos may have an agent of the same name. */
export const helperName = (repo: string, agent: string) => `${repo.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${agent}`;
