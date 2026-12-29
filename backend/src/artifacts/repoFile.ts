import { AppError } from "../lib/errors.ts";
import type { ChatFiles } from "../workspace/files.ts";
import { partsOf, readStart } from "../workspace/files.ts";
import { isSecretPath } from "../tools/guards.ts";
import { OwnToolError } from "../tools/ownServer.ts";

const MAX = 5 * 1024 * 1024;

/** A file of the chat's folder for an artifact. The app reads it, not Claude's own tools, so the same limits are here again. */
export function repoFile(files: Pick<ChatFiles, "folderOf" | "locate">, threadId: string, given: string): Buffer {
  const root = files.folderOf(threadId);
  const path = given.startsWith(`${root}/`) ? given.slice(root.length + 1) : given.replace(/^\.\//, "");
  partsOf(path);
  const at = files.locate(root, path);
  if (at === null) throw new OwnToolError(`${given} is not in this chat's folder.`);
  if (at === "outside" || isSecretPath(path) || isSecretPath(at.real)) throw new OwnToolError(`${given} can't be used: only files of this repo, and none with passwords or keys.`);
  if (!at.stat.isFile()) throw new OwnToolError(`${given} is no file.`);
  if (at.stat.size > MAX) throw new OwnToolError(`${given} is too big: 5 MB is the most for one file.`);
  return readStart(at.real, MAX)!;
}

/** The same in any folder a chat works in, for the page's methods. The first is its own. */
export function fileOfChat(files: Pick<ChatFiles, "folderOf" | "locate">, chats: readonly string[], given: string): Buffer {
  let first: unknown = null;
  for (const id of chats) {
    try {
      return repoFile(files, id, given);
    } catch (err) {
      first ??= err;
    }
  }
  throw first instanceof OwnToolError ? new AppError("bad_request", first.message) : first;
}
