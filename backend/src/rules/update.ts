import { fit, patchesOf } from "../automations/asks.ts";
import { asFile } from "./inbox.ts";
import { foldPages, folderOf, pagesOf, type RepoNotes, writePages } from "../automations/notes.ts";
import { git } from "../git/git.ts";
import { NO_SECRETS } from "../git/snapshots.ts";
import type { Ask, Jobs } from "../jobs/jobs.ts";
import type { Job } from "../jobs/types.ts";
import { AppError } from "../lib/errors.ts";
import { KeyedLock } from "../lib/keyedLock.ts";
import { readOnce } from "../lib/once.ts";
import { quote } from "../lib/quote.ts";
import type { RepoName } from "../../../shared/work.ts";
import { HERE, RepoAges, type Since, sinceOf } from "./age.ts";
import type { RulesCopy } from "./copy.ts";
import { FILE, factsOf, type RepoFacts, type RepoMap } from "./repoMap.ts";
import type { RepoState, RepoUpdate } from "./types.ts";

/** Letters of changes Claude reads at once. What is more is for the next time. */
const MAX_DIFF = 160_000;
/** Only against one that runs away; a usual one costs a few cents. */
const MAX_DOLLARS = 10;
const ABOUT = "update:";

/** The pages of a repo and the code that came after them: how far apart they are, and bringing them together. */
export class RepoUpdates {
  private readonly deps: { jobs: Jobs; copy: RulesCopy; map: RepoMap; notes: RepoNotes; folderOf: (repo: string) => string | null };
  private readonly ages = new RepoAges();
  private readonly lock = new KeyedLock();

  constructor(deps: RepoUpdates["deps"]) {
    this.deps = deps;
  }

  async state(): Promise<RepoState> {
    const { map, folderOf: here, notes } = this.deps;
    const repos = readOnce(() => map.whole().repos.map((r) => ({ ...r, here: here(r.name) })));
    const updates = repos.flatMap((r) => {
      const job = this.last(r.name);
      // Merged and in the user's folder: the pages are from there now.
      const done = job?.result && r.readFrom && same(r.readFrom.commit, job.result.to);
      return !job || done ? [] : [{ name: r.name, job }];
    });
    return { ages: await this.ages.of(repos), updates, waiting: notes.waiting() };
  }

  private last(name: string): Job<null, RepoUpdate> | null {
    return (this.deps.jobs.list("docs", null, ABOUT + name, 1)[0] as Job<null, RepoUpdate> | undefined) ?? null;
  }

  start(commandId: string, name: string): Job<null, RepoUpdate> {
    const { map, jobs, folderOf: here } = this.deps;
    const facts = map.whole().repos.find((r) => r.name === name);
    if (!facts) throw new AppError("not_found", "The skills repo has no pages about this repo any more. Reload the page.");
    const folder = here(name);
    if (folder === null) throw new AppError("conflict", `${name} is not on this computer. Start a chat in it once, then its code is here.`);
    const running = this.last(name);
    if (running?.status === "running") return running;
    const job = jobs.start({ commandId, kind: "docs", projectId: null, about: ABOUT + name, asked: null, costs: "pages brought up to date", work: (ask, signal) => this.read(ask, signal, name, folder) });
    for (const old of jobs.list("docs", null, ABOUT + name)) if (old.id !== job.id) jobs.forget(old.id);
    return job;
  }

  /** The user read it and wants the pull request. */
  send(commandId: string, id: string): Promise<{ url: string }> {
    return this.lock.run(id, async () => {
      const { jobs, copy, notes } = this.deps;
      const job = jobs.get(id) as Job<null, RepoUpdate>;
      const name = job.about.startsWith(ABOUT) ? job.about.slice(ABOUT.length) : "";
      const update = name === "" ? null : job.result;
      if (!update) throw new AppError("not_found", "These changes are not there any more. Bring the pages up to date again.");
      if (update.pull) return { url: update.pull };
      const { url } = await copy.send({
        commandId,
        // Another try gets another branch: the first one may have been closed.
        branch: `docs/${name}-${update.to.slice(0, 7)}-${id.slice(0, 4)}`,
        title: `Pages about ${name}, up to date with ${update.to.slice(0, 7)}`,
        text: `${update.said}\n\nFrom the ${update.commits === 1 ? "commit" : `${update.commits} commits`} after ${update.from.slice(0, 7)}, up to ${update.to.slice(0, 7)}${update.notes.length > 0 ? `, and the notes of ${update.notes.join(", ")}` : ""}. Written by Claude with Z7 Code. Please read it before you merge.`,
        write: (folder) => [...writePages(folder, update.pages), ...notes.takeOut(folder, folderOf(folder, name)!, update.used)],
      });
      jobs.change<RepoUpdate>(id, (u) => ({ ...u, pull: url }));
      const repo = this.repoOf(name);
      if (repo) notes.done(repo, update.notes, update.used);
      return { url };
    });
  }

