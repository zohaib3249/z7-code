import { mkdtemp, rm } from "node:fs/promises";
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { RepoName } from "../../../shared/work.ts";
import { type GitAccess, gitProblem } from "../git/access.ts";
import { git } from "../git/git.ts";
import type { Pulls } from "../github/pulls.ts";
import type { PullRef } from "../github/pullTypes.ts";
import type { ExecResult } from "../lib/exec.ts";
import { AppError } from "../lib/errors.ts";
import { pathInside, writeText } from "../skills/files.ts";
import type { Places } from "../skills/places.ts";

/** What the rule pages need of GitHub. */
export interface OnGitHub {
  pulls: Pulls;
  access: Pick<GitAccess, "run" | "accountsFor">;
  /** Which repo on GitHub a folder is; null = none. */
  nameAt(folder: string): Promise<RepoName | null>;
}

export interface RulesChange {
  commandId: string;
  /** The same every time this change is sent, so it is never sent twice. */
  branch: string;
  title: string;
  text: string;
  /** Changes the files below `folder`, a fresh copy of the main branch. Gives back what it changed. */
  write(folder: string): string[];
}

const COPIES = "rules-copies";

/**
 * Changes the team's rules repo without touching the user's folder of it: in a fresh copy, on a branch, as a pull
 * request.
 */
export class RulesCopy {
  private readonly deps: { places: Places; dataDir: string; github: () => OnGitHub };

  constructor(deps: RulesCopy["deps"]) {
    this.deps = deps;
  }

  /** What a stop in the middle left behind. */
  sweep(): void {
    rmSync(join(this.deps.dataDir, COPIES), { recursive: true, force: true });
  }

  /** The rules repo on GitHub. Throws when there is none. */
  async repo(): Promise<{ root: string; name: RepoName }> {
    const root = this.deps.places.all(null).find((p) => p.place === "team")?.root;
    if (root === undefined) throw new AppError("conflict", this.deps.places.teamMissing() ?? "No skills repo is set. Pick one in Settings.");
    const name = await this.deps.github().nameAt(root);
    if (!name) throw new AppError("conflict", "The skills repo is not on GitHub, so there is nowhere to open a pull request.");
    return { root, name };
  }

  /** `look` sees the newest files of the main branch and is thrown away after. */
  async read<T>(look: (folder: string) => T | Promise<T>, signal?: AbortSignal): Promise<T> {
    const { name } = await this.repo();
    return this.fresh(name, (folder) => look(folder), signal);
  }

  async send({ commandId, branch, title, text, write }: RulesChange): Promise<PullRef & { url: string }> {
    const { root, name } = await this.repo();
    const { access, pulls } = this.deps.github();
    return this.fresh(name, async (folder, account) => {
      const base = (await must(git(folder, ["symbolic-ref", "--short", "HEAD"]))).stdout.trim();
      if (branch === base) throw new AppError("internal", "The change needs a branch of its own.");
      const there = await must(access.run(folder, name, (url) => ["ls-remote", "--heads", url, `refs/heads/${branch}`], { timeoutMs: 60_000 }).then((r) => r.result));
      // Already sent, but the pull request didn't come back: only that part is done again.
      if (there.stdout.trim() === "") {
        const paths = write(folder);
        await must(git(folder, ["add", "-A", "--", ...paths.map((p) => `:(top,literal)${p}`)]));
        if ((await git(folder, ["diff", "--cached", "--quiet"])).code === 0) throw new AppError("conflict", "The skills repo has this already, so there is nothing to send.");
        const own = async (key: string) => (await git(root, ["config", "--get", key])).stdout.trim();
        const who = account ?? "z7-code";
        const [user, email] = [(await own("user.name")) || who, (await own("user.email")) || `${who}@users.noreply.github.com`];
        await must(git(folder, ["-c", `user.name=${user}`, "-c", `user.email=${email}`, "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", "commit", "-q", "-m", title]));
        await must(access.run(folder, name, (url) => ["-c", "core.hooksPath=/dev/null", "push", "--porcelain", "--no-follow-tags", "--end-of-options", url, `HEAD:refs/heads/${branch}`], { timeoutMs: 120_000 }).then((r) => r.result));
      }
      const { number } = await pulls.create(name, { branch, base, title, text, draft: false }, commandId);
      return { ...name, number, url: `https://${name.host}/${name.owner}/${name.name}/pull/${number}` };
    });
  }

  private async fresh<T>(name: RepoName, work: (folder: string, account: string | null) => T | Promise<T>, signal?: AbortSignal): Promise<T> {
    const home = join(this.deps.dataDir, COPIES);
    mkdirSync(home, { recursive: true });
    const folder = await mkdtemp(join(home, "copy-"));
    try {
      const { result, account } = await this.deps.github().access.run(home, name, (url) => ["clone", "-q", "--depth", "1", "--no-tags", "-c", "core.hooksPath=/dev/null", "--", url, folder], { timeoutMs: 180_000, ...(signal ? { signal } : {}) });
      await must(Promise.resolve(result));
      if (readdirSync(folder).length <= 1) throw new AppError("conflict", "The skills repo on GitHub is empty.");
      return await work(folder, account);
    } finally {
      await rm(folder, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}

/** A file below the copy; links that lead out are refused. */
export const writeIn = (folder: string, path: string, text: string): void => writeText(pathInside(folder, path.split("/")), text);

async function must(work: Promise<ExecResult>): Promise<ExecResult> {
  const r = await work;
  if (r.code === 0) return r;
  console.error(`git did not do it (exit ${r.code}): ${r.stderr.slice(0, 500)}`);
  switch (gitProblem(r)) {
    case "network":
      throw new AppError("busy", "GitHub can't be reached. Check the internet connection, then try again.");
    case "denied":
      throw new AppError("conflict", "None of your GitHub accounts may write to the skills repo. Ask its owner for access.");
    case "space":
      throw new AppError("internal", "There is no room left on this computer. Free some space, then try again.");
    default:
      throw new AppError("internal", "Git could not prepare the change of the skills repo. Try again.");
  }
}
