import { chmodSync, constants, copyFileSync, existsSync, lstatSync, realpathSync, renameSync, rmSync, statSync, utimesSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { git } from "../git/git.ts";
import { realPath } from "../lib/realPath.ts";

// Settings of this computer that git leaves out, like `.env`. A copy of a repo gets those of the user's own folder.
// They are copied by the system: nothing here ever reads, logs or shows what is in them.

/** A file as it was brought: its size and time. */
export type Brought = Record<string, { size: number; time: number }>;

/** `.env`, `.env.local` and the like that git leaves out. Only their names are ever shown. */
export async function settingFiles(root: string): Promise<string[]> {
  const r = await git(root, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory", "--", ":(glob)**/.env*", ":(glob)**/*.local.json", ":(glob)**/local_settings.py"], { maxBytes: 8 * 1024 * 1024 });
  // What Claude Code may do is not for a copy to take over.
  return r.stdout.split("\0").filter((p) => p !== "" && !p.endsWith("/") && !/(^|\/)(node_modules|\.claude)\//.test(p) && p.split("/").length <= 4).slice(0, 20);
}

/**
 * Brings those of `from` that are missing in `to`, and newer ones in place of what was brought before and never touched.
 * `anyway` = `to` is no repo, so nothing in it can be committed. `half` = a place beside it for a file that is not whole yet.
 */
export async function bringSettings(from: string, to: string, before: Brought, half: string, anyway = false): Promise<Brought> {
  const now: Brought = { ...before };
  const [source, target] = [realPath(from), realPath(to)];
  for (const path of await settingFiles(from)) {
    try {
      const [a, b] = [join(from, path), join(to, path)];
      // A link that leads out of the repo, on either side.
      if (!realpathSync(a).startsWith(source + sep) || !existsSync(dirname(b)) || realPath(dirname(b)) !== dirname(join(target, path))) continue;
      const theirs = markOf(a);
      if (theirs === null) continue;
      if (lstatSync(b, { throwIfNoEntry: false })) {
        const mine = lstatSync(b).isFile() ? markOf(b) : null;
        if (isMark(mine, theirs)) now[path] = theirs;
        if (isMark(mine, theirs) || !isMark(mine, before[path])) continue;
      }
      // Not on this branch: it would be committed.
      if (!anyway && (await git(to, ["check-ignore", "-q", "--", path])).code !== 0) continue;
      try {
        copyFileSync(a, half, constants.COPYFILE_EXCL);
        const { mode, atime, mtime } = statSync(a);
        chmodSync(half, mode & 0o777);
        utimesSync(half, atime, mtime);
        const made = markOf(half);
        // In place of a link this puts the file, it does not write through it.
        renameSync(half, b);
        if (made) now[path] = made;
      } finally {
        rmSync(half, { force: true });
      }
    } catch (err) {
      console.error(`a settings file could not be brought to ${to}`, (err as NodeJS.ErrnoException).code);
    }
  }
  return now;
}

/** The user has it too: it is the same file, or it is as it was brought. Nothing is opened to find out. */
export function isTheirs(copy: string, own: string, path: string, brought: Brought): boolean {
  const [mine, theirs] = [markOf(join(copy, path)), markOf(join(own, path))];
  return theirs !== null && (isMark(mine, theirs) || isMark(mine, brought[path]));
}

function markOf(path: string): Brought[string] | null {
  const s = statSync(path, { throwIfNoEntry: false });
  return s?.isFile() ? { size: s.size, time: s.mtimeMs } : null;
}
const isMark = (a: Brought[string] | null, b: Brought[string] | null | undefined): boolean => !!a && !!b && a.size === b.size && Math.abs(a.time - b.time) < 2;