  private repoOf(name: string): RepoName | null {
    const github = this.deps.map.whole().repos.find((r) => r.name === name)?.github;
    const [owner, repo] = github?.split("/") ?? [];
    return owner && repo ? { host: "github.com", owner, name: repo } : null;
  }

  private async read(ask: Ask, signal: AbortSignal, name: string, folder: string): Promise<RepoUpdate> {
    const repo = this.repoOf(name);
    const read = await this.deps.copy.read((root) => {
      const pages = pagesOf(root, name);
      return pages && { ...pages, notes: repo ? this.deps.notes.notesOf(repo, pages.folder, root) : [] };
    }, signal);
    const yml = read?.files.find((f) => f.path === `${read.folder}/${FILE}`);
    if (!read || !yml) throw new AppError("conflict", `The skills repo on GitHub has no pages about ${name} yet. Push yours first.`);
    const facts = factsOf(name, yml.text);
    if (typeof facts === "string") throw new AppError("conflict", `The file repo.yml of ${name} on GitHub can't be read. ${facts} Correct it there first.`);
    if (!facts.readFrom) throw new AppError("conflict", `The file repo.yml of ${name} doesn't say which commit its pages are from. Add a line like "read_from: {branch: main, commit: 1a2b3c4, date: 2026-01-31}".`);
    const since = await sinceOf(folder, facts.readFrom);
    if (typeof since === "string") throw new AppError("conflict", since);
    const part = await partOf(folder, since, facts);
    if (part === null) throw new AppError("conflict", `The pages about ${name} on GitHub are up to date with the code on this computer. Get the latest of the skills repo to see them here.`);
    const merged = await mergedBranches(folder, since.base, part.to);
    const notes = read.notes.filter((n) => merged(n.branch));
    const { said, pages } = await foldPages(ask, read, {
      what: `The code went on after these pages were written. Below are the changes since, with the subjects of their commits${notes.length > 0 ? ", and notes that were written while they were made" : ""}. A file marked "named in repo.yml" proves a connection or a deploy: check that entry first, also when the file is gone. Leave read_from as it is, the app sets it.`,
      wish: "The user asked for this from the page about the repo.",
      maxDollars: MAX_DOLLARS,
      parts: [
        `${name}, ${part.commits} commits on ${since.line}, from ${since.base.slice(0, 7)} to ${part.to.slice(0, 7)} (${part.day})`,
        part.named.length === 0 ? "" : `Named in repo.yml:\n${part.named.map((p) => `- ${p}: ${facts.proof.get(p)!.join(", ")}`).join("\n")}`,
        quote("commits", part.subjects),
        quote("notes", notes.map((n) => n.text).join("\n") || "None."),
        quote("changes", part.text),
      ].filter(Boolean),
    });
    const at = pages.findIndex((p) => p.path === yml.path);
    const after = withReadFrom(at < 0 ? yml.text : pages[at]!.after, { ...part, line: since.line === "HEAD" ? null : since.line });
    const now = factsOf(name, after);
    if (typeof now === "string" || now.readFrom === null || !same(now.readFrom.commit, part.to)) throw new AppError("internal", "The new repo.yml can't be read, so nothing was changed. Try again.");
    const all = [...pages.filter((_, i) => i !== at), { path: yml.path, before: yml.text, after }];
    return { said, pages: all, from: since.base, to: part.to, commits: part.commits, left: part.left, partly: part.partly, notes: [...new Set(notes.map((n) => n.branch))], used: notes.flatMap((n) => n.used ?? []), pull: null };
  }
}

const same = (a: string, b: string) => a.length >= 7 && b.length >= 7 && (a.startsWith(b) || b.startsWith(a));

async function run(folder: string, args: string[]): Promise<string> {
  const r = await git(folder, ["-c", "core.quotePath=false", ...args], HERE);
  if (r.code !== 0) throw new AppError("internal", "Git could not read the changes. Look at the folder in a terminal.");
  return r.stdout;
}

