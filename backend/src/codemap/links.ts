import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { CodeLinkChoice, CodeMapPlace } from "../../../shared/codemap.ts";
import { WITHOUT_REPO } from "../../../shared/withoutRepo.ts";
import type { ChatStore } from "../chats/store.ts";
import type { CodeLink } from "../settings/types.ts";
import type { MapPlace } from "./tool.ts";

// Pages in one repo and the APIs they ask for in another one, or in another worktree: which folders belong together. Those a chat
// works in at once do so by themselves; others are connected by the user, once for the repo.

/** The folder with git that a path is in. */
export function topOf(path: string): string | null {
  for (let at = path; ; at = dirname(at)) {
    if (existsSync(join(at, ".git"))) return at;
    if (dirname(at) === at) return null;
  }
}

/** Of a worktree: the folder of its repo. */
export function repoRoot(folder: string): string {
  const at = join(folder, ".git");
  try {
    if (!statSync(at).isFile()) return folder;
    const git = /^gitdir:\s*(.+)$/m.exec(readFileSync(at, "utf8"))?.[1];
    const root = git && /^(.*)[\\/]\.git[\\/]worktrees[\\/][^\\/]+$/.exec(resolve(folder, git.trim()))?.[1];
    return root || folder;
  } catch {
    return folder;
  }
}

/** The folder this one is connected with. A copy that is gone counts as the repo it was made of. */
export function pickedFor(links: readonly CodeLink[], folder: string): string | null {
  const root = repoRoot(folder);
  for (const { repo, with: other, folder: at } of links) {
    const place = existsSync(at) ? at : other;
    if (repo === root && place !== folder) return place;
    if (other === root && repo !== root) return repo;
  }
  return null;
}

export function linkedPlaces(store: ChatStore, links: readonly CodeLink[], threadId: string, folder: string): MapPlace[] {
  const chat = store.getThread(threadId);
  const projects = store.listProjects().filter((p) => p.id !== WITHOUT_REPO);
  const nameOf = (path: string) => projects.find((p) => p.rootPath === repoRoot(path))?.title ?? path.split(/[\\/]/).at(-1)!;
  const out = new Map<string, MapPlace>();
  const add = (path: string) => path !== folder && existsSync(path) && out.set(path, { title: nameOf(path), folder: path });
  for (const t of [chat, ...store.partsOf(threadId).map((id) => store.getThread(id))]) {
    const project = t && t.projectId !== WITHOUT_REPO ? store.getProject(t.projectId) : null;
    if (project) add(t!.worktreePath ?? project.rootPath);
  }
  const picked = pickedFor(links, folder);
  // Where the chat works on that repo itself counts more than the repo as the user has it.
  if (picked && (repoRoot(picked) !== picked || ![...out.keys()].some((p) => repoRoot(p) === picked))) add(picked);
  return [...out.values()];
}

/** The new list, with this folder connected with `to`, or with nothing. */
export function withLink(links: readonly CodeLink[], folder: string, to: string | null): CodeLink[] {
  const root = repoRoot(folder);
  const rest = links.filter((l) => l.repo !== root && l.with !== root);
  return to === null ? rest : [...rest, { repo: root, with: repoRoot(to), folder: to }];
}

/** All the user can connect: their repos, and the worktrees that are in this list anyway. */
export function linkChoices(store: ChatStore, places: readonly CodeMapPlace[]): CodeLinkChoice[] {
  const out = new Map<string, CodeLinkChoice>(places.map((p) => [p.path, { path: p.path, repo: p.repo, branch: p.branch }]));
  for (const p of store.listProjects()) if (p.id !== WITHOUT_REPO && !out.has(p.rootPath) && existsSync(p.rootPath)) out.set(p.rootPath, { path: p.rootPath, repo: p.title, branch: null });
  return [...out.values()];
}
