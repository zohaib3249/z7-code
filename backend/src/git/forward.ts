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
      if (name === current) notes.push(`${name}${inRepo} has ${ahead === 1 ? "a commit" : `${ahead} commits`} only on this computer, and ${newer} on GitHub. Ask in the chat to bring them together with "git pull --rebase".`);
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
    if (r.code === 0) {
      done.push(`${name} (${newer})`);
      continue;
    }
    if (name !== current) continue;
    // Not committed yet and the incoming commits would touch those files: put them away for a moment, take
    // the new commits in, then put them back. If the put-back runs into the new commits, leave the changes
    // in the stash and tell the user so they don't look lost.
    if (/overwritten|untracked/.test(r.stderr)) {
      const stashed = await stashAndPop({ folder, there, repo: inRepo, name, newer, merge });
      if (stashed.done) done.push(`${name} (${newer}${stashed.stashed ? ", your changes put away and back" : ""})`);
      if (stashed.note) notes.push(stashed.note);
      continue;
    }
    notes.push(`${name}${inRepo} has ${newer} on GitHub that could not be brought in. Ask in the chat to pull them.`);
  }
  return done.length === 0 ? notes : [`Brought up to date from GitHub${inRepo}: ${done.join(", ")}.`, ...notes];
}

/** Put the user's unfinished changes away, ff-merge the new commits, then put the changes back. One return value only. */
async function stashAndPop({ folder, there, repo, name, newer, merge }: { folder: string; there: string; repo: string; name: string; newer: string; merge: Forward["merge"] }): Promise<{ done: boolean; stashed: boolean; note: string | null }> {
  const label = `z7-code auto-stash before pulling ${name}`;
  const push = await merge(folder, ["stash", "push", "-u", "--include-untracked", "-m", label]);
  if (push.code !== 0) return { done: false, stashed: false, note: `${name}${repo} has ${newer} on GitHub. They were not brought in, because your changes could not be put away (${push.stderr.trim().slice(0, 140) || "git stash failed"}). Commit or put them away by hand, then ask in the chat to pull.` };
  const stashed = !/No local changes to save/.test(push.stdout + push.stderr);
  const ff = await merge(folder, ["-c", "merge.autoStash=false", "merge", "--ff-only", "--quiet", there]);
  if (ff.code !== 0) {
    if (stashed) await merge(folder, ["stash", "pop"]).catch(() => null);
    return { done: false, stashed: false, note: `${name}${repo} has ${newer} on GitHub that could not be brought in. Ask in the chat to pull them.` };
  }
  if (!stashed) return { done: true, stashed: false, note: null };
  const pop = await merge(folder, ["stash", "pop"]);
  if (pop.code === 0) return { done: true, stashed: true, note: null };
  // The changes are on the new commits now; put-back ran into it. The stash entry stays.
  return { done: true, stashed: false, note: `${name}${repo} was brought up to date, but your put-away changes ran into the new commits. They stayed put away as "${label}". Ask in the chat to bring them back: "git stash pop".` };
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