/** As many of the commits as Claude can read at once, the oldest first, so the pages are true up to one of them. Null = there are none. */
async function partOf(folder: string, { base, head }: Since, facts: RepoFacts) {
  const count = async (to: string) => Number((await run(folder, ["rev-list", "--count", "--no-merges", `${base}..${to}`])).trim());
  const all = await count(head);
  if (all === 0) return null;
  const changes = async (to: string) => {
    const r = await git(folder, ["-c", "core.quotePath=false", "diff", "--no-color", "--no-ext-diff", "--no-textconv", "-M", base, to, "--", ".", ...NO_SECRETS], HERE);
    if (r.code === null) return null; // more than can be held
    if (r.code !== 0) throw new AppError("internal", "Git could not read the changes. Look at the folder in a terminal.");
    // What proves a connection comes first.
    const patches = patchesOf(r.stdout).sort((a, b) => Number(facts.proof.has(b.path)) - Number(facts.proof.has(a.path)));
    return { patches, whole: fit(patches, Infinity).text.length <= MAX_DIFF };
  };
  let to = head;
  let found = await changes(head);
  if (!found?.whole) {
    const steps = (await run(folder, ["rev-list", "--first-parent", "--reverse", `${base}..${head}`])).trim().split("\n").filter(Boolean);
    let [low, high] = [0, steps.length - 1];
    to = steps[0] ?? head;
    found = await changes(to);
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      const tried = await changes(steps[middle]!);
      if (tried?.whole) [low, to, found] = [middle, steps[middle]!, tried];
      else high = middle - 1;
    }
  }
  if (!found) throw new AppError("conflict", "One commit there changes more than can be read. Bring these pages up to date in a chat.");
  const { text, partly } = fit(found.patches, MAX_DIFF);
  const commits = await count(to);
  const [day, tag, subjects] = await Promise.all([
    run(folder, ["log", "-n1", "--format=%as", to]),
    run(folder, ["tag", "--points-at", to, "--sort=-version:refname"]),
    run(folder, ["log", "--no-merges", "--format=- %s", "-n300", `${base}..${to}`]),
  ]);
  return { to, commits, left: all - commits, text, partly, named: found.patches.map((p) => p.path).filter((p) => facts.proof.has(p)), day: day.trim(), tag: tag.trim().split("\n")[0] || null, subjects: subjects.slice(0, 20_000) };
}

/** Was this branch merged in these commits? By the words of the merge, or because its last commit is one of them. */
async function mergedBranches(folder: string, base: string, to: string): Promise<(branch: string) => boolean> {
  const names = new Set<string>();
  for (const [, name] of (await run(folder, ["log", "--merges", "--format=%s", `${base}..${to}`])).matchAll(/^Merge (?:pull request #\d+ from [^/\s]+\/|(?:remote-tracking )?branch '(?:origin\/)?)([^\s']+)/gm)) names.add(asFile(name!));
  const tips = await run(folder, ["for-each-ref", "--merged", to, "--no-merged", base, "--format=%(refname)", "refs/heads", "refs/remotes/origin"]);
  for (const ref of tips.split("\n")) if (ref !== "") names.add(asFile(ref.replace(/^refs\/(heads|remotes\/origin)\//, "")));
  return (branch) => names.has(asFile(branch));
}

/** The part of repo.yml that says which code its pages are from. The rest stays as it is. */
export function withReadFrom(text: string, { to, tag, day, line }: { to: string; tag: string | null; day: string; line: string | null }): string {
  const plain = (s: string) => (/^[A-Za-z][\w./-]*$/.test(s) ? s : JSON.stringify(s));
  // A short commit of digits only would be a number.
  const where = [tag !== null ? `tag: ${plain(tag)}` : line !== null ? `branch: ${plain(line)}` : null, `commit: ${JSON.stringify(to.slice(0, 7))}`, `date: ${day}`].filter(Boolean).join(", ");
  const lines = text.split("\n");
  const at = lines.findIndex((l) => /^read_from\s*:/.test(l));
  if (at < 0) return [`read_from: {${where}}`, ...lines].join("\n");
  let end = at + 1;
  while (end < lines.length && /^\s+\S/.test(lines[end]!)) end += 1;
  return [...lines.slice(0, at), `read_from: {${where}}`, ...lines.slice(end)].join("\n");
}
