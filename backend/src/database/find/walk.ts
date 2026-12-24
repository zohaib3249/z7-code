import { constants, existsSync, readFileSync, realpathSync } from "node:fs";
import { open, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import { comesBack } from "../../git/inside.ts";

export interface Walked {
  /** The nearest first. `root` = the folder it was found from; `path` = where it really is. */
  files: { root: string; at: string; path: string }[];
  /** There was more than fits, or it took too long. */
  cut: boolean;
  /** Some folders let nobody in. */
  closed: boolean;
}
export interface Bounds {
  depth: number;
  folders: number;
  files: number;
  until: number;
}
/** These may hold settings; other hidden folders belong to programs. */
const HIDDEN = new Set([".devcontainer", ".docker", ".config"]);
const LEFT_OUT = new Set(["site-packages", "Pods", "DerivedData", "Library", "bower_components", "Carthage"]);

export const isIn = (path: string, folder: string) => path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep);
/** The home folder, or one it lies in: too much, and too private, to be looked through. */
export const isTooBig = (path: string) => isIn(realOf(homedir()) ?? homedir(), path);
export function realOf(path: string): string | null {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
}
/** Packages of Python, PHP and Go, in a folder that could also be the user's own. */
const isPackages = (name: string, at: string) => (/env/i.test(name) && existsSync(join(at, "pyvenv.cfg"))) || (name === "vendor" && (existsSync(join(at, "autoload.php")) || existsSync(join(at, "modules.txt"))));
/** Another working copy of a repo: its files are the ones of the first. */
function isCopy(folder: string): boolean {
  const mark = join(folder, ".git");
  try {
    return existsSync(mark) && /^gitdir: .*[\\/]worktrees[\\/]/.test(readFileSync(mark, "utf8").slice(0, 2_000));
  } catch {
    // A folder: the repo itself.
    return false;
  }
}

/** Looks for files by their name. Follows no link to another folder, and a link to a file only when that lies in the same root. */
export async function walk(roots: readonly string[], leaveOut: readonly string[], wants: (name: string) => boolean, bounds: Bounds, signal: AbortSignal): Promise<Walked> {
  const out: Walked = { files: [], cut: false, closed: false };
  const seen = new Set<string>();
  const files = new Set<string>();
  const skipped = leaveOut.map((p) => realOf(p) ?? p);
  for (const given of roots) {
    const root = realOf(given);
    if (root === null || isTooBig(root) || skipped.some((s) => isIn(root, s))) continue;
    // Level by level, so what lies near comes before a limit.
    let level = [root];
    for (let depth = 0; level.length > 0 && depth <= bounds.depth; depth += 1) {
      const next: string[] = [];
      for (const folder of level) {
        if (seen.has(folder)) continue;
        if (signal.aborted) return out;
        if (Date.now() > bounds.until || seen.size >= bounds.folders || out.files.length >= bounds.files) return { ...out, cut: true };
        seen.add(folder);
        let entries;
        try {
          entries = await readdir(folder, { withFileTypes: true });
        } catch (err) {
          if (["EACCES", "EPERM"].includes((err as NodeJS.ErrnoException).code ?? "")) out.closed = true;
          continue;
        }
        for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
          const at = join(folder, e.name);
          if (e.isDirectory()) {
            if (comesBack(e.name) || LEFT_OUT.has(e.name) || (e.name.startsWith(".") && !HIDDEN.has(e.name)) || skipped.includes(at) || isPackages(e.name, at) || isCopy(at)) continue;
            next.push(at);
          } else if (wants(e.name) && (e.isFile() || e.isSymbolicLink())) {
            const path = e.isFile() ? at : realOf(at);
            if (path === null || !isIn(path, root) || files.has(path)) continue;
            files.add(path);
            out.files.push({ root, at, path });
          }
        }
      }
      if (depth === bounds.depth && next.length > 0) out.cut = true;
      level = next;
    }
  }
  return out;
}

/** The beginning of a file. Null = it is none, or can't be read. Never waits for a pipe that looks like a file. */
export async function readStart(path: string, max: number): Promise<{ data: Buffer; whole: boolean } | null> {
  let file;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    const stat = await file.stat();
    if (!stat.isFile()) return null;
    const data = Buffer.alloc(Math.min(stat.size, max));
    const { bytesRead } = await file.read(data, 0, data.length, 0);
    return { data: data.subarray(0, bytesRead), whole: stat.size <= max };
  } catch {
    return null;
  } finally {
    await file?.close();
  }
}
