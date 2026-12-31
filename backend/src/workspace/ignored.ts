import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { git } from "../git/git.ts";

/** So long nothing is told again when only files changed that git leaves out. */
const SELDOM_MS = 60_000;
const MOST_KNOWN = 20_000;

/**
 * A running program writes logs, caches and builds all the time. Git leaves them out, so no change, pull request or file
 * of the project is different for it: the pages are told about those once in a while, about all others at once.
 */
export class SeldomIgnored {
  private readonly tell: (folders: ReadonlySet<string>) => void;
  private readonly seldomMs: number;
  /** By their whole path. */
  private readonly known = new Set<string>();
  private toldAt = 0;
  /** Something in them changed that was not told yet. */
  private waiting = new Set<string>();
  private timer: NodeJS.Timeout | undefined;

  constructor(tell: SeldomIgnored["tell"], seldomMs = SELDOM_MS) {
    this.tell = tell;
    this.seldomMs = seldomMs;
  }

  /** `names` null = the system didn't say which files. */
  async changed(all: ReadonlyMap<string, ReadonlySet<string> | null>): Promise<void> {
    let only = true;
    for (const folder of all.keys()) this.waiting.add(folder);
    for (const [folder, names] of all) only = only && (await this.areIgnored(folder, names).catch(() => false));
    if (!only) return this.now();
    if (this.timer) return;
    const wait = this.toldAt + this.seldomMs - Date.now();
    if (wait <= 0) return this.now();
    this.timer = setTimeout(() => this.now(), wait);
    this.timer.unref();
  }
  stop(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private now(): void {
    this.stop();
    this.toldAt = Date.now();
    const folders = this.waiting;
    this.waiting = new Set();
    this.tell(folders);
  }

  private async areIgnored(folder: string, names: ReadonlySet<string> | null): Promise<boolean> {
    if (names === null) return false;
    if ([...names].some((n) => n.split("/").at(-1) === ".gitignore")) {
      this.known.clear();
      return false;
    }
    const byRepo = new Map<string, string[]>();
    const repos = new Map<string, string>();
    for (const name of names) {
      if (this.known.has(join(folder, name))) continue;
      const repo = repoOf(folder, dirname(name), repos);
      byRepo.set(repo, [...(byRepo.get(repo) ?? []), repo === "" ? name : name.slice(repo.length + 1)]);
    }
    for (const [repo, files] of byRepo) {
      const found = new Set((await git(join(folder, repo), ["check-ignore", "-z", "--stdin"], { input: files.map((f) => `${f}\0`).join("") })).stdout.split("\0"));
      if (this.known.size > MOST_KNOWN) this.known.clear();
      for (const f of files) if (found.has(f)) this.known.add(join(folder, repo, f));
      if (files.some((f) => !found.has(f))) return false;
    }
    return true;
  }
}

/** The innermost repo a folder is in, seen from `root`: git does not look into one from the one around it. */
function repoOf(root: string, dir: string, found: Map<string, string>): string {
  if (dir === "." || dir === "") return "";
  const known = found.get(dir);
  if (known !== undefined) return known;
  const repo = existsSync(join(root, dir, ".git")) ? dir : repoOf(root, dirname(dir), found);
  found.set(dir, repo);
  return repo;
}
