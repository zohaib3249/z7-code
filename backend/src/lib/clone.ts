import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { realPath } from "./realPath.ts";

export interface CloneAt {
  /** The folder with the files: the clone itself, or one of its worktrees. */
  top: string;
  /** The clone's own folder. */
  main: string;
  /** Where git keeps its data: the same for a clone and all its worktrees. */
  data: string;
}

const read = (path: string) => {
  try {
    return readFileSync(path, "utf8").trim();
  } catch {
    return null;
  }
};

/** The clone a folder lies in, by looking only, so it is quick for hundreds. For one that is gone: what is left around it. */
export function cloneAt(folder: string): CloneAt | null {
  const from = realPath(folder);
  for (let at = from; ; at = dirname(at)) {
    // Some keep the settings of their whole computer in git. That makes nothing else in there a part of it.
    const own = at === from || at !== realPath(homedir()) ? dataOf(at) : null;
    if (own !== null) return { top: at, main: basename(own) === ".git" ? dirname(own) : at, data: own };
    if (dirname(at) === at) return null;
  }
}

function dataOf(top: string): string | null {
  const path = join(top, ".git");
  const kind = statSync(path, { throwIfNoEntry: false });
  if (!kind) return null;
  if (kind.isDirectory()) return existsSync(join(path, "HEAD")) ? realPath(path) : null;
  const to = /^gitdir: (.+)$/m.exec(read(path) ?? "")?.[1];
  if (to === undefined) return null;
  const own = resolve(top, to);
  const shared = read(join(own, "commondir"));
  return realPath(shared === null ? own : resolve(own, shared));
}

/** The folders of the worktrees a clone knows, also of those that were deleted. */
export function worktreesOf(data: string): string[] {
  try {
    return readdirSync(join(data, "worktrees")).flatMap((name) => {
      const file = read(join(data, "worktrees", name, "gitdir"));
      return file === null ? [] : [dirname(resolve(data, "worktrees", name, file))];
    });
  } catch {
    return []; // it has none
  }
}
