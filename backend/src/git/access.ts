import type { RepoName } from "../../../shared/work.ts";
import type { GitHub } from "../github/github.ts";
import type { ExecOptions, ExecResult } from "../lib/exec.ts";
import { git } from "./git.ts";
import { repoKey } from "./remote.ts";

export type GitProblem = "network" | "denied" | "space" | "other";

/** Git gets the token from its environment, only for this host, instead of from the user's own password helpers. */
const HELPER = '!f() { test "$1" = get && echo username=x-access-token && echo "password=$Z7_GIT_TOKEN"; }; f';

/** Reads from and writes to GitHub with the account that may. */
export class GitAccess {
  private readonly github: GitHub;
  /** Where hosts are found; tests point it at a folder. */
  private readonly base: (host: string) => string;

  constructor(github: GitHub, base: (host: string) => string = (host) => `https://${host}`) {
    this.github = github;
    this.base = base;
  }

  url({ host, owner, name }: RepoName): string {
    return `${this.base(host)}/${owner}/${name}.git`;
  }

  /** GitHubs the user is signed in to. */
  hosts(): string[] {
    return [...new Set(this.github.accounts().map((a) => a.host))];
  }

  /** The accounts that can open this repo, the owner first. */
  accountsFor(repo: RepoName): string[] {
    const known = this.github.repos({ hidden: true }).find((r) => repoKey(r) === repoKey(repo));
    const signedIn = this.github.accounts().filter((a) => a.host === repo.host && a.state !== "signed-out");
    const able = known ? signedIn.filter((a) => known.accounts.includes(a.login)) : signedIn;
    return able.map((a) => a.login).sort((a, b) => Number(b.toLowerCase() === repo.owner.toLowerCase()) - Number(a.toLowerCase() === repo.owner.toLowerCase()));
  }

  /**
   * Run git with the repo's address, as the first account GitHub lets in. Only when none of them is let in,
   * it is tried once without: a public repo, or the user's own keys.
   */
  async run(cwd: string, repo: RepoName, args: (url: string) => string[], options: Omit<ExecOptions, "cwd"> & { onAccount?: (login: string) => void } = {}): Promise<{ result: ExecResult; account: string | null }> {
    const { onAccount, ...rest } = options;
    for (const login of this.accountsFor(repo)) {
      const token = await this.github.token({ host: repo.host, login });
      if (token === null) continue;
      onAccount?.(login);
      const result = await this.withToken(cwd, repo, token, args(this.url(repo)), rest);
      if (result.code === 0 || rest.signal?.aborted || gitProblem(result) !== "denied") return { result, account: login };
    }
    return { result: await git(cwd, args(this.url(repo)), { ...rest, apart: true }), account: null };
  }

  /** Run git once; should it need something from this host, it is the repo's first account. */
  async asAccount(cwd: string, repo: RepoName, args: string[], options: Omit<ExecOptions, "cwd">): Promise<ExecResult> {
    const [login] = this.accountsFor(repo);
    const token = login === undefined ? null : await this.github.token({ host: repo.host, login });
    return token === null ? git(cwd, args, { ...options, apart: true }) : this.withToken(cwd, repo, token, args, options);
  }

  private withToken(cwd: string, repo: RepoName, token: string, args: string[], options: Omit<ExecOptions, "cwd">): Promise<ExecResult> {
    return git(cwd, ["-c", "credential.helper=", "-c", `credential.https://${repo.host}.helper=${HELPER}`, ...args], { ...options, apart: true, env: { ...options.env, Z7_GIT_TOKEN: token } });
  }
}

export function gitProblem(r: ExecResult): GitProblem {
  const text = r.stderr;
  if (/no space left|disk quota/i.test(text)) return "space";
  if (/repository .*not found|authentication failed|could not read (username|password)|permission denied|HTTP 40[13]|error: 40[13]|access denied|not permitted|does not appear to be a git repository/i.test(text)) return "denied";
  if (/could not resolve|unable to access|connection|timed out|network is|early EOF|hung up|error: 5\d\d/i.test(text) || r.timedOut) return "network";
  return "other";
}
