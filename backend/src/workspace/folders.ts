import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, sep } from "node:path";
import { WITHOUT_REPO } from "../../../shared/withoutRepo.ts";
import type { ChatFrom } from "../../../shared/work.ts";
import type { ChatStore } from "../chats/store.ts";
import type { Thread } from "../chats/types.ts";
import type { Branches } from "../git/branches.ts";
import { git } from "../git/git.ts";
import { mainBranch } from "../guardrails/guard.ts";
import { AppError } from "../lib/errors.ts";
import { isRepo, isWholePath, openFolder, openProject } from "../lib/folders.ts";
import { KeyedLock } from "../lib/keyedLock.ts";
import { accountsOf } from "../lib/lock.ts";
import { realPath } from "../lib/realPath.ts";
import type { ToolCall } from "../providers/types.ts";
import { GET_REPO } from "../rules/mapTool.ts";
import type { RepoMap } from "../rules/repoMap.ts";
import type { RunManager } from "../runs/RunManager.ts";
import type { SettingsStore } from "../settings/store.ts";
import { USER_SERVER } from "../tools/askUser.ts";
import { isSecretPath } from "../tools/guards.ts";
import { OwnToolError, type OwnTool } from "../tools/ownServer.ts";
import type { Chats } from "./chats.ts";
import type { Elsewhere, Found } from "./elsewhere.ts";

export const ADD_FOLDER = `mcp__${USER_SERVER}__add_folder`;

/** For every agent that may change files. `list` = what is on it besides the chat's own folder. */
export const foldersText = (list: readonly string[]) => (list.length === 0 ? "" : `# Folders of this chat\nBesides your own these are on this chat's list, and you work in them too:\n${list.map((l) => `- ${l}`).join("\n")}`);

const APP = join(import.meta.dirname, "../../..");
const SYSTEM = ["/System", "/Library", "/Applications", "/usr", "/bin", "/sbin", "/opt", "/dev", "/private/etc", "/private/var/db", "/private/var/root"];
const holds = (folder: string, path: string) => path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep);

/** What was asked for, looked up. `path` = a folder that is taken as it is; `known` = it is on the list already. */
interface Wanted {
  lead: Thread;
  known: string | null;
  name: string;
  repo: Found | null;
  branch: string | null;
  path: string | null;
  projectId: string | null;
}

export interface FoldersDeps {
  store: ChatStore;
  chats: Pick<Chats, "connect" | "addPlace" | "folderReady" | "takeOff">;
  elsewhere: Pick<Elsewhere, "find" | "rootsOf">;
  branches: Pick<Branches, "list" | "listAway" | "follow" | "copyAt">;
  settings: Pick<SettingsStore, "get">;
  repoMap: Pick<RepoMap, "of" | "whole">;
  dataDir: string;
  /** What agents are told about a repo before they work there. */
  rulesOf: (projectId: string, folder: string) => string;
  runs: () => Pick<RunManager, "isTaken">;
  /** A folder is new on the list: its code map is made before somebody asks. */
  added?: (folder: string) => void;
}

/** The folders a chat works in, besides its own. Its agents and the user put them on the list; who adds one works there itself. */
export class Folders {
  private readonly deps: FoldersDeps;
  private readonly lock = new KeyedLock();
  constructor(deps: FoldersDeps) {
    this.deps = deps;
  }

  tool(threadId: string): OwnTool {
    return {
      name: "add_folder",
      about: "Puts another repo, another branch or any other folder on this chat's list and gives you its path, so that you work there yourself. A repo gets a folder of its own for the branch, or the one that is there already; the user's own folder is not touched. A repo that is not on this computer is fetched. The user sees every folder of the list in Code, Changes and Pull requests. Twice is fine: you get the same path.",
      always: true,
      takes: { folder: "The name of a repo, or owner/name. Or the full path of a folder on this computer, which is taken as it is, also without git" },
      mayTake: { branch: "Only for a repo by name: a branch that is there, or the name of a new one. Leave it out for a new branch, unless the user named one or it is this same repo. Never the main branch" },
      run: ({ folder, branch }) => this.lock.run(this.deps.store.getThread(threadId)?.partOf ?? threadId, () => this.add(threadId, folder!, branch ?? "")),
    };
  }

