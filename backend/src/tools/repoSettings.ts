import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import type { Project, RepoSettingsView } from "../chats/types.ts";

/** Not part of the repo, or not loaded. */
const SKIP = new Set(["settings.local.json", "worktrees", ".DS_Store"]);

/**
 * What a repo tells Claude Code through its `.claude` folder: settings, commands that run by themselves
 * (hooks), skills, agents. These can let Claude act without asking, so the user decides once, and again when
 * a file changes. Null = the repo has none.
 */
export function readRepoSettings(root: string): { files: string[]; hash: string } | null {
  const folder = join(root, ".claude");
  const files = walk(folder).sort();
  if (files.length === 0) return null;
  const hash = createHash("sha256");
  for (const file of files) hash.update(relative(root, file)).update("\0").update(readFileSync(file)).update("\0");
  return { files: files.map((f) => relative(root, f).split(sep).join("/")), hash: hash.digest("hex") };
}

function walk(folder: string): string[] {
  let entries;
  try {
    entries = readdirSync(folder, { withFileTypes: true });
  } catch (err) {
    if (["ENOENT", "ENOTDIR"].includes((err as NodeJS.ErrnoException).code ?? "")) return [];
    throw err;
  }
  return entries.flatMap((e) => {
    if (SKIP.has(e.name)) return [];
    const path = join(folder, e.name);
    // Follows a link to a file; a linked folder counts as its name only.
    if (e.isDirectory()) return walk(path);
    return statSync(path, { throwIfNoEntry: false })?.isFile() ? [path] : [];
  });
}

export function repoSettingsView(project: Project, root: string = project.rootPath): RepoSettingsView {
  const found = readRepoSettings(root);
  if (!found) return { state: "none", files: [], hash: null };
  const state = project.settingsUse === "off" ? "off" : project.settingsUse === "on" && project.settingsHash === found.hash ? "on" : "ask";
  return { state, ...found };
}

/** Until the user says yes, the repo's settings stay out. */
export function mayUseRepoSettings(project: Project, root: string): boolean {
  const { state } = repoSettingsView(project, root);
  return state === "none" || state === "on";
}
