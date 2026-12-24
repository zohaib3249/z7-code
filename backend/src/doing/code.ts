import { matchesGlob } from "node:path";
import type { MergeStyle, OnePull } from "../../../shared/team.ts";
import type { Review, ReviewFile } from "../../../shared/work.ts";
import { type Before, type Ctx, type Do, type Done, exact, fact, type Given, type Json, listed, many, maybe, num, type Ready, Stopped, str, words, wrong, yes } from "./kinds.ts";

type Picked = { path: string; from: string | null; version: string };
type What = "accept" | "takeBack" | "reject";
const DECIDES: Record<string, What> = { accept_changes: "accept", take_back: "takeBack", reject_changes: "reject" };

const nameOf = (f: Pick<ReviewFile, "path" | "from">) => (f.from === null ? f.path : `${f.path} (was ${f.from})`);
const kindWords = { new: "new", deleted: "deleted", moved: "moved", changed: "" } as const;
const lineOf = (f: ReviewFile) => [nameOf(f), kindWords[f.kind], f.additions + f.deletions > 0 ? `+${f.additions} −${f.deletions}` : ""].filter(Boolean).join("  ");
const secrets = (files: readonly { path: string; secret?: boolean }[]) => {
  const all = files.filter((f) => f.secret).map((f) => f.path);
  return all.length === 0 ? [] : [`${all.join(", ")} may hold passwords or keys.`];
};

/** The repo inside the chat's own that a path is in; "" = the outer one. */
const repoOf = (path: string, r: Pick<Review, "inner">): string => r.inner.map((i) => i.path).filter((p) => path.startsWith(`${p}/`)).sort((a, b) => b.length - a.length)[0] ?? "";
const headOf = (r: Review, repo: string) => (repo === "" ? r.head : (r.inner.find((i) => i.path === repo)?.head ?? null));
const branchOf = (r: Review, repo: string) => (repo === "" ? r.branch : (r.inner.find((i) => i.path === repo)?.branch ?? null));
const commitOf = (steps: readonly Before[], repo: string) => steps.findLast((s) => s.name === "commit" && s.with.repo === repo);
const shaOf = (done: readonly Done[], repo: string) => (commitOf(done, repo) as Done | undefined)?.out.sha as string | undefined;

