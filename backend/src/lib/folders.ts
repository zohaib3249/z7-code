import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { ChatStore } from "../chats/store.ts";
import type { FolderList, Project } from "../chats/types.ts";
import { AppError } from "./errors.ts";

/** A clone has a `.git` folder; a second working copy has a `.git` file. */
export const isRepo = (path: string) => existsSync(join(path, ".git"));

export function openFolder(given: string): string {
  const path = given.trim().replace(/^~(?=\/|$)/, homedir());
  if (!isAbsolute(path)) throw new AppError("bad_request", 'Write the full path of the folder, starting with "/" or "~".');
  let real: string;
  try {
    real = realpathSync(resolve(path));
  } catch {
    throw new AppError("not_found", `There is no folder at ${path}. Check the path and try again.`);
  }
  if (!statSync(real).isDirectory()) throw new AppError("bad_request", `${path} is a file. Pick the folder it is in.`);
  return real;
}

/** One level of folders for the picker. Starts in the home folder. */
export function listFolders(given: string | null): FolderList {
  const path = openFolder(given || homedir());
  let entries;
  try {
    entries = readdirSync(path, { withFileTypes: true });
  } catch {
    throw new AppError("bad_request", `${path} can't be opened. Allow your terminal to read it in System Settings, or pick another folder.`);
  }
  const folders = entries
    .filter((e) => !e.name.startsWith(".") && (e.isDirectory() || (e.isSymbolicLink() && statSync(join(path, e.name), { throwIfNoEntry: false })?.isDirectory())))
    .map((e) => ({ name: e.name, path: join(path, e.name), isRepo: isRepo(join(path, e.name)) }))
    .sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base", numeric: true }));
  return { path, parent: path === "/" ? null : dirname(path), isRepo: isRepo(path), folders };
}

export function openRepo(given: string): { path: string; name: string } {
  const path = openFolder(given);
  if (!isRepo(path)) throw new AppError("bad_request", `${path} is not a git repo. Pick the main folder of a repo you have cloned.`);
  return { path, name: basename(path) };
}

/** A folder that is there and has no git of its own: chats work right in it. */
export const isPlainFolder = (path: string): boolean => !isRepo(path) && (statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false);

/** "Open a folder": in the list from now on, or it was there already. It needs no git. */
export function openProject(store: ChatStore, given: string): Project {
  const path = openFolder(given);
  if (path === "/" || path === realpathSync(homedir())) throw new AppError("bad_request", "This folder holds everything you have. Pick a folder inside it, so agents only see what the work is about.");
  const name = basename(path);
  return store.listProjects().find((p) => p.rootPath === path) ?? store.reviveProject(path) ?? store.createProject({ title: name, rootPath: path });
}