  /** The user picked a folder. */
  async take(threadId: string, folder: string): Promise<{ threadId: string }> {
    try {
      const w = this.at(this.lead(threadId), openFolder(folder));
      return { threadId: w.known ?? (await this.put(w)) };
    } catch (err) {
      throw err instanceof OwnToolError ? new AppError("conflict", err.message) : err;
    }
  }

  /**
   * An agent ran `git worktree` itself: what it made goes on the list, so its changes and its pull request are seen, and
   * what it took away goes off. `since` = when the command began; older ones are somebody else's.
   */
  async followWorktrees(threadId: string, since: string): Promise<void> {
    const { store, chats, branches } = this.deps;
    await this.lock.run(store.getThread(threadId)?.partOf ?? threadId, async () => {
      const lead = store.getThread(store.getThread(threadId)?.partOf ?? threadId);
      if (!lead || lead.archivedAt !== null) return;
      for (const id of store.partsOf(lead.id)) {
        const part = store.getThread(id);
        if (part?.workspaceKind === "existing" && part.projectId !== WITHOUT_REPO && store.startedBy(id) === null && part.worktreePath !== null && !existsSync(part.worktreePath)) await chats.takeOff(id);
      }
      const all = [lead, ...store.partsOf(lead.id).flatMap((id) => store.getThread(id) ?? [])];
      const known = new Set(all.flatMap((t) => (t.worktreePath === null ? [] : [realPath(t.worktreePath)])));
      for (const { projectId, worktreePath } of all) {
        if (worktreePath === null || projectId === WITHOUT_REPO || !isRepo(worktreePath)) continue;
        const { stdout } = await git(worktreePath, ["worktree", "list", "--porcelain", "-z"]);
        for (const line of stdout.split("\0").filter((l) => l.startsWith("worktree ")).slice(1)) {
          const path = line.slice("worktree ".length);
          if (known.has(realPath(path)) || !existsSync(path) || branches.copyAt(path) !== null || statSync(path).birthtimeMs < Date.parse(since) - 1000) continue;
          known.add(realPath(path));
          await chats.addPlace(lead, projectId, realPath(path));
          this.deps.added?.(realPath(path));
        }
      }
    });
  }

  /** What the user has to say yes to before a call. Null = nothing, or the tool itself says what is wrong. */
  asksFirst(threadId: string, { tool, input }: Pick<ToolCall, "tool" | "input">): { words: string; reason: string } | null {
    try {
      if (tool === ADD_FOLDER) return this.asks(this.look(threadId, String(input.folder ?? ""), String(input.branch ?? "")));
      return tool === GET_REPO ? this.asksToGet(input) : null;
    } catch (err) {
      if (err instanceof OwnToolError) return null;
      throw err;
    }
  }

  private asks({ lead, known, name, repo, branch, path, projectId }: Wanted): { words: string; reason: string } | null {
    if (known !== null) return null;
    const words = `work in ${path ?? name}${branch === null ? "" : ` on the branch ${branch}`}`;
    const { workingFolder } = this.deps.settings.get();
    if (path !== null && projectId === null && !(workingFolder !== null && holds(realPath(workingFolder), path))) return { words, reason: `This folder is not in your list. Agents of this chat would read and change files right in it, and “Undo” does not cover it.${isRepo(path) ? " It is a repo, so it also comes into your list on the left." : ""}` };
    if (repo?.closed) return { words, reason: `${name} ${repo.closed}. The change can be prepared on this computer, but not sent there or made into a pull request.` };
    // The user wrote it, so they see what goes on. Nobody looks at one that an automation began.
    if ((this.deps.store.startedBy(lead.id) ?? "user") === "user") return null;
    const full = repo?.github && `${repo.github.owner}/${repo.github.name}`.toLowerCase();
    if (branch === null && full && this.deps.repoMap.of(lead.projectId).neighbours.some((n) => n.github?.toLowerCase() === full)) return null;
    return { words, reason: `An agent of this chat would make a change there${path === null ? ", in a folder of its own. Your own folder stays as it is" : ""}. Nothing is sent to GitHub without you.` };
  }

