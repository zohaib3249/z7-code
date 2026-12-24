import { existsSync } from "node:fs";
import type { Thread } from "../chats/types.ts";
import { AppError } from "../lib/errors.ts";
import type { Computer } from "./computer.ts";

/** Commands that put a lot on the disk: installs, clones and new worktrees. */
export const takesRoom = (command: string): boolean =>
  /\b(npm|pnpm|yarn|bun)\s+(-\S+\s+)*(install|i|ci|add)\b|(^|[;&|(]\s*)yarn\s*($|[;&|)])|\b(pip[\d.]*|poetry|pipenv|conda|uv|pdm|brew|gem|bundle|composer)\s+(-\S+\s+|pip\s+)*(install|sync|add)\b|\bgit\s+(-[Cc]\s+\S+\s+|-(?![Cc]\s)\S+\s+)*(clone|worktree\s+add)\b|\bgh\s+repo\s+clone\b|\bdocker\s+(compose\s+)?(pull|build)\b/m.test(command);

/** A chat that would get a copy of its own now. One that has its copy goes on. Throws in words for the user. */
export async function noNewCopy(thread: Pick<Thread, "workspaceKind" | "worktreePath">, computer: Pick<Computer, "noRoom">): Promise<void> {
  if (thread.workspaceKind !== "new" || (thread.worktreePath !== null && existsSync(thread.worktreePath))) return;
  const full = await computer.noRoom("no new copy of the repo is made");
  if (full !== null) throw new AppError("conflict", full);
}
