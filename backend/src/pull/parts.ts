import type { RepoName } from "../../../shared/work.ts";
import { type Patch, patchesOf } from "../automations/asks.ts";
import { type GitAccess, gitProblem } from "../git/access.ts";
import { git } from "../git/git.ts";
import { AppError } from "../lib/errors.ts";
import type { PartChanges } from "./types.ts";

const KEPT = 12;
/** The names git writes must not depend on the settings of the user or the repo; nothing of the repo is started. */
const DIFF = ["--no-ext-diff", "--no-textconv", "--no-color", "--src-prefix=a/", "--dst-prefix=b/", "-M", "-p"];
const MAX_BYTES = 64 * 1024 * 1024;

export const looksLikeSha = (v: string): boolean => /^[0-9a-f]{40,64}$/.test(v);

interface Place {
  path: string;
  repo: RepoName;
  main: string;
}
export interface PartPatches {
  patches: Patch[];
  brought: PartChanges["brought"];
}

/** What commits and states of a branch change, read by git. What is not on this computer is fetched; no branch of the user moves. */
export class Parts {
  private readonly access: Pick<GitAccess, "run" | "asAccount">;
  private readonly known = new Map<string, Promise<PartPatches>>();

  constructor(access: Pick<GitAccess, "run" | "asAccount">) {
    this.access = access;
  }

  /** Of a merge: what it brought in, seen from the branch. */
  commit(at: Place, sha: string): Promise<PartPatches> {
    return this.keep(`${at.path} ${sha}`, async () => {
      await this.bring(at, [sha]);
      return { patches: await this.read(at, ["diff-tree", "--root", "--no-commit-id", "-r", "--diff-merges=first-parent", ...DIFF, "--end-of-options", sha]), brought: null };
    });
  }

  between(at: Place, from: string, to: string): Promise<Patch[]> {
    return this.read(at, ["diff", ...DIFF, "--end-of-options", from, to]);
  }

  /**
   * From one state to the next, only what the author did: when the other branch came in meanwhile, its changes are taken
   * out by putting the old state on top of it first. `from` null = everything up to `to`. `base` = the newest commit of the
   * other branch, `start` = the commit before the first one.
   */
  revision(at: Place, { from, to, base, start }: { from: string | null; to: string; base: string; start: string | null }): Promise<PartPatches> {
    return this.keep(`${at.path} ${from} ${to} ${base}`, async () => {
      await this.bring(at, [to, ...(from ? [from] : [])]);
      // Without it a plain comparison is still right most of the time.
      const has = await this.bring(at, [base]).then(() => true, () => false);
      const meet = async (state: string) => {
        const found = has ? (await git(at.path, ["merge-base", base, state])).stdout.trim() : "";
        // It is merged: all of it is in the other branch.
        return found === "" || found === state ? null : found;
      };
      const now = await meet(to);
      if (from === null) {
        const began = now ?? start;
        if (began === null) throw new AppError("conflict", "It can't be told any more where this branch began. Look at its commits one by one.");
        await this.bring(at, [began]);
        return { patches: await this.between(at, began, to), brought: null };
      }
      const before = await meet(from);
      if (before === null || now === null || before === now) return { patches: await this.between(at, from, to), brought: null };
      const moved = await git(at.path, ["merge-tree", "--write-tree", "--no-messages", `--merge-base=${before}`, now, from], { timeoutMs: 60_000 });
      const tree = moved.stdout.trim().split("\n")[0]!;
      if (moved.code === 0 && looksLikeSha(tree)) return { patches: await this.between(at, tree, to), brought: { base: at.main, rough: false } };
      // Both changed the same lines: then only the files the author touched are compared.
      const own = new Set([...(await this.between(at, before, from)), ...(await this.between(at, now, to))].map((p) => p.path));
      return { patches: (await this.between(at, from, to)).filter((p) => own.has(p.path)), brought: { base: at.main, rough: true } };
    });
  }

  /** A file as it is at a commit that is on this computer. */
  async text({ path, repo }: Place, sha: string, file: string): Promise<string> {
    if (!looksLikeSha(sha)) throw new AppError("bad_request", "This commit is not there. Reload the page.");
    const args = ["cat-file", "blob", `${sha}:${file}`];
    let r = await git(path, args, { maxBytes: MAX_BYTES });
    if (r.code !== 0 && !r.timedOut) r = await this.access.asAccount(path, repo, args, { maxBytes: MAX_BYTES });
    if (r.code !== 0) throw new AppError("conflict", "The whole file could not be read. Reload the page, then try again.");
    return r.stdout;
  }

  private async read({ path, repo }: Place, args: string[]): Promise<Patch[]> {
    const options = { timeoutMs: 120_000, maxBytes: MAX_BYTES };
    let r = await git(path, args, options);
    // A clone without all of its files gets the missing ones now.
    if (r.code !== 0 && !r.timedOut) r = await this.access.asAccount(path, repo, args, options);
    if (r.code !== 0) throw new AppError("conflict", "These changes are too long to show here, or git could not read them. Look at them on GitHub.");
    return patchesOf(r.stdout);
  }

  /** Makes sure these commits are on this computer. */
  private async bring({ path, repo }: Place, shas: readonly string[]): Promise<void> {
    for (const sha of new Set(shas)) {
      if (!looksLikeSha(sha)) throw new AppError("bad_request", "This commit is not there. Reload the page.");
      if ((await git(path, ["cat-file", "-e", `${sha}^{commit}`])).code === 0) continue;
      const { result } = await this.access.run(path, repo, (url) => ["fetch", "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head", "--quiet", "--end-of-options", url, sha], { timeoutMs: 120_000 });
      if (result.code === 0) continue;
      if (/not our ref|unadvertised object|couldn't find remote ref|no such remote ref/i.test(result.stderr)) throw new AppError("not_found", "GitHub no longer has this state of the branch. Its commits were replaced, and old ones are cleaned up after a while, so what changed here can't be shown any more.");
      const kind = gitProblem(result);
      if (kind === "denied") throw new AppError("conflict", "None of your accounts can read this repo on GitHub. Sign in with the account that has access.");
      if (kind === "space") throw new AppError("conflict", "There is no room left on this computer. Free some space, then try again.");
      throw new AppError("internal", "GitHub can't be reached right now. Check your internet and try again.");
    }
  }

  private keep(key: string, read: () => Promise<PartPatches>): Promise<PartPatches> {
    const known = this.known.get(key);
    if (known) return known;
    const work = read();
    this.known.set(key, work);
    work.catch(() => this.known.get(key) === work && this.known.delete(key));
    if (this.known.size > KEPT) this.known.delete(this.known.keys().next().value!);
    return work;
  }
}