  private asksToGet(input: Record<string, unknown>): { words: string; reason: string } | null {
    const { name, root, github, unlisted, othersFork, closed } = this.deps.elsewhere.find(String(input.repo ?? ""));
    const full = github && `${github.owner}/${github.name}`;
    if (root !== null || full === null || (!unlisted && !othersFork && closed === null) || this.deps.repoMap.whole().repos.some((r) => r.github?.toLowerCase() === full.toLowerCase())) return null;
    const files = typeof input.files === "string" ? input.files.split("\n").map((f) => f.trim()).filter(Boolean) : [];
    if (files.length > 0) return { words: `read a part of ${full} from GitHub`, reason: `${name} is not on this computer. Only these are fetched, for this chat to read: ${files.slice(0, 8).join(", ")}${files.length > 8 ? ` and ${files.length - 8} more` : ""}.` };
    return { words: `get ${full} from GitHub`, reason: `${name} is not on this computer yet. All of it is put into your working folder, and nothing in it is changed.` };
  }

  private lead(threadId: string): Thread {
    const thread = this.deps.store.getThread(threadId);
    if (!thread || thread.archivedAt !== null) throw new OwnToolError("This chat is not there any more, or it is archived.");
    if (thread.partOf !== null) throw new OwnToolError("This is a part of another chat, and has no list of its own. Say in your answer what is needed there.");
    return thread;
  }

  private look(threadId: string, wanted: string, given: string): Wanted {
    const { store, elsewhere } = this.deps;
    const lead = this.lead(threadId);
    if (lead.interactionMode === "plan") throw new OwnToolError("This chat only looks now, so nothing is changed, here or anywhere else. Say in your answer what would have to change there.");
    if (isWholePath(wanted.trim())) {
      try {
        return this.at(lead, openFolder(wanted));
      } catch (err) {
        throw err instanceof AppError ? new OwnToolError(err.message) : err;
      }
    }
    const repo = elsewhere.find(wanted);
    const branch = given.trim() || null;
    const { name, projectId } = repo;
    if (repo.othersFork) throw new OwnToolError(`${name} is a fork of somebody else, so nothing is changed there. Tell the user.`);
    if (repo.root === null && repo.github === null) throw new OwnToolError(`The folder of ${name} is gone, and it is not on GitHub. Tell the user.`);
    if (projectId === lead.projectId && (branch === null || branch === lead.branch)) throw new OwnToolError(`This chat works in ${name} already, in ${lead.worktreePath}. For another branch of it name the \`branch\`.`);
    if (branch !== null && (["main", "master"].includes(branch.toLowerCase()) || (repo.root !== null && mainBranch(repo.root).includes(branch)))) throw new OwnToolError(`Nothing is changed on ${branch} itself. Leave \`branch\` out or name another one: a new branch starts from ${branch}.`);
    const known = store.partsOf(lead.id).findLast((id) => ((t) => t?.projectId === projectId && (branch === null || t.branch === branch))(store.getThread(id))) ?? null;
    return { lead, known, name, repo, branch, path: null, projectId };
  }

