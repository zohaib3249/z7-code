import { existsSync } from "node:fs";
import type { CodeMapPlace } from "../../../shared/codemap.ts";
import { WITHOUT_REPO } from "../../../shared/withoutRepo.ts";
import type { ChatStore } from "../chats/store.ts";
import { git } from "../git/git.ts";
import { AppError } from "../lib/errors.ts";
import { realPath } from "../lib/realPath.ts";
import type { CodeLink } from "../settings/types.ts";
import { linkedPlaces, pickedFor } from "./links.ts";

/** Which folders the map of a chat can show: where it works, then every other worktree of these repos. */
export async function mapPlaces(store: ChatStore, links: readonly CodeLink[], threadId: string): Promise<CodeMapPlace[]> {
  const chat = store.getThread(threadId);
  if (!chat) throw new AppError("not_found", "This chat is not there any more.");
  const out: CodeMapPlace[] = [];
  const has = (path: string) => out.some((p) => realPath(p.path) === realPath(path));
  const add = (place: CodeMapPlace) => existsSync(place.path) && !has(place.path) && out.push(place);
  const chats = store.listThreads();
  const works = [chat, ...store.partsOf(threadId).flatMap((id) => store.getThread(id) ?? [])].flatMap((t) => {
    const project = t.projectId === WITHOUT_REPO ? null : store.getProject(t.projectId);
    return project ? [{ t, project }] : [];
  });
  const trees = new Map<string, { path: string; branch: string | null }[]>();
  for (const { project } of works) if (!trees.has(project.id)) trees.set(project.id, await worktrees(project.rootPath));
  for (const { t, project } of works) {
    const path = t.worktreePath ?? project.rootPath;
    add({ path, repo: project.title, branch: trees.get(project.id)!.find((w) => realPath(w.path) === realPath(path))?.branch ?? null, here: true, main: path === project.rootPath, chats: [], threadId: t.id, linked: null, together: [] });
  }
  for (const { project } of works) for (const w of trees.get(project.id)!) {
    const main = realPath(w.path) === realPath(project.rootPath);
    add({ path: main ? project.rootPath : w.path, repo: project.title, branch: w.branch, here: false, main, chats: main ? [] : chats.filter((c) => c.worktreePath && realPath(c.worktreePath) === realPath(w.path)).map((c) => c.title).slice(0, 3), threadId: null, linked: null, together: [] });
  }
  return out.map((p) => ({ ...p, linked: pickedFor(links, p.path), together: linkedPlaces(store, links, threadId, p.path).map((l) => l.folder) }));
}

/** The user's own folder is the first. One without git has only that. */
async function worktrees(root: string): Promise<{ path: string; branch: string | null }[]> {
  const r = await git(root, ["worktree", "list", "--porcelain", "-z"]);
  const all = r.stdout.split("\0\0").filter(Boolean).flatMap((block) => {
    const lines = block.split("\0");
    const of = (word: string) => lines.find((l) => l.startsWith(`${word} `))?.slice(word.length + 1);
    const path = of("worktree");
    return path === undefined || lines.includes("bare") ? [] : [{ path, branch: of("branch")?.replace("refs/heads/", "") ?? null }];
  });
  return all.some((w) => realPath(w.path) === realPath(root)) ? all : [{ path: root, branch: null }, ...all];
}
