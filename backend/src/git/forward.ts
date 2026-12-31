import type { ExecResult } from "../lib/exec.ts";
import { realPath } from "../lib/realPath.ts";
import { git } from "./git.ts";

/** Branches others put their work into. */
export const MAIN_LINES: readonly string[] = ["main", "master", "trunk", "dev", "develop", "development", "staging"];

export interface Forward {
  /** Where the chat works. */
  path: string;
  /** Only in these are files changed. A branch that is open in any other folder stays as it is. */
  folders: readonly string[];
  remote: string;
  current: string | null;
  names: readonly string[];
  /** Which repo of the chat, for the words. "" = the outer one. */
  repo: string;
  isBusy: (folder: string) => boolean;
  /** Git that may have to fetch big files. */
  merge: (at: string, args: string[]) => Promise<ExecResult>;
}

/** Branches that are only behind GitHub get its commits. One with commits of its own is left alone. The result is for the user. */
export async function forward({ path, folders, remote, current, names, repo, isBusy, merge }: Forward): Promise<string[]> {
  const open = await openIn(path);
  const ours = new Set(folders.map(realPath));
  const done: string[] = [];
  const notes: string[] = [];
  const inRepo = repo === "" ? "" : ` in ${repo}`;
  for (const name of names) {
    const [here, there] = await Promise.all([sha(path, `refs/heads/${name}`), sha(path, `refs/remotes/${remote}/${name}`)]);
    if (here === null || there === null || here === there) continue;
    const counts = (await git(path, ["rev-list", "--left-right", "--count", `${here}...${there}`])).stdout.trim().split(/\s+/).map(Number);
    const [ahead = 0, behind = 0] = counts;
    if (behind === 0) continue;
    const newer = `${behind} newer ${behind === 1 ? "commit" : "commits"}`;
    if (ahead > 0) {
      if (name === current) notes.push(`${name}${inRepo} has commits that are only on this computer, and ${newer} on GitHub. Ask in the chat to bring them together.`);
      continue;
    }
    const folder = open.get(name);
    if (folder === undefined) {
      // The old commit goes along: somebody may have moved it just now.
      if ((await git(path, ["update-ref", "-m", "up to date with GitHub", `refs/heads/${name}`, there, here])).code === 0) done.push(`${name} (${newer})`);
      continue;
    }
    if (!ours.has(realPath(folder))) continue;
    if (isBusy(folder)) {
      if (name === current) notes.push(`${name}${inRepo} has ${newer} on GitHub. They were not brought in, because another chat is working in this folder.`);
      continue;
    }
    const r = await merge(folder, ["-c", "merge.autoStash=false", "merge", "--ff-only", "--quiet", there]);
    if (r.code === 0) done.push(`${name} (${newer})`);
    else if (name === current) notes.push(/overwritten|untracked/.test(r.stderr) ? `${name}${inRepo} has ${newer} on GitHub. They were not brought in, because they change files you have not committed yet. Commit or put away your changes, then ask in the chat to pull.` : `${name}${inRepo} has ${newer} on GitHub that could not be brought in. Ask in the chat to pull them.`);
  }
  return done.length === 0 ? notes : [`Brought up to date from GitHub${inRepo}: ${done.join(", ")}.`, ...notes];
}

async function sha(at: string, ref: string): Promise<string | null> {
  const r = await git(at, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`]);
  return r.code === 0 ? r.stdout.trim() : null;
}

/** Which branch is open in which folder. */
async function openIn(at: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  let folder = "";
  for (const line of (await git(at, ["worktree", "list", "--porcelain", "-z"])).stdout.split("\0")) {
    if (line.startsWith("worktree ")) folder = line.slice("worktree ".length);
    else if (line.startsWith("branch refs/heads/")) out.set(line.slice("branch refs/heads/".length), folder);
  }
  return out;
}