  /** A folder of this computer. One of a repo in the list belongs to that repo. */
  private at(lead: Thread, path: string): Wanted {
    const { store, branches, elsewhere, settings, dataDir } = this.deps;
    const known = [lead.id, ...store.partsOf(lead.id)].find((id) => ((f) => f != null && holds(realPath(f), path))(store.getThread(id)?.worktreePath)) ?? null;
    const base = { lead, known, name: basename(path), repo: null, branch: null, path };
    if (known !== null) return { ...base, projectId: null };
    const copy = branches.copyAt(path) ?? branches.copyAt(path.replace(realPath(settings.get().copiesFolder), settings.get().copiesFolder));
    if (copy) return { ...base, name: store.getProject(copy.projectId)?.title ?? base.name, path: null, branch: copy.branch, projectId: copy.projectId };
    const home = realPath(homedir());
    if (holds(path, home) || path.split(sep).length <= 2) throw new OwnToolError("This folder holds everything on this computer. Name a folder inside it.");
    if ([dataDir, accountsOf(dataDir), settings.get().copiesFolder, APP].map(realPath).some((own) => holds(own, path) || holds(path, own))) throw new OwnToolError("This folder belongs to Z7 Code itself, so no chat works in it.");
    if (isSecretPath(path) || SYSTEM.some((s) => holds(s, path)) || (holds(home, path) && /^(\.|Library(\/|$))/.test(path.slice(home.length + 1)))) throw new OwnToolError("This folder can hold keys and settings of this computer, so no chat works in it.");
    // Its main folder, or one the user made beside it for another branch.
    const [own, root = own] = elsewhere.rootsOf(path);
    return { ...base, projectId: own !== undefined && realPath(own) === path ? (store.listProjects().find((p) => p.rootPath === root)?.id ?? null) : null };
  }

  private async put(w: Wanted): Promise<string> {
    const { store, chats, branches } = this.deps;
    const { lead, repo, path } = w;
    if (path !== null) {
      const projectId = w.projectId ?? (isRepo(path) || lead.projectId === WITHOUT_REPO ? openProject(store, path).id : null);
      if (lead.projectId === WITHOUT_REPO) return (await chats.connect(lead.id, projectId!, { here: true })).threadId;
      return chats.addPlace(lead, projectId, path);
    }
    const here = w.projectId !== null && (repo === null || repo.root !== null);
    const to = here ? w.projectId! : repo!.github!;
    const start = async (from: ChatFrom) => (await chats.connect(lead.id, to, from)).threadId;
    const { branch } = w;
    if (branch !== null) {
      const { rows, own } = here ? await branches.list(w.projectId!, branch) : await branches.listAway(repo!.github!, w.projectId, branch);
      return start(repo === null || rows.some((r) => r.name === branch) || own?.branch === branch ? { branch } : { new: branch });
    }
    // The same branch name in both repos shows what belongs together. A branch that is there already is somebody's own work.
    const mine = await branches.follow(lead.id);
    const made = mine === null ? null : await start({ new: mine }).catch((err: unknown) => {
      if (err instanceof AppError && err.code === "conflict") return null;
      throw err;
    });
    return made ?? start({ new: null });
  }

  private async add(threadId: string, folder: string, given: string): Promise<string> {
    const { store, chats, runs, rulesOf } = this.deps;
    const w = this.look(threadId, folder, given);
    let id = w.known;
    try {
      id ??= await this.put(w);
      const path = await chats.folderReady(id);
      if (runs().isTaken(path, threadId)) throw new AppError("busy", "Another chat works in this folder right now. Try again when it is done, or take a new branch.");
      const there = store.getThread(id)!;
      if (isRepo(path)) this.deps.added?.(path);
      const own = there.workspaceKind === "existing";
      const said = [`${w.name} is on the list of this chat${there.branch === null ? "" : `, on the branch ${there.branch}`}. Its folder:\n${path}`, `Work there yourself with full paths.${!isRepo(path) ? " It has no git, so there is nothing to commit." : own ? " It is the user's own folder, and other work of theirs may be in it: make no commit and no branch there unless they ask." : " You are on the branch for this: commit there and make no other one."}${w.repo?.closed ? ` ${w.name} ${w.repo.closed}, so the change stays on this computer: tell the user.` : ""}`];
      const rules = w.known === null && there.projectId !== WITHOUT_REPO ? rulesOf(there.projectId, path) : "";
      return [...said, rules && `For what you change there these rules count, not the ones of this repo:\n\n${rules}`].filter(Boolean).join("\n");
    } catch (err) {
      if (id !== null && w.known === null) await chats.takeOff(id);
      throw err instanceof AppError ? new OwnToolError(`${w.name} could not be added. ${err.message}`) : err;
    }
  }
}
