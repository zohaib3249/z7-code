import { chmodSync, constants, copyFileSync, existsSync, lstatSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import type { Closes } from "../guardrails/rules.ts";
import { git } from "../git/git.ts";
import { isLocked } from "../lib/lock.ts";
import { realPath } from "../lib/realPath.ts";

// Settings of this computer that git leaves out, like `.env`. A copy of a repo works with those of the user's own folder:
// each is a link to the user's, so there is one of it and a change counts everywhere. Agents can't write through it
// (`settingsClosed`). Without the lock they would, so there it is a copy of the file.
// Nothing here ever reads, logs or shows what is in them.

/** A file as it was brought: its size and time. */
export type Brought = Record<string, { size: number; time: number }>;

/** `.env`, `.env.local` and the like that git leaves out. Only their names are ever shown. */
export async function settingFiles(root: string): Promise<string[]> {
  const r = await git(root, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory", "--", ":(glob)**/.env*", ":(glob)**/*.local.json", ":(glob)**/local_settings.py"], { maxBytes: 8 * 1024 * 1024 });
  // What Claude Code may do is not for a copy to take over.
  return r.stdout.split("\0").filter((p) => p !== "" && !p.endsWith("/") && !/(^|\/)(node_modules|\.claude)\//.test(p) && p.split("/").length <= 4).slice(0, 20);
}

/** What an agent in a copy may not change: these files in the user's own folder. By their names, so it is quick. */
export function settingsClosed(from: string): Closes[] {
  const out: Closes[] = [];
  const look = (at: string, depth: number) => {
    let entries;
    try {
      entries = readdirSync(at, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (depth < 4 && !e.name.startsWith(".") && !/^(node_modules|venv|dist|build)$/.test(e.name)) look(join(at, e.name), depth + 1);
      } else if (/^\.env|\.local\.json$|^local_settings\.py$/.test(e.name)) out.push({ how: "change", path: realPath(join(at, e.name)) });
    }
  };
  look(from, 1);
  return out;
}

/**
 * Brings those of `from` that are missing in `to`, and puts them in place of what was brought before and never touched.
 * `anyway` = `to` is no repo, so nothing in it can be committed. `half` = a place beside it for a file that is not whole yet.
 */
export async function bringSettings(from: string, to: string, before: Brought, half: string, anyway = false, /** The user's folder, when `from` is a copy with links to it. */ own: string | null = null, /** Folders that go before `from`: what they have is not taken from here. */ first: readonly string[] = []): Promise<Brought> {
  const now: Brought = { ...before };
  const [source, target] = [realPath(from), realPath(to)];
  const linked = isLocked() && !anyway;
  for (const path of await settingFiles(from)) {
    try {
      if (first.some((f) => existsSync(join(f, path)))) continue;
      const [a, b] = [join(from, path), join(to, path)];
      // A link that leads out of the repo, on either side.
      if (!(realpathSync(a).startsWith(source + sep) || (own !== null && realpathSync(a) === join(realPath(own), path))) || !existsSync(dirname(b)) || realPath(dirname(b)) !== dirname(join(target, path))) continue;
      const theirs = markOf(a);
      if (theirs === null) continue;
      if (lstatSync(b, { throwIfNoEntry: false })) {
        // A link is ours already, or somebody put it there.
        if (lstatSync(b).isSymbolicLink()) continue;
        const mine = markOf(b);
        if (isMark(mine, theirs)) now[path] = theirs;
        if ((isMark(mine, theirs) && !linked) || !(isMark(mine, before[path]) || isMark(mine, theirs))) continue;
      }
      // Not on this branch: it would be committed.
      if (!anyway && (await git(to, ["check-ignore", "-q", "--", path])).code !== 0) continue;
      if (linked) {
        try {
          symlinkSync(join(source, path), half);
          renameSync(half, b);
          now[path] = theirs;
        } finally {
          rmSync(half, { force: true });
        }
        continue;
      }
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
  if (lstatSync(join(copy, path), { throwIfNoEntry: false })?.isSymbolicLink() && readlinkSync(join(copy, path)) === join(realPath(own), path)) return true;
  const [mine, theirs] = [markOf(join(copy, path)), markOf(join(own, path))];
  return theirs !== null && (isMark(mine, theirs) || isMark(mine, brought[path]));
}

function markOf(path: string): Brought[string] | null {
  const s = statSync(path, { throwIfNoEntry: false });
  return s?.isFile() ? { size: s.size, time: s.mtimeMs } : null;
}
const isMark = (a: Brought[string] | null, b: Brought[string] | null | undefined): boolean => !!a && !!b && a.size === b.size && Math.abs(a.time - b.time) < 2;