function pick(all: readonly ReviewFile[], given: Given): ReviewFile[] {
  const find = (said: string) => {
    const hits = all.filter((f) => f.path === said || (/[*?[{]/.test(said) && (matchesGlob(f.path, said) || matchesGlob(f.path.split("/").at(-1)!, said))));
    if (hits.length === 0) throw wrong(`No file here is called "${said}". These are there:\n${all.map((f) => `- ${f.path}`).join("\n") || "none"}`);
    return hits;
  };
  const files = words(given, "files");
  const some = files.length === 0 || (files.length === 1 && files[0] === "all") ? all : files.flatMap(find);
  const not = new Set(words(given, "except").flatMap(find));
  return [...new Set(some)].filter((f) => !not.has(f));
}

function decide(name: keyof typeof DECIDES, about: string, say: (n: string) => string, button: string, careful: string[] = []): Do {
  const what = DECIDES[name]!;
  const side = (r: Review) => (what === "takeBack" ? r.accepted : r.open);
  return {
    kind: "ask",
    name,
    group: "Changes and commits",
    methods: ["code.decide"],
    about,
    takes: { "files?": 'Paths as `changes` names them, or patterns like "*.csv". Left out = all', "except?": "The same, for those to leave as they are" },
    prepare: async (given, ctx) => {
      const r = await ctx.read("code.review", { threadId: ctx.threadId });
      if (r.more > 0) throw wrong(`Too many files changed to do this from here (${r.more} are not even in the list). The user does it in the tab Changes.`);
      const files = pick(side(r), given);
      if (files.length === 0) throw wrong(what === "takeBack" ? "Nothing is accepted now." : "There are no changed files to review now.");
      return {
        words: say(many(files.length, "changed file")),
        yes: button,
        facts: [listed(many(files.length, "File"), files.map(lineOf))],
        careful: [...careful, ...(what === "accept" ? secrets(files) : [])],
        with: { what, files: files.map((f): Picked => ({ path: f.path, from: f.from, version: f.version })) },
      };
    },
    check: async (step, ctx) => {
      const now = new Map(side(await ctx.read("code.review", { threadId: ctx.threadId })).map((f) => [f.path, f.version]));
      const other = (step.with.files as Picked[]).filter((f) => now.get(f.path) !== f.version).map((f) => f.path);
      if (other.length > 0) throw new Stopped(`${other.join(", ")} changed since this was shown.`);
    },
    run: async (step, ctx) => {
      const { files, left } = await ctx.call("code.decide", { threadId: ctx.threadId, what, files: step.with.files as Picked[], lines: null });
      if (left.length > 0) throw new Stopped(`${left.join(", ")} changed since this was shown, so nothing was done with ${left.length === 1 ? "it" : "them"}.${files > 0 ? ` The other ${many(files, "file")} went through.` : ""}`);
      const { seen } = await ctx.read("code.review", { threadId: ctx.threadId });
      return { out: { seen }, said: `${what === "accept" ? "Accepted" : what === "reject" ? "Rejected" : "Taken back"}: ${many(files, "file")}.` };
    },
  };
}

/** What is in the commit once the steps before it ran. */
function willBe(r: Review, repo: string, before: readonly Before[]): Map<string, { path: string; from: string | null; secret?: boolean }> {
  const all = new Map<string, { path: string; from: string | null; secret?: boolean }>(r.accepted.filter((f) => repoOf(f.path, r) === repo).map((f) => [f.path, f]));
  for (const b of before) {
    if (!(b.name in DECIDES) || b.with.what === "reject") continue;
    for (const f of b.with.files as Picked[]) {
      if (repoOf(f.path, r) !== repo) continue;
      if (b.with.what === "accept") all.set(f.path, r.open.find((o) => o.path === f.path) ?? f);
      else all.delete(f.path);
    }
  }
  return all;
}

const commit: Do = {
  kind: "ask",
  name: "commit",
  group: "Changes and commits",
  methods: ["code.commit"],
  about: "Commit what is accepted",
  takes: { message: "The whole message: a first line, and if it helps a blank line and more", "repo?": "The folder of a repo inside the chat's own. Left out = the chat's own repo" },
  prepare: async (given, ctx, before) => {
    const message = str(given, "message", 50_000);
    const repo = maybe(given, "repo") ?? "";
    const r = await ctx.read("code.review", { threadId: ctx.threadId });
    if (r.more > 0) throw wrong(`Too many files changed to show them all on a card (${r.more} are not in the list). The user commits in the tab Changes.`);
    if (repo !== "" && !r.inner.some((i) => i.path === repo)) throw wrong(`There is no repo "${repo}" in this folder. ${r.inner.length === 0 ? "Leave `repo` out." : `There are: ${r.inner.map((i) => i.path).join(", ")}`}`);
    if (commitOf(before, repo)) throw wrong("One commit in a card is enough. Propose the next one after this.");
    const files = [...willBe(r, repo, before).values()];
    if (files.length === 0) {
      const elsewhere = [...new Set(r.accepted.map((f) => repoOf(f.path, r)))].filter((x) => x !== repo);
      throw wrong(elsewhere.length > 0 ? `What is accepted lies in ${elsewhere.map((x) => x || "the chat's own repo").join(", ")}. Give that as \`repo\`.` : "Nothing is accepted, so there is nothing to commit. Put `accept_changes` before it.");
    }
    const branch = branchOf(r, repo);
    const names = new Set(files.map((f) => f.path));
    const rest = r.open.filter((f) => repoOf(f.path, r) === repo && !names.has(f.path)).length;
    return {
      words: `Commit ${many(files.length, "file")}${branch === null ? "" : ` on ${branch}`}`,
      yes: "Commit",
      facts: [fact("Message", message), ...(repo === "" ? [] : [fact("Repo", repo)]), listed("Files in it", files.map(nameOf)), ...(rest === 0 ? [] : [fact("Stays out", many(rest, "other changed file"))])],
      careful: [...secrets(files), ...(branch === null ? ["The folder is on no branch, so this commit would be hard to find later."] : [])],
      with: { repo, message, head: headOf(r, repo), branch, seen: r.seen[repo] ?? null, files: [...names].sort() },
    };
  },
  check: async (step, ctx) => {
    const r = await ctx.read("code.review", { threadId: ctx.threadId });
    const { repo, head, branch, seen } = step.with as { repo: string; head: string | null; branch: string | null; seen: string | null };
    if (headOf(r, repo) !== head || branchOf(r, repo) !== branch) throw new Stopped("There is another commit or branch since this was shown.");
    if ((r.seen[repo] ?? null) !== seen) throw new Stopped("Something else is accepted since this was shown.");
  },
  run: async (step, ctx, before) => {
    const { repo, head, branch, message, files, seen: shown } = step.with as { repo: string; head: string | null; branch: string | null; message: string; files: string[]; seen: string | null };
    // What stands for all that is accepted: as the step before left it, else as on the card. The commit itself compares it once more.
    const seen = (before.findLast((d) => d.name in DECIDES)?.out.seen as Review["seen"] | undefined)?.[repo] ?? shown;
    const r = await ctx.read("code.review", { threadId: ctx.threadId });
    const now = [...willBe(r, repo, []).keys()].sort();
    if (now.join("\n") !== files.join("\n") || branchOf(r, repo) !== branch) throw new Stopped("Other files are accepted than the card shows, or the folder is on another branch.");
    const done = await ctx.call("code.commit", { threadId: ctx.threadId, message, all: false, head, ...(repo === "" ? {} : { repo }), ...(seen === null ? {} : { seen }) });
    if (done.state === "who") throw new Stopped("Git doesn't know your name yet. Commit once in the tab Changes: it asks for it there.");
    if (done.state === "refused") throw new Stopped(`The repo's own checks said no:\n${done.words}`);
    return { said: `Committed ${many(files.length, "file")} as ${done.sha.slice(0, 7)}.`, out: { sha: done.sha } };
  },
};

// ---------- pull requests ----------

const G = "Pull requests";
const ownRepo = "The folder of a repo inside the chat's own. Left out = the chat's own repo";
const inside = (repo: string) => (repo === "" ? {} : { repo });
/** The newest commit in the folder, and that it is the one the user saw or the one just made. */
async function sameHead(step: Ready, ctx: Ctx, made?: string): Promise<void> {
  const { repo, head, branch } = step.with as { repo: string; head: string | null; branch: string | null };
  const r = await ctx.read("code.review", { threadId: ctx.threadId });
  if (headOf(r, repo) !== (made ?? head) || branchOf(r, repo) !== branch) throw new Stopped("There are other commits since this was shown.");
}
const alongText = (own: string[]) => `These commits of yours were never on GitHub and would go along: ${own.join("; ")}. To send them all the same, use the button in the tab Pull request.`;

const push: Do = {
  kind: "ask",
  name: "push",
  group: G,
  methods: ["pull.push"],
  about: "Push this chat's commits to GitHub",
  takes: { "repo?": ownRepo },
  prepare: async (given, ctx, before) => {
    const repo = maybe(given, "repo") ?? "";
    const [view, r] = await Promise.all([ctx.read("pull.get", { threadId: ctx.threadId, ...inside(repo) }), ctx.read("code.review", { threadId: ctx.threadId })]);
    if (view.not !== null || !view.here) throw wrong(view.not ?? "The folder of this chat is not there.");
    const mine = commitOf(before, repo);
    const { toPush, more, others, own } = view.here;
    if (toPush.length + more === 0 && !mine) throw wrong("Every commit is on GitHub already.");
    const n = toPush.length + more + (mine ? 1 : 0);
    const list = [...(mine ? [`The new commit: ${String(mine.with.message).split("\n")[0]}`] : []), ...toPush, ...(more > 0 ? [`and ${more} more`] : [])];
    return {
      words: `Push ${many(n, "commit")} of ${view.branch} to GitHub`,
      yes: "Push",
      facts: [...(view.on ? [fact("Repo", `${view.on.owner}/${view.on.name}`)] : []), listed("Commits", list), ...(view.pull?.state === "open" ? [fact("Goes into", `Pull request ${view.pull.number}: ${view.pull.title}`)] : [])],
      careful: [...(others.count > 0 ? [`${many(others.count, "commit")} by ${others.by.join(", ")} ${others.count === 1 ? "is" : "are"} on GitHub and not here.`] : []), ...(own.length > 0 ? [`Commits of yours from before this chat go along: ${own.join("; ")}`] : [])],
      with: { repo, head: headOf(r, repo), branch: branchOf(r, repo), own, on: view.on },
    };
  },
  check: async (step, ctx) => {
    await sameHead(step, ctx);
    const { on, here } = await ctx.read("pull.get", { threadId: ctx.threadId, ...inside(step.with.repo as string) });
    if (JSON.stringify([on, here?.own]) !== JSON.stringify([step.with.on, step.with.own])) throw new Stopped("What would be pushed, or where to, changed since this was shown.");
  },
  run: async (step, ctx, done) => {
    const repo = step.with.repo as string;
    await sameHead(step, ctx, shaOf(done, repo));
    // They stand on the card, so the user knows.
    const out = await ctx.call("pull.push", { threadId: ctx.threadId, ...inside(repo), ...((step.with.own as string[]).length > 0 ? { sure: true } : {}) });
    if ("own" in out) throw new Stopped(alongText(out.own));
    return { said: `Pushed${out.account ? ` as ${out.account}` : ""}.` };
  },
};

const openPull: Do = {
  kind: "ask",
  name: "open_pull_request",
  group: G,
  methods: ["pull.openFrom"],
  about: "Push the branch if needed and open a pull request",
  takes: { title: "Its title", text: "What stands in it, in Markdown", "into?": "The branch it goes into. Left out = the repo's main branch", "branch?": "The branch it is from. Left out = this chat's", "draft?": "true = as a draft", "repo?": ownRepo },
  prepare: async (given, ctx, before) => {
    const repo = maybe(given, "repo") ?? "";
    const [title, text] = [str(given, "title", 250), maybe(given, "text") ?? ""];
    const view = await ctx.read("pull.get", { threadId: ctx.threadId, ...inside(repo) });
    const branch = maybe(given, "branch", 250) ?? view.branch;
    if (branch === null) throw wrong(view.not ?? "This chat has no branch of its own. Give `branch`.");
    const into = maybe(given, "into", 250);
    const from = await ctx.read("pull.from", { threadId: ctx.threadId, ...inside(repo), branch, base: into });
    if (from.existing) throw wrong(`There is already pull request ${from.existing.number} from ${branch}: "${from.existing.title}". New commits get into it with \`push\`.`);
    const mine = branch === view.branch ? commitOf(before, repo) : undefined;
    // Nothing is in it yet only because the commit of this card is still to be made.
    if (from.not !== null && !(mine && from.commits.length === 0 && from.bases.includes(from.base))) throw wrong(from.not);
    const draft = yes(given, "draft");
    const list = [...(mine ? [`The new commit: ${String(mine.with.message).split("\n")[0]}`] : []), ...from.commits.map((c) => c.subject), ...(from.more > 0 ? [`and ${from.more} more`] : [])];
    return {
      words: `Open a ${draft ? "draft " : ""}pull request from ${branch} into ${from.base}`,
      yes: "Open the pull request",
      facts: [fact("Title", title), fact("Text", text || "(empty)"), ...(view.on ? [fact("Repo", `${view.on.owner}/${view.on.name}`)] : []), listed(many(list.length, "Commit"), list)],
      careful: [...(from.conflict ? [`${from.base} changed the same lines, so it can't be merged before that is solved.`] : []), ...(from.unsaved > 0 && !mine ? [`${many(from.unsaved, "changed file")} ${from.unsaved === 1 ? "is" : "are"} not committed and not in it.`] : [])],
      with: { repo, branch, base: from.base, head: from.head, own: mine !== undefined, title, text, draft },
    };
  },
  check: async (step, ctx) => {
    const { repo, branch, base, head } = step.with as { repo: string; branch: string; base: string; head: string };
    const now = await ctx.read("pull.from", { threadId: ctx.threadId, ...inside(repo), branch, base });
    if (now.head !== head) throw new Stopped(`${branch} got other commits since this was shown.`);
  },
  run: async (step, ctx, done) => {
    const { repo, branch, base, head, own, title, text, draft } = step.with as { repo: string; branch: string; base: string; head: string; own: boolean; title: string; text: string; draft: boolean };
    const out = await ctx.call("pull.openFrom", { threadId: ctx.threadId, ...inside(repo), branch, base, head: (own && shaOf(done, repo)) || head, title, text, draft, commandId: ctx.commandId });
    if ("own" in out) throw new Stopped(alongText(out.own));
    return { said: out.existed ? `Pull request ${out.number} was already there. Its title and text were left as they are.` : `Pull request ${out.number} is open.`, href: `/chat/${encodeURIComponent(ctx.threadId)}?tab=pull`, out: { number: out.number } };
  },
};

/** One by its number, or the chat's own. */
async function theirs(given: Given, ctx: Ctx): Promise<{ one: OnePull; repo: string; number: number; on: string }> {
  const repo = maybe(given, "repo") ?? "";
  let number = num(given, "number");
  if (number === null) {
    const view = await ctx.read("pull.get", { threadId: ctx.threadId, ...inside(repo) });
    if (!view.pull) throw wrong(view.not ?? "This chat has no pull request. Give the `number` of one in this repo.");
    number = view.pull.number;
  }
  const one = await ctx.read("pull.one", { threadId: ctx.threadId, ...inside(repo), number });
  return { one, repo, number, on: `${one.pull.owner}/${one.pull.name}` };
}
const NUMBER = { "number?": "Of any pull request in this repo. Left out = this chat's", "repo?": ownRepo };
const about = ({ one: { pull }, on }: Awaited<ReturnType<typeof theirs>>) => [fact("Title", pull.title), fact("Repo", on), fact("By", pull.author)];

const STYLE: Record<MergeStyle, string> = { squash: "As one commit", merge: "Keep all commits", rebase: "Rebase" };
const checksOf = (p: OnePull["pull"], state: string) => p.checkList.filter((c) => c.state === state).map((c) => c.name);
/** Why it can't be merged, also not later by waiting. */
function never(p: OnePull["pull"]): string | null {
  if (p.state !== "open") return `Pull request ${p.number} is already ${p.state}.`;
  if (p.draft) return "It is still a draft. Mark it as ready first.";
  if (!p.mayMerge) return "Your account may not merge in this repo. Somebody with more rights has to do it.";
  if (p.styles.length === 0) return "The repo allows no way of merging.";
  if (p.mergeable === "conflict") return `${p.base} changed the same lines. That has to be solved first.`;
  if (p.mergeable === "behind") return `The branch needs the newest ${p.base} first.`;
  return null;
}
async function stillThat(step: Ready, ctx: Ctx): Promise<OnePull["pull"]> {
  const { repo, number, headSha, base } = step.with as { repo: string; number: number; headSha: string; base: string };
  const { pull } = await ctx.read("pull.one", { threadId: ctx.threadId, ...inside(repo), number });
  const no = never(pull);
  if (no) throw new Stopped(no);
  if (pull.headSha !== headSha) throw new Stopped("Something new was pushed since this was shown.");
  if (pull.base !== base) throw new Stopped(`It goes into ${pull.base} now, not into ${base}.`);
  return pull;
}
const LOOK_AGAIN = 30_000;
const LONGEST = 2 * 3_600_000;

const merge: Do = {
  kind: "ask",
  name: "merge_pull_request",
  group: G,
  methods: ["pull.merge"],
  about: "Merge a pull request, also as soon as its checks are green",
  takes: { ...NUMBER, "how?": "squash, merge or rebase. Left out = the repo's usual way", "when_green?": "true = wait until all checks passed, at most 2 hours, then merge. A failed check or a new commit ends it" },
  prepare: async (given, ctx, before) => {
    if (before.some((b) => b.name === "push" || b.name === "open_pull_request" || b.name === "commit")) throw wrong("Merge on its own card: the user has to see what is in the pull request first. Propose it after this one is done.");
    const it = await theirs(given, ctx);
    const { pull } = it.one;
    const no = never(pull);
    if (no) throw wrong(no);
    const style = (maybe(given, "how") ?? pull.styles[0]!) as MergeStyle;
    if (!pull.styles.includes(style)) throw wrong(`This repo allows only: ${pull.styles.join(", ")}.`);
    const green = yes(given, "when_green");
    const [failed, running] = [checksOf(pull, "failed"), checksOf(pull, "running")];
    if (green && failed.length > 0) throw wrong(`These checks failed, so they will not get green by waiting: ${failed.join(", ")}.`);
    if (!green && pull.mergeable === "no") throw wrong(`GitHub doesn't allow the merge now.${running.length > 0 ? " Checks still run: `when_green` waits for them." : " A check or an approval that the repo needs is missing."}`);
    const waits = green && running.length > 0;
    return {
      words: `Merge pull request ${it.number} into ${pull.base}${waits ? " when its checks are green" : ""}`,
      yes: waits ? "Merge when green" : "Merge",
      facts: [...about(it), fact("From", `${pull.branch}, commit ${pull.headSha.slice(0, 7)}`), fact("How", STYLE[style]), fact("Checks", pull.checkList.length === 0 ? "There are none" : [`${checksOf(pull, "ok").length} of ${pull.checkList.length} passed`, running.length > 0 && `running: ${running.join(", ")}`].filter(Boolean).join(", "))],
      careful: [
        ...(waits ? ["It waits up to 2 hours while the app runs. A failed check or a new commit ends it, and nothing is merged."] : running.length > 0 ? [`Still running: ${running.join(", ")}.`] : []),
        ...(failed.length > 0 ? [`Failed: ${failed.join(", ")}.`] : []),
        ...(pull.review === "changes" ? ["Somebody asked for changes."] : []),
      ],
      with: { repo: it.repo, number: it.number, headSha: pull.headSha, base: pull.base, style, green },
    };
  },
  check: async (step, ctx) => void (await stillThat(step, ctx)),
  run: async (step, ctx) => {
    const { repo, number, headSha, base, style, green } = step.with as { repo: string; number: number; headSha: string; base: string; style: MergeStyle; green: boolean };
    const end = Date.now() + LONGEST;
    for (;;) {
      const pull = await stillThat(step, ctx);
      const [failed, running] = [checksOf(pull, "failed"), checksOf(pull, "running")];
      if (green && failed.length > 0) throw new Stopped(`These checks failed: ${failed.join(", ")}.`);
      if (!green || (running.length === 0 && pull.mergeable !== "checking")) break;
      if (Date.now() > end) throw new Stopped(`After 2 hours these checks still run: ${running.join(", ")}.`);
      ctx.say(running.length > 0 ? `Waits for ${running.join(", ")}` : "GitHub is finding out if it can be merged");
      await ctx.wait(LOOK_AGAIN);
    }
    await ctx.call("pull.merge", { threadId: ctx.threadId, ...inside(repo), number, style, headSha, commandId: ctx.commandId });
    return { said: `Merged pull request ${number} into ${base}.` };
  },
};

/** Small ones on GitHub that need no more than the number. */
const small = (name: string, method: "pull.ready" | "pull.rerun", aboutIt: string, say: (n: number) => string, button: string, after: string, may: (p: OnePull["pull"]) => string | null): Do => ({
  kind: "ask",
  name,
  group: G,
  methods: [method],
  about: aboutIt,
  takes: NUMBER,
  prepare: async (given, ctx) => {
    const it = await theirs(given, ctx);
    const no = it.one.pull.state !== "open" ? "It is not open any more." : may(it.one.pull);
    if (no) throw wrong(no);
    return { words: say(it.number), yes: button, facts: about(it), with: { repo: it.repo, number: it.number, headSha: it.one.pull.headSha } };
  },
  check: async (step, ctx) => {
    const { pull } = await ctx.read("pull.one", { threadId: ctx.threadId, ...inside(step.with.repo as string), number: step.with.number as number });
    if (pull.headSha !== step.with.headSha) throw new Stopped("Something new was pushed since this was shown.");
  },
  run: async (step, ctx) => {
    const params = { threadId: ctx.threadId, ...inside(step.with.repo as string), number: step.with.number as number };
    await (method === "pull.ready" ? ctx.call(method, params) : ctx.call(method, { ...params, commandId: ctx.commandId }));
    return { said: after };
  },
});

const comment: Do = {
  kind: "ask",
  name: "comment_pull_request",
  group: G,
  methods: ["pull.reply"],
  about: "Write under a pull request, or answer a comment",
  takes: { ...NUMBER, text: "What is written, in Markdown", "to?": "The id of the comment it answers, from `pull_request`" },
  prepare: async (given, ctx) => {
    const text = str(given, "text");
    const it = await theirs(given, ctx);
    const to = maybe(given, "to");
    const asked = to === null ? null : it.one.comments.find((c) => c.id === to);
    if (asked === undefined) throw wrong("There is no comment with this id. Look at `pull_request` for them.");
    return {
      words: asked ? `Answer ${asked.author} on pull request ${it.number}` : `Write under pull request ${it.number}`,
      yes: "Send",
      facts: [fact("Your words on GitHub", text), ...(asked ? [fact(`${asked.author} wrote`, asked.text)] : []), ...about(it)],
      with: { repo: it.repo, number: it.number, to, text },
    };
  },
  run: async (step, ctx) => {
    const { repo, number, to, text } = step.with as { repo: string; number: number; to: string | null; text: string };
    await ctx.call("pull.reply", { threadId: ctx.threadId, ...inside(repo), number, to, text, commandId: ctx.commandId });
    return { said: `Sent to pull request ${number}.` };
  },
};

// ---------- reviews of others ----------

const REVIEW = { approve: "Approve", changes: "Ask for changes on", comment: "Write a review of" } as const;
async function asked(given: Given, ctx: Ctx): Promise<{ key: string; pull: Json & { headSha: string; title: string; author: string; url: string } }> {
  const key = str(given, "pull_request", 500).toLowerCase();
  if (!/^pull:[^/]+\/[^/]+\/[^/]+#\d+$/.test(key)) throw wrong('Give `pull_request` as its key from `waiting`, like "pull:github.com/owner/name#12".');
  return { key, pull: (await ctx.read("reviews.about", { key })) as never };
}
const PULL_KEY = { pull_request: 'Its key from `waiting`, or "pull:github.com/owner/name#12"' };

const startReview: Do = {
  kind: "ask",
  name: "start_review",
  group: G,
  methods: ["reviews.start"],
  about: "Let Claude read a pull request and draft a review",
  takes: PULL_KEY,
  prepare: async (given, ctx) => {
    const { key, pull } = await asked(given, ctx);
    return { words: `Review ${key.split("/").slice(-1)[0]}`, yes: "Start the review", facts: [fact("Title", pull.title), fact("By", pull.author), exact("Address", pull.url)], careful: ["Claude reads all of its changes, which uses some of your limit. Nothing is sent to GitHub."], with: { key, url: pull.url } };
  },
  run: async (step, ctx) => {
    await ctx.call("reviews.start", { pull: step.with.url as string, commandId: ctx.commandId });
    return { said: "The review is being written. It comes to the Inbox.", href: `/automations/${encodeURIComponent(step.with.key as string)}` };
  },
};
const sendReview: Do = {
  kind: "ask",
  name: "send_review",
  group: G,
  methods: ["reviews.send"],
  about: "Approve somebody's pull request, ask for changes, or comment",
  takes: { ...PULL_KEY, verdict: "approve, changes or comment", "text?": "What stands in the review. Needed except for approve" },
  prepare: async (given, ctx) => {
    const verdict = str(given, "verdict") as keyof typeof REVIEW;
    if (!Object.hasOwn(REVIEW, verdict)) throw wrong("`verdict` is approve, changes or comment.");
    const text = verdict === "approve" ? (maybe(given, "text") ?? "") : str(given, "text");
    const { key, pull } = await asked(given, ctx);
    return {
      words: `${REVIEW[verdict]} pull request ${key.split("/").slice(-1)[0]}`,
      yes: verdict === "approve" ? "Approve" : "Send the review",
      facts: [fact("Title", pull.title), fact("By", pull.author), fact("Commit", pull.headSha.slice(0, 7)), fact("Your words on GitHub", text || "(none)")],
      with: { key, headSha: pull.headSha, choice: verdict, text },
    };
  },
  check: async (step, ctx) => {
    const now = await ctx.read("reviews.about", { key: step.with.key as string });
    if (now.headSha !== step.with.headSha) throw new Stopped("Something new was pushed since this was shown.");
  },
  run: async (step, ctx) => {
    const { key, headSha, choice, text } = step.with as { key: string; headSha: string; choice: "approve"; text: string };
    await ctx.call("reviews.send", { key, headSha, choice, text, draftIds: [], commandId: ctx.commandId });
    return { said: "The review is on GitHub." };
  },
};

export const CODE: readonly Do[] = [
  decide("accept_changes", "Accept changed files, so they go into the next commit", (n) => `Accept ${n}`, "Accept"),
  decide("take_back", "Take back what was accepted; the files stay changed", (n) => `Take ${n} out of the next commit`, "Take back"),
  decide("reject_changes", "Undo changed files", (n) => `Reject ${n}`, "Reject", ["These files go back to how they were. The tab Changes can bring back what was rejected last."]),
  commit,
  push,
  openPull,
  merge,
  small("mark_ready", "pull.ready", "Turn a draft into a pull request that is ready", (n) => `Mark pull request ${n} as ready`, "Mark as ready", "It is no draft any more.", (p) => (p.draft ? null : "It is no draft.")),
  small("run_checks_again", "pull.rerun", "Run failed checks again", (n) => `Run the failed checks of pull request ${n} again`, "Run again", "The checks run again.", (p) => (p.checkList.some((c) => c.state === "failed" && c.runId !== null) ? null : "No check failed that can be run again from here.")),
  comment,
  startReview,
  sendReview,
];
