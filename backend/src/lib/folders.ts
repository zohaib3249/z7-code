import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, win32 } from "node:path";
import type { ChatStore } from "../chats/store.ts";
import type { FolderList, Project } from "../chats/types.ts";
import { AppError } from "./errors.ts";

/** A clone has a `.git` folder; a second working copy has a `.git` file. */
export const isRepo = (path: string) => existsSync(join(path, ".git"));

/** How a whole path begins on this computer, for what the user reads. */
export const pathStart = (platform: NodeJS.Platform = process.platform): string => (platform === "win32" ? 'starting with a drive like "C:\\" or with "~"' : 'starting with "/" or "~"');
/** A path from the top of the disk, or from the home folder ("~"). On Windows with a drive or a "\\server" too. */
export const isWholePath = (text: string, platform: NodeJS.Platform = process.platform): boolean => /^~(?=[\\/]|$)/.test(text) || (platform === "win32" ? win32.isAbsolute(text) : text.startsWith("/"));
/** "~" made the home folder. */
export const withHome = (text: string): string => text.replace(/^~(?=[\\/]|$)/, homedir());

export function openFolder(given: string): string {
  const path = withHome(given.trim());
  if (!isAbsolute(path)) throw new AppError("bad_request", `Write the full path of the folder, ${pathStart()}.`);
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
    throw new AppError("bad_request", process.platform === "darwin" ? `${path} can't be opened. Allow your terminal to read it in System Settings, or pick another folder.` : `${path} can't be opened: your user may not read it. Pick another folder.`);
  }
  const folders = entries
    .filter((e) => !e.name.startsWith(".") && (e.isDirectory() || (e.isSymbolicLink() && statSync(join(path, e.name), { throwIfNoEntry: false })?.isDirectory())))
    .map((e) => ({ name: e.name, path: join(path, e.name), isRepo: isRepo(join(path, e.name)) }))
    .sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base", numeric: true }));
  return { path, parent: dirname(path) === path ? null : dirname(path), isRepo: isRepo(path), folders };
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
