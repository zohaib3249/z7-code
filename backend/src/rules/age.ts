import { AppError } from "../lib/errors.ts";
import { git } from "../git/git.ts";
import type { RepoFacts } from "./repoMap.ts";
import type { RepoAge } from "./types.ts";

type About = Pick<RepoFacts, "name" | "readFrom" | "readOn" | "proof">;
/** The code since the pages were written. `base` and `head` are whole commits. */
export interface Since {
  line: string;
  base: string;
  head: string;
}
const AT_ONCE = 4;
/** Only what is here already: never asks GitHub, also not for a part of a commit. */
export const HERE = { env: { GIT_NO_LAZY_FETCH: "1" }, timeoutMs: 30_000, maxBytes: 16 * 1024 * 1024 };

/** Where the newest released code is, and where the pages stand. The text = why that can't be said. */
export async function sinceOf(folder: string, from: NonNullable<RepoFacts["readFrom"]>): Promise<Since | string> {
  const commit = async (name: string) => (await git(folder, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${name}^{commit}`], HERE)).stdout.trim();
  const base = await commit(from.commit);
  if (base === "") return `The copy on this computer doesn't have the code the pages were written from (${from.commit.slice(0, 7)}). Get the latest there, then it can be compared.`;
  const branch = from.branch === "HEAD" ? null : from.branch;
  const usual = ["refs/remotes/origin/main", "refs/remotes/origin/master", "refs/remotes/origin/HEAD", "refs/heads/main", "refs/heads/master"];
  let first: Since | null = null;
  for (const ref of [...(branch === null ? [] : [`refs/remotes/origin/${branch}`, `refs/heads/${branch}`]), ...usual]) {
    const head = await commit(ref);
    if (head === "") continue;
    // origin/HEAD is the name for another branch.
    const named = ref.endsWith("/HEAD") ? (await git(folder, ["symbolic-ref", "--quiet", ref], HERE)).stdout.trim() || ref : ref;
    const line = named.replace(/^refs\/(remotes\/origin|heads)\//, "");
    const here = { line, base, head };
    if (branch !== null || (await git(folder, ["merge-base", "--is-ancestor", base, head], HERE)).code === 0) return here;
    // The line that has the release is the one that is released.
    first ??= here;
  }
  return first ?? "The copy on this computer has no main branch to compare with.";
}

/** How much changed since, and what of it the pages name. */
async function ageOf(facts: About, folder: string, { line, base, head }: Since): Promise<RepoAge> {
  const none: RepoAge = { name: facts.name, line, from: facts.readOn, commits: 0, touching: 0, files: [], unknown: null };
  const must = async (args: string[]) => {
    const r = await git(folder, args, HERE);
    if (r.code !== 0) throw new AppError("internal", "Git could not compare it. Look at the folder in a terminal.");
    return r.stdout;
  };
  const commits = Number(await must(["rev-list", "--count", "--no-merges", `${base}..${head}`]));
  if (commits === 0) return none;
  const words = (await must(["diff", "--name-status", "-z", "--no-renames", "--no-ext-diff", base, head])).split("\0");
  const files: RepoAge["files"] = [];
  for (let i = 0; i + 1 < words.length; i += 2) {
    const proves = facts.proof.get(words[i + 1]!);
    if (proves) files.push({ path: words[i + 1]!, gone: words[i] === "D", proves: [...proves] });
  }
  const touching = files.length === 0 ? 0 : Number(await must(["rev-list", "--count", "--no-merges", `${base}..${head}`, "--", ...files.map((f) => `:(top,literal)${f.path}`)]));
  return { ...none, commits, touching, files };
}

/** Are the pages about a repo still true? From what is on this computer, kept until a commit or the pages change. */
export class RepoAges {
  private readonly known = new Map<string, { key: string; age: RepoAge }>();

  async of(repos: readonly (About & { here: string | null })[]): Promise<RepoAge[]> {
    const left = repos.filter((r) => r.here !== null && r.readFrom !== null);
    const found: RepoAge[] = [];
    const next = async (): Promise<void> => {
      for (let r = left.shift(); r; r = left.shift()) found.push(await this.one(r, r.here!));
    };
    await Promise.all(Array.from({ length: AT_ONCE }, next));
    return found.sort((a, b) => a.name.localeCompare(b.name));
  }

  private async one(facts: About, folder: string): Promise<RepoAge> {
    const unknown = (why: string): RepoAge => ({ name: facts.name, line: "", from: facts.readOn, commits: 0, touching: 0, files: [], unknown: why });
    try {
      const since = await sinceOf(folder, facts.readFrom!);
      if (typeof since === "string") return unknown(since);
      const key = JSON.stringify([folder, since, facts.readOn, [...facts.proof]]);
      const before = this.known.get(facts.name);
      if (before?.key === key) return before.age;
      const age = await ageOf(facts, folder, since);
      this.known.set(facts.name, { key, age });
      return age;
    } catch (err) {
      if (!(err instanceof AppError)) console.error(`the age of the pages about ${facts.name} is not known`, err);
      return unknown(err instanceof AppError ? err.message : "It could not be compared. Reload the page to try again.");
    }
  }
}
