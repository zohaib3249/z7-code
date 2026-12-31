import { existsSync } from "node:fs";
import { join } from "node:path";
import { looksOnly } from "../../../shared/modes.ts";
import { isReady } from "../../../shared/states.ts";
import type { RepoName } from "../../../shared/work.ts";
import { judgeComments, type Speaker } from "../automations/asks.ts";
import type { WatchedPull, WatchEvent } from "../automations/store.ts";
import { pullKey } from "../automations/store.ts";
import type { ChatBus } from "../chats/bus.ts";
import { type ChatStore, threadNotFound } from "../chats/store.ts";
import type { ChatEvent, Thread } from "../chats/types.ts";
import { isSomething } from "../git/branches.ts";
import { git } from "../git/git.ts";
import { innerHere, partsIn, without } from "../git/inner.ts";
import type { MergeStyle, Pull, PullComment, PullSummary } from "../github/pullTypes.ts";
import { AppError } from "../lib/errors.ts";
import { quote } from "../lib/quote.ts";
import type { RunManager } from "../runs/RunManager.ts";
import type { Team } from "../team.ts";
import type { Work } from "../workspace/work.ts";
import { AllPulls, TOO_OLD_MS } from "./repoPulls.ts";
import type { BranchState, CommentWork, InnerPull, OnePull, OwnGoAlong, PullTalk, PullTask, PullView, PutAway } from "./types.ts";

/** Pages that ask again within this time get what was read before. */
const FRESH_MS = 15_000;
/** A page shows what is known and hears of what is new, so for it GitHub is asked less often. */
const FRESH_FOR_PAGE_MS = 60_000;
const SHOWN = 20;
const MAX_COMMENTS = 200;
const JOB = "comment";

export interface ChatPullDeps {
  store: ChatStore;
  bus: ChatBus;
  team: Pick<Team, "agents" | "changes" | "decisions" | "jobs" | "placeOf" | "rules">;
  work: Pick<Work, "access" | "attachments" | "branches" | "chats" | "pulls">;
  runs: Pick<RunManager, "alone" | "dispatch">;
  /** An automation started this chat for this pull request. */
  isAbout: (threadId: string, pullKey: string) => boolean;
  /** Something changed on GitHub because of the user: the automations want to know. */
  look: () => void;
}
interface Read {
  pull: Pull | null;
  comments: PullComment[];
  at: number;
}
interface Place {
  thread: Thread;
  /** "" = the chat's own repo, else the folder of one inside it. */
  rel: string;
  /** Where its files are. */
  path: string | null;
  repo: RepoName;
  branch: string;
  base: string;
  remote: string;
  /** Where the chat began in a repo inside, and if the branch was made for it. */
  start: string | null;
  isNew?: boolean;
}

/** The pull request of a chat's branch: what the page beside the chat shows and does. */
export class ChatPull {
  /** The other ones of its repo. */
  readonly others: AllPulls;
  private readonly deps: ChatPullDeps;
  private readonly known = new Map<string, Read>();
  private readonly reading = new Map<string, Promise<Read>>();
  /** What a head on GitHub was last fetched for, by repo and branch. */
  private readonly fetched = new Map<string, string>();
  private readonly conflicts = new Map<string, boolean>();
  private readonly off: () => void;

  constructor(deps: ChatPullDeps) {
    this.deps = deps;
    this.others = new AllPulls(deps);
    const onEvent = (e: ChatEvent) => {
      if (e.type === "run.upserted" && ["completed", "failed", "interrupted", "cancelled"].includes(e.payload.status)) this.worked(e.threadId);
    };
    deps.bus.on("event", onEvent);
    this.off = () => deps.bus.off("event", onEvent);
  }
  close(): void {
    this.off();
  }

  /** `rel` = a repo inside the chat's own, by its folder. */
  async get(threadId: string, rel = "", /** For a page: what is known at once, and it is told when GitHub says something else. */ soon = false): Promise<PullView> {
    await this.deps.work.branches.follow(threadId);
    const view = await this.view(threadId, rel, soon);
    if (rel !== "") return view;
    const inner = await this.innerViews(threadId, soon);
    const works = [...(view.not === null ? [view] : []), ...inner.map((i) => i.view)].filter((v) => v.pull !== null || (v.here?.commits ?? 0) > 0);
    if ((view.not === null || works.length > 0) && [view, ...inner.map((i) => i.view)].every((v) => v.problem === null)) this.mark(this.thread(threadId), works.length > 0 ? works : [view]);
    return { ...view, inner: inner.map(({ path, view: v }) => ({ path, can: v.not === null, commits: v.here?.commits ?? 0, unsaved: v.here?.unsaved ?? 0, pull: v.pull && { number: v.pull.number, state: v.pull.state } })) satisfies InnerPull[] };
  }

  /** The chat's own repo and those inside it where something was done. */
  async all(threadId: string): Promise<{ rel: string; view: PullView }[]> {
    const own = await this.get(threadId);
    const inner = own.inner.filter((i) => i.commits > 0 || i.unsaved > 0 || i.pull !== null);
    return [{ rel: "", view: own }, ...(await Promise.all(inner.map(async ({ path }) => ({ rel: path, view: await this.view(threadId, path) }))))];
  }

  private innerViews(threadId: string, soon: boolean): Promise<{ path: string; view: PullView }[]> {
    const path = this.thread(threadId).worktreePath;
    return Promise.all((path === null ? [] : innerHere(path)).map(async (rel) => ({ path: rel, view: await this.view(threadId, rel, soon) })));
  }

  private async view(threadId: string, rel: string, soon = false): Promise<PullView> {
    const thread = this.thread(threadId);
    const { branches, access } = this.deps.work;
    const on = async () => {
      const there = await this.others.at(threadId, rel);
      return typeof there === "string" ? null : there.repo;
    };
    const nothing = async (not: string, branch = thread.branch, here: BranchState | null = null): Promise<PullView> => ({ not, on: await on(), branch, base: thread.baseRef ?? "main", here, pull: null, comments: [], earlier: null, problem: null, inner: [], title: "", text: "" });
    if (rel === "" && thread.branch === null) return nothing(thread.workspaceKind === "new" ? "This chat has no branch yet. It gets one with its first message." : `Your folder is on ${thread.baseRef ?? "the main branch"}, so there is nothing to make a pull request from yet. Ask Claude to put the work on a branch.`);
    const at = await this.at(thread, rel);
    if (typeof at === "string") {
      const inner = rel === "" || thread.worktreePath === null ? null : await branches.innerPlace(thread.worktreePath, rel);
      return { ...(await nothing(at, inner?.branch ?? null, await this.innerState(thread, rel))), needsBranch: inner !== null && inner.repo !== null };
    }
    const { path, base: goesInto } = at;
    const key = keyOf(at.repo, at.branch);
    let here = await this.state(at, goesInto);
    let problem: string | null = null;
    // Of a repo inside where nothing was done there is nothing to ask.
    const quiet = rel !== "" && here?.commits === 0 && !this.known.get(key)?.pull && branches.copyAt(thread.worktreePath!)?.inner?.[rel]?.merged === undefined;
    const read: Read = quiet
      ? { pull: null, comments: [], at: 0 }
      : await this[soon ? "readSoon" : "read"](at.repo, at.branch).catch((err: unknown) => {
          if (!(err instanceof AppError)) throw err;
          problem = err.message;
          return this.known.get(key) ?? { pull: null, comments: [], at: 0 };
        });
    if (read.pull?.state === "open" && this.fetched.get(key) !== read.pull.headSha) {
      // What git knows here is older than what GitHub just said.
      this.fetched.set(key, read.pull.headSha);
      await this.refresh(at, read.pull.base);
      here = await this.state(at, read.pull.base);
    }
    const base = read.pull?.base ?? goesInto;
    if (base !== goesInto && read.pull?.state !== "open") here = await this.state(at, base);
    // A merged one is about what was in it; new work after it is a new one, and so is a chat after it.
    const other = read.pull !== null && read.pull.state !== "open" && (await this.isOther(path, read.pull));
    const before = read.pull !== null && this.isBefore(thread, read.pull);
    const pull = other || before ? null : read.pull;
    const merged = pull === null && read.pull?.state === "merged" ? read.pull : null;
    // Merged as one commit, its own commits are still not in the other branch. They are no work to send.
    if (merged && !other && here) here = { ...here, commits: 0, toPush: [], more: 0, conflict: false };
    if (pull?.state === "merged" && thread.worktreePath !== null) branches.merged(thread.worktreePath, pull.headSha, rel);
    // A new one after a closed one says the same as before.
    const closed = read.pull?.state === "closed" ? read.pull : null;
    const logins = access.accountsFor(at.repo).map((l) => l.toLowerCase());
    return {
      not: null,
      on: at.repo,
      branch: at.branch,
      base,
      here,
      pull,
      comments: pull === null ? [] : read.comments.map((c) => this.talk(thread, pull, c, logins)),
      earlier: merged && { number: merged.number, url: merged.url, mergedAt: mergeTime(merged) },
      problem,
      inner: [],
      title: closed?.title ?? thread.title,
      text: closed?.text || (this.deps.store.latestOfType(threadId, "assistant_message")?.text ?? "").trim().slice(0, 20_000),
    };
  }

  /** Sends what is committed. */
  async push(threadId: string, rel = "", sure = false): Promise<{ account: string | null } | OwnGoAlong> {
    const own = sure || rel === "" ? [] : ((await this.innerState(this.thread(threadId), rel))?.own ?? []);
    if (own.length > 0) return { own };
    const { account } = await this.deps.work.branches.push(threadId, rel);
    await this.forget(threadId, rel);
    return { account };
  }

  /** Push, then open it. A second click, also after the app stopped in between, finds the first one. `sure` = the user knows of the commits that go along. */
  async open(threadId: string, { title, text, draft, commandId, repo: rel = "", sure = false }: { title: string; text: string; draft: boolean; commandId: string; repo?: string; sure?: boolean }): Promise<{ number: number; existed: boolean } | OwnGoAlong> {
    if (title.trim() === "") throw new AppError("bad_request", "Give the pull request a title.");
    const at = await this.place(threadId, rel);
    const { repo, branch, base } = at;
    const here = await this.state(at, base);
    if (here === null) throw new AppError("conflict", "The folder of this branch is not on this computer any more. Write something in the chat to get it back.");
    if (here.commits === 0) throw new AppError("conflict", here.unsaved > 0 ? "Nothing is committed yet, so there is nothing to send. Ask in the chat to commit the changes first." : `There is nothing in this branch that ${base} doesn't have yet.`);
    if (here.own.length > 0 && !sure) return { own: here.own };
    const { account } = await this.deps.work.branches.push(threadId, rel);
    const made = await this.deps.work.pulls.create(repo, { branch, base, title, text, draft }, commandId, account ?? undefined);
    await this.forget(threadId, rel);
    // It is open all the same.
    await this.link(threadId).catch((err: unknown) => console.error("could not link the pull requests of a chat with each other", err));
    this.deps.look();
    return { number: made.number, existed: made.existed };
  }

  /** The ones of one chat name each other, for whoever reads only one of them. */
  private async link(threadId: string): Promise<void> {
    const mine = (await this.all(threadId)).flatMap(({ rel, view: { pull } }) => (pull?.state === "open" ? [{ rel, pull }] : []));
    if (mine.length < 2) return;
    for (const { rel, pull } of mine) {
      if (!this.deps.work.access.accountsFor(pull).some((l) => l.toLowerCase() === pull.author.toLowerCase())) continue;
      const text = `${pull.text.replace(LINKS, "").trimEnd()}\n\nGoes together with ${mine.filter((m) => m.pull !== pull).map((m) => m.pull.url).join(" and ")}`.trimStart();
      if (text === pull.text) continue;
      await this.deps.work.pulls.reword(pull, text);
      await this.forget(threadId, rel);
    }
  }

  /** Any one of the repo, by its number. */
  async one(threadId: string, rel: string, number: number, soon = false): Promise<OnePull> {
    const ref = await this.others.ref(threadId, rel, number);
    const { pull, comments } = await this[soon ? "readSoon" : "read"](ref, number);
    const logins = this.deps.work.access.accountsFor(ref).map((l) => l.toLowerCase());
    const thread = this.thread(threadId);
    return { pull: pull!, mine: logins.includes(pull!.author.toLowerCase()), comments: comments.map((c) => this.talk(thread, pull!, c, logins)) };
  }

  /** From any branch of the repo, also one a chat is on. */
  async openFrom(threadId: string, rel: string, what: Parameters<AllPulls["make"]>[2]): Promise<{ number: number; existed: boolean } | OwnGoAlong> {
    const made = await this.others.make(threadId, rel, what);
    if ("number" in made) {
      const key = keyOf(await this.others.ref(threadId, rel, made.number), what.branch);
      this.known.delete(key);
      this.reading.delete(key);
      this.deps.team.changes.tell("pulls");
    }
    return made;
  }

  /** `number` = not the one of this chat, here and below. */
  async ready(threadId: string, rel = "", number: number | null = null): Promise<void> {
    await this.deps.work.pulls.ready(await this.current(threadId, rel, false, number));
    await this.forget(threadId, rel, number);
  }

  async rerun(threadId: string, commandId: string, rel = "", number: number | null = null): Promise<void> {
    const pull = await this.current(threadId, rel, false, number);
    const failed = pull.checkList.filter((c) => c.state === "failed" && c.runId !== null);
    const runs = [...new Set((failed.length > 0 ? failed : pull.checkList).map((c) => c.runId).filter((id) => id !== null))];
    if (runs.length === 0) throw new AppError("conflict", "These checks come from another service. Start them again there.");
    for (const id of runs) await this.deps.work.pulls.rerun(pull, id, `${commandId}:${id}`, failed.length === 0);
    await this.forget(threadId, rel, number);
  }

  async reply(threadId: string, { text, to, commandId }: { text: string; /** Null = under the pull request. */ to: string | null; commandId: string }, rel = "", number: number | null = null): Promise<void> {
    const pull = await this.current(threadId, rel, false, number);
    const comment = to === null ? null : await this.comment(pull, to);
    await this.deps.work.pulls.reply(pull, { text, to: comment, commandId });
    // A draft for the same words is no longer needed.
    if (comment) this.draftOf(pull, comment.id).forEach((d) => this.deps.team.decisions.close(d.key, "You answered this yourself meanwhile."));
    await this.forget(threadId, rel, number);
    this.deps.look();
  }

  /** Only from a click. `headSha` = what the user saw. */
  async merge(threadId: string, { style, headSha, commandId }: { style: MergeStyle; headSha: string; commandId: string }, rel = "", number: number | null = null): Promise<void> {
    const pull = await this.current(threadId, rel, true, number);
    await this.deps.work.pulls.merge(pull, { style, headSha, commandId });
    await this.forget(threadId, rel, number);
    this.deps.look();
  }

  // ---------- what Claude does ----------

  /** Claude reads the comment and the code. An answer waits as a draft, here and in the Inbox; nothing is sent. */
  async answer(threadId: string, commentId: string, commandId: string, rel = ""): Promise<void> {
    const { jobs, decisions, agents, rules } = this.deps.team;
    const { thread, path } = await this.place(threadId, rel);
    const pull = await this.current(threadId, rel);
    const comment = await this.comment(pull, commentId);
    if (this.draftOf(pull, commentId).length > 0) return;
    const about = aboutOf(pull, commentId);
    const before = jobs.list(JOB, thread.projectId, about);
    if (before.some((j) => j.status === "running")) return;
    const all = this.known.get(keyOf(pull, pull.branch))?.comments ?? [comment];
    jobs.start<{ from: string }, CommentWork | null>({
      commandId,
      kind: JOB,
      projectId: thread.projectId,
      about,
      asked: { from: comment.author },
      costs: "answer a comment",
      work: async (ask) => {
        const root = path !== null && existsSync(join(path, ".git")) ? path : null;
        const told = rules.forAgents(thread.projectId);
        const speaker: Speaker = { ask, knows: `${agents.snapshot(thread.projectId, "coder").instructions}\n\n${told.text}`.trim(), wish: "", readIn: root, alsoRead: told.readFolders };
        const judged = await judgeComments(speaker, { subject: `${pull.title}\n\n${pull.text}`, messages: [eventOf(comment)], events: all.map(eventOf), diff: await this.deps.work.pulls.diff(pull) });
        if (judged.change) return { state: "change", text: judged.task };
        decisions.open({
          kind: "reply",
          key: `${pullKey(pull)}|reply|page:${commandId}`,
          threadId,
          title: `${comment.author} wrote about ${pull.title}`,
          details: { from: comment.author, message: comment.text.slice(0, 20_000), draft: judged.answer, because: judged.because, url: comment.url, place: `Pull request ${pull.number} in ${pull.name}`, about: pull.title, by: "Claude", to: { kind: "pull", ref: { host: pull.host, owner: pull.owner, name: pull.name, number: pull.number }, comment: { id: comment.id, kind: comment.kind, replyTo: comment.replyTo } } },
        });
        return null;
      },
    });
    for (const old of before) jobs.forget(old.id);
  }

  /** Not worth it: what Claude said about the comment goes away. */
  async leave(threadId: string, commentId: string, rel = ""): Promise<void> {
    const pull = await this.current(threadId, rel);
    for (const j of this.deps.team.jobs.list(JOB, this.thread(threadId).projectId, aboutOf(pull, commentId))) this.deps.team.jobs.forget(j.id);
  }

  /** The comment becomes work in the chat. */
  async change(threadId: string, commentId: string, commandId: string, rel = ""): Promise<void> {
    const { jobs } = this.deps.team;
    const pull = await this.current(threadId, rel);
    const comment = await this.comment(pull, commentId);
    const all = jobs.list(JOB, this.thread(threadId).projectId, aboutOf(pull, commentId));
    const task = (all.findLast((j) => j.status === "done")?.result as CommentWork | null | undefined)?.text;
    await this.tell(threadId, commandId, [
      ...aboutRepo(rel),
      `${comment.author} commented on my pull request ${pull.number}, “${pull.title}”:`,
      quote("comment", `${comment.author}${comment.path ? ` on ${comment.path}, line ${comment.line ?? "?"}` : ""}: ${comment.text}`),
      task ? `Change this: ${task}` : "Change what they ask for, if they are right. If not, change nothing and tell me why.",
      "Do only this, run the tests, and commit. Don't push and don't answer them: I do that.",
    ]);
    for (const j of all) jobs.forget(j.id);
  }

  async fix(threadId: string, task: PullTask, commandId: string, rel = ""): Promise<void> {
    if (task === "commit" || task === "accepted") {
      const folder = this.thread(threadId).worktreePath;
      // What the user accepted is in git's index.
      const isAccepted = folder !== null && existsSync(join(folder, rel, ".git")) && (await git(join(folder, rel), ["diff", "--cached", "--quiet"])).code === 1;
      if (task === "commit") return this.tell(threadId, commandId, [...aboutRepo(rel), `${isAccepted ? "I accepted some of the changes: they are in git's index (`git diff --cached`). Commit exactly these first, as they are, in a commit of their own. Then commit" : "Commit"} everything ${isAccepted ? "else " : ""}you changed in this branch that is not committed yet, with a message that says what changed. Leave out files that don't belong in the repo and tell me which. Don't push: I do that.`]);
      if (!isAccepted) throw new AppError("conflict", "Nothing is accepted any more. Accept what should go into the commit, then ask again.");
      return this.tell(threadId, commandId, [
        ...aboutRepo(rel),
        "Commit exactly what I accepted. It is in git's index: look at it with `git diff --cached`, then run `git commit` with a message that says what it changes.",
        "Put nothing in and take nothing out: no `git add`, no `git commit -a`, no file names after `git commit`, and don't change files first. A file can be accepted only in part; the rest of it stays uncommitted. If a check of the repo refuses the commit, change nothing and tell me what it says. Don't push: I do that.",
      ]);
    }
    const at = await this.place(threadId, rel);
    const { repo, branch, remote } = at;
    const { pulls } = this.deps.work;
    if (task === "checks") {
      const pull = await this.current(threadId, rel);
      const failed = pull.checkList.filter((c) => c.state === "failed");
      if (failed.length === 0) throw new AppError("conflict", "No check fails any more.");
      const logs = await Promise.all([...new Set(failed.map((c) => c.runId).filter((id) => id !== null))].slice(0, 3).map((id) => pulls.failedLog(repo, id)));
      return this.tell(threadId, commandId, [
        ...aboutRepo(rel),
        `A check failed on my pull request ${pull.number}, “${pull.title}”: ${failed.map((c) => c.name).join(", ")}.`,
        "Find out why, fix the cause and not the check, run the same check here, and commit. Don't push: I do that. If the reason is not in this repo or not in this branch, change nothing and say what it is.",
        logs.flat().length > 0 ? logs.flat().map((l) => quote("log", `${l.job}\n${l.log}`)).join("\n") : "GitHub has no log of it: it comes from another service. Run the checks of this repo here to find out.",
      ]);
    }
    const from = task === "main" ? (this.known.get(keyOf(repo, branch))?.pull?.base ?? at.base) : branch;
    const problem = await this.refresh(at, from);
    if (problem !== null) throw new AppError("conflict", problem);
    return this.tell(threadId, commandId, [
      ...aboutRepo(rel),
      task === "main" ? `Bring the newest ${from} into this branch: merge ${remote}/${from}. It is fetched already.` : `Somebody else pushed commits to this branch. Bring them in: merge ${remote}/${from}. It is fetched already.`,
      "Where both changed the same lines, keep what both wanted; read the commits of the other side to know what that is. If that is not possible, stop and ask me.",
      "Then run the tests and commit. Never rebase, never throw away commits, and don't push: I do that.",
    ]);
  }

  /** What others pushed comes into the folder, when nothing here is in the way. Else Claude puts it together. */
  async take(threadId: string, commandId: string, rel = ""): Promise<{ asked: boolean }> {
    const at = await this.place(threadId, rel);
    const here = await this.state(at, at.base);
    if (here === null) throw new AppError("conflict", "The folder of this branch is not on this computer any more. Write something in the chat to get it back.");
    if (here.others.count === 0) return { asked: false };
    if (here.unsaved === 0 && here.toPush.length === 0) {
      const r = await this.deps.runs.alone(at.thread.worktreePath!, async () => git(at.path!, ["merge", "--ff-only", "--end-of-options", `refs/remotes/${at.remote}/${at.branch}`], { timeoutMs: 120_000 }));
      if (r.code !== 0) throw new AppError("conflict", "The new commits could not be brought into the folder of this branch. Ask for it in the chat.");
      this.deps.team.changes.tell("files");
      return { asked: false };
    }
    await this.fix(threadId, "others", commandId, rel);
    return { asked: true };
  }

  /** The branch is merged: its folder goes, unless something in it is nowhere else. The chat stays and gets it back when it goes on. */
  async putAway(threadId: string): Promise<PutAway> {
    const thread = this.thread(threadId);
    const path = thread.worktreePath;
    if (path === null || !existsSync(join(path, ".git"))) return { gone: true };
    // All repos of the chat are in that folder.
    const all = (await this.all(threadId)).filter(({ view: v }) => v.pull !== null || (v.here?.commits ?? 0) > 0);
    if (all.some(({ view }) => view.problem !== null)) throw new AppError("conflict", "GitHub can't be reached, so it is not known if everything is merged. Try again in a minute.");
    const open = all.filter(({ view }) => view.pull?.state !== "merged");
    const many = all.some(({ rel }) => rel !== "");
    if (many && open.length > 0) throw new AppError("conflict", `The work in ${open.map((o) => o.rel || "the repo itself").join(" and ")} is not merged yet, so the folder of this chat stays.`);
    const own = many ? null : await this.current(threadId, "", true);
    if (own && own.state !== "merged") throw new AppError("conflict", "This pull request is not merged, so the folder of its branch stays.");
    const done = await this.deps.runs.alone(path, async (): Promise<PutAway> => {
      const { branches } = this.deps.work;
      const copy = branches.copyAt(path);
      if (copy) {
        if (own) branches.merged(path, own.headSha);
        else for (const { rel, view } of all) branches.merged(path, view.pull!.headSha, rel);
        const left = await branches.lookIn(copy);
        if (isSomething(left)) return { gone: false, files: left.files, commits: left.commits, own: left.own };
      }
      await branches.removeFolder(path);
      return { gone: true };
    });
    this.deps.team.changes.tell("files");
    return done;
  }

  // ---------- the left bar ----------

  /** The automations read it, also when no page is open. */
  noticed(w: PullSummary | WatchedPull): void {
    const { store, team } = this.deps;
    const threads = store.listThreads({}).filter((t) => t.branch === w.branch);
    for (const t of threads) {
      void team
        .placeOf(t.id)
        .then(async (at) => {
          // How a chat stands depends on all of its repos.
          const inner = t.worktreePath !== null && innerHere(t.worktreePath).length > 0;
          if (inner && this.known.has(keyOf(w, w.branch))) return void (await this.get(t.id));
          if (!at || keyOf(at.repo, at.branch) !== keyOf(w, w.branch)) return;
          if (this.isBefore(t, w)) return void (this.deps.store.getThread(t.id)?.badge === "merged" && this.deps.store.setBadge(t.id, null));
          if (w.state !== "open" && (await this.isOther(t.worktreePath, w))) return;
          if (w.state === "merged" && t.worktreePath !== null) this.deps.work.branches.merged(t.worktreePath, w.headSha);
          const place = await this.at(t, "");
          this.mark(t, [{ pull: w, here: typeof place === "string" ? null : await this.state(place, place.base) }]);
        })
        .catch((err: unknown) => console.error("could not mark a chat with its pull request", err));
    }
    const read = this.known.get(keyOf(w, w.branch));
    if (threads.length > 0 && (read?.pull?.updatedAt !== w.updatedAt || read.pull.checks !== w.checks)) {
      this.known.delete(keyOf(w, w.branch));
      team.changes.tell("pulls");
    }
  }

  /** `all` = its own repo and those inside where something was done. */
  private mark(thread: Thread, all: readonly { pull: PullSummary | null; here: BranchState | null }[]): void {
    const now = this.deps.store.getThread(thread.id);
    const merged = all.every((p) => p.pull?.state === "merged");
    if (!now || now.badge === "question" || now.badge === "plan") return;
    // Not before the work that goes on by itself is over.
    if (now.badge === "auto" && !merged) return;
    if (now.badge === "fixing" && ["running", "queued", "waiting"].includes(now.runState)) return;
    const fine = all.every(({ pull, here }) => pull?.state === "merged" || (pull && (here === null || (here.toPush.length === 0 && here.others.count === 0)) && isReady(pull)));
    this.deps.store.setBadge(thread.id, merged ? "merged" : fine ? "ready" : null);
  }

  /** An answer ended: what it did about the pull request shows now. */
  private worked(threadId: string): void {
    const { store, team } = this.deps;
    // The agent may have switched the branch.
    void this.deps.work.branches.follow(threadId).catch((err: unknown) => console.error("could not see which branch the folder is on", err));
    const badge = store.getThread(threadId)?.badge;
    if (badge !== "fixing" && badge !== "ready") return;
    if (badge === "fixing") store.setBadge(threadId, null);
    void this.get(threadId).catch((err: unknown) => console.error("could not look at the pull request after an answer", err));
    team.changes.tell("pulls");
  }

  // ---------- the small parts ----------

  private async tell(threadId: string, commandId: string, words: string[]): Promise<void> {
    const { store, runs, work, team } = this.deps;
    const thread = this.thread(store.agentOf(threadId));
    // These ways of working change no files.
    if (looksOnly(thread.mode)) work.chats.set(thread.id, "auto", thread.agentType);
    await runs.dispatch({ commandId, threadId, text: words.join("\n\n") });
    store.setBadge(thread.id, "fixing");
    team.changes.tell("pulls");
  }

  private talk(thread: Thread, pull: Pull, c: PullComment, logins: readonly string[]): PullTalk {
    const mine = logins.includes(c.author.toLowerCase());
    const [draft] = mine ? [] : this.draftOf(pull, c.id);
    const job = mine || draft ? undefined : this.deps.team.jobs.list(JOB, thread.projectId, aboutOf(pull, c.id), 1).at(-1);
    const work: CommentWork | null = !job ? null : job.status === "running" ? { state: "working", text: "" } : job.status === "failed" ? { state: "failed", text: job.error ?? "Claude could not answer. Try again." } : (job.result as CommentWork | null);
    return { ...c, mine, reply: draft ? this.deps.team.decisions.row(draft.id) : null, work };
  }

  private draftOf(pull: PullSummary, commentId: string) {
    return this.deps.team.decisions.about(pullKey(pull)).filter((d) => d.kind === "reply" && d.details.to.kind === "pull" && d.details.to.comment.id === commentId);
  }

  /** The user wants the newest now. */
  async again(threadId: string, rel: string, number: number | null): Promise<void> {
    // Also from a chat without a branch of its own.
    const there = await this.others.at(threadId, rel);
    if (typeof there !== "string") this.others.forget(there.repo);
    await this.forget(threadId, rel, number);
  }

  /** What is known, also when it is not new. Then GitHub is asked behind it, and the pages hear when something is different. */
  private readSoon(repo: RepoName, what: string | number): Promise<Read> {
    const known = this.known.get(typeof what === "number" ? pullKey({ ...repo, number: what }) : keyOf(repo, what));
    if (!known || Date.now() - known.at > TOO_OLD_MS) return this.read(repo, what);
    if (Date.now() - known.at < (known.pull?.checks === "running" ? FRESH_MS : FRESH_FOR_PAGE_MS)) return Promise.resolve(known);
    const said = ({ pull, comments }: Read) => JSON.stringify([pull, comments]);
    this.read(repo, what).then(
      (next) => said(next) !== said(known) && this.deps.team.changes.tell("pulls"),
      () => {
        // The next look waits for the answer, and says what is wrong.
        known.at = 0;
        this.deps.team.changes.tell("pulls");
      },
    );
    return Promise.resolve(known);
  }

  /** `what` = a branch, or the number of a pull request. */
  private read(repo: RepoName, what: string | number): Promise<Read> {
    const key = typeof what === "number" ? pullKey({ ...repo, number: what }) : keyOf(repo, what);
    const known = this.known.get(key);
    if (known && Date.now() - known.at < FRESH_MS) return Promise.resolve(known);
    const running = this.reading.get(key);
    if (running) return running;
    const { pulls } = this.deps.work;
    const work = (async (): Promise<Read> => {
      const ref = typeof what === "number" ? { host: repo.host, owner: repo.owner, name: repo.name, number: what } : await pulls.ofBranch(repo, what);
      if (ref === null) return { pull: null, comments: [], at: Date.now() };
      const [pull, comments] = await Promise.all([pulls.get(ref), pulls.comments(ref)]);
      return { pull, comments: comments.slice(-MAX_COMMENTS), at: Date.now() };
    })();
    this.reading.set(key, work);
    return work
      .then((read) => {
        // Something was written meanwhile: this answer may be from before.
        if (this.reading.get(key) === work) this.known.set(key, read);
        return read;
      })
      .finally(() => {
        if (this.reading.get(key) === work) this.reading.delete(key);
      });
  }

  private async forget(threadId: string, rel: string, number: number | null = null): Promise<void> {
    if (number !== null) {
      const ref = await this.others.ref(threadId, rel, number);
      this.others.forget(ref);
      this.deps.work.pulls.forgetSaid(ref);
      // It can be the one of a chat too.
      for (const [key, read] of this.known) if (read.pull && pullKey(read.pull) === pullKey(ref)) {
        read.at = 0;
        this.reading.delete(key);
      }
    }
    const at = await this.at(this.thread(threadId), rel);
    if (typeof at !== "string") {
      this.others.forget(at.repo);
      const key = keyOf(at.repo, at.branch);
      const known = this.known.get(key);
      if (known) known.at = 0;
      if (known?.pull) this.deps.work.pulls.forgetSaid(known.pull);
      this.reading.delete(key);
    }
    this.deps.team.changes.tell("pulls");
  }

  private async current(threadId: string, rel: string, over = false, number: number | null = null): Promise<Pull> {
    if (number !== null) {
      const { pull } = await this.read(await this.others.ref(threadId, rel, number), number);
      if (pull!.state !== "open" && !over) throw new AppError("conflict", `This pull request was ${pull!.state} meanwhile.`);
      return pull!;
    }
    const { thread, repo, branch } = await this.place(threadId, rel);
    const { pull } = await this.read(repo, branch);
    if (pull === null || this.isBefore(thread, pull)) throw new AppError("conflict", "This branch has no pull request. Reload the page to see how it is now.");
    if (pull.state !== "open" && !over) throw new AppError("conflict", `This pull request was ${pull.state} meanwhile.`);
    return pull;
  }

  private async comment(pull: Pull, id: string): Promise<PullComment> {
    const all = await this.deps.work.pulls.comments(pull);
    const found = all.find((c) => c.id === id);
    if (!found) throw new AppError("conflict", "This comment was deleted meanwhile.");
    return found;
  }

  private thread(threadId: string): Thread {
    const thread = this.deps.store.getThread(threadId);
    if (!thread || thread.deletedAt !== null) throw threadNotFound();
    return thread;
  }
  private async place(threadId: string, rel: string): Promise<Place> {
    const at = await this.at(this.thread(threadId), rel);
    if (typeof at === "string") throw new AppError("conflict", rel === "" ? "This chat has no branch on GitHub." : at);
    return at;
  }
  /** Words = why there is none, for the user. */
  private async at(thread: Thread, rel: string): Promise<Place | string> {
    const { branches } = this.deps.work;
    const path = thread.worktreePath;
    if (rel === "") {
      const at = await this.deps.team.placeOf(thread.id);
      if (!at) return "This repo is not on GitHub, so it has no pull requests.";
      return { thread, rel, path, ...at, base: (path === null ? null : (branches.copyAt(path)?.baseBranch ?? null)) ?? thread.baseRef ?? "main", remote: (await (path !== null && thread.workspaceKind === "existing" ? branches.remoteAt(path) : branches.remoteName(thread.projectId))) ?? "origin", start: null };
    }
    const at = path === null ? null : await branches.innerPlace(path, rel);
    if (at === null) return "This repo is no longer in the chat's folder. Reload the page to see how it is now.";
    if (at.repo === null) return `${rel} is not on GitHub, so it has no pull requests.`;
    if (at.branch === null) return `${rel} is on no branch, so there is nothing to make a pull request from yet. Ask in the chat to put the work there on a branch.`;
    if (at.branch === at.base) return `${rel} is on ${at.base}, so there is nothing to make a pull request from yet. Ask in the chat to put the work there on a branch.`;
    return { thread, rel, path: at.path, repo: at.repo, branch: at.branch, base: at.base, remote: at.remote, start: at.start, isNew: at.isNew };
  }
  private refresh({ thread, rel, path, branch, base }: Place, other: string): Promise<string | null> {
    return rel === "" ? this.deps.work.branches.refresh(thread.projectId) : this.deps.work.branches.refreshInner(path!, [branch, base, other]);
  }
  private async has(path: string, sha: string): Promise<boolean> {
    return /^[0-9a-f]{40,64}$/.test(sha) && (await git(path, ["cat-file", "-e", `${sha}^{commit}`])).code === 0;
  }

  /** Merged before there was this chat, so it says nothing about it: branches are used again. */
  private isBefore(thread: Thread, pull: PullSummary): boolean {
    return pull.state === "merged" && Date.parse(mergeTime(pull)) < Date.parse(thread.createdAt) && !this.deps.isAbout(thread.id, pullKey(pull));
  }

  /** The one GitHub knows is over, and the branch has work that was not in it. */
  private async isOther(path: string | null, pull: PullSummary): Promise<boolean> {
    if (path === null || !existsSync(join(path, ".git"))) return false;
    if (!(await this.has(path, pull.headSha))) return (await git(path, ["rev-list", "--count", "HEAD", "--not", "--remotes"])).stdout.trim() !== "0";
    return (await git(path, ["merge-base", "--is-ancestor", "HEAD", pull.headSha])).code === 1;
  }

  /** Also where there can be no pull request: work is work. */
  private async innerState(thread: Thread, rel: string): Promise<BranchState | null> {
    const at = rel === "" || thread.worktreePath === null ? null : await this.deps.work.branches.innerPlace(thread.worktreePath, rel);
    return at && this.state({ ...at, thread, rel, branch: at.branch ?? "" }, at.base);
  }

  private async state({ thread, rel, path, branch, remote, start, isNew }: Omit<Place, "repo" | "base">, base: string): Promise<BranchState | null> {
    if (path === null || !existsSync(join(path, ".git"))) return null;
    const run = (args: string[]) => git(path, args, { timeoutMs: 30_000 });
    const lines = async (args: string[]) => {
      const r = await run(args);
      return r.code === 0 ? r.stdout.split("\n").filter(Boolean) : [];
    };
    const there = `refs/remotes/${remote}/${branch}`;
    const inside = partsIn(rel, innerHere(thread.worktreePath!));
    const into = (await run(["rev-parse", "--verify", "-q", `refs/remotes/${remote}/${base}`])).stdout.trim() || (await run(["rev-parse", "--verify", "-q", `refs/heads/${base}`])).stdout.trim();
    const pushed = (await run(["rev-parse", "--verify", "-q", there])).stdout.trim();
    const head = (await run(["rev-parse", "HEAD"])).stdout.trim();
    // Left as the user had it: what they did there before is no work of this chat.
    const still = rel !== "" && pushed === "" && (start === null ? (await lines(["rev-list", "-n", "1", "HEAD", "--not", "--remotes"])).length === 0 : isNew === true && head === start);
    const [dirty, commits, toPush, others, own] = await Promise.all([
      run(["status", "--porcelain", "-z", ...(inside.length === 0 ? [] : ["--", ".", ...without(inside)])]),
      still ? [] : lines(["rev-list", "HEAD", ...(into ? ["--not", into] : [])]),
      still ? [] : lines(["log", "--format=%s", "HEAD", "--not", ...(pushed ? [pushed] : []), ...(into ? [into] : []), "--"]),
      pushed ? lines(["log", "--format=%an", `HEAD..${pushed}`, "--"]) : [],
      still || start === null ? [] : lines(["log", "--format=%s", start, "--not", `--remotes=${remote}`, "--"]),
    ]);
    return { commits: commits.length, toPush: toPush.slice(0, SHOWN), more: Math.max(0, toPush.length - SHOWN), unsaved: dirty.stdout.split("\0").filter(Boolean).length, others: { count: others.length, by: [...new Set(others)] }, conflict: into !== "" && commits.length > 0 && (await this.conflict(path, head, into)), own };
  }

  /** Would git stop at the same lines? Asked once for each two commits; changes no file. */
  private async conflict(path: string, head: string, into: string): Promise<boolean> {
    const key = `${head} ${into}`;
    const known = this.conflicts.get(key);
    if (known !== undefined) return known;
    // 1 = conflict; anything else is a git that can't tell.
    const found = (await git(path, ["merge-tree", "--write-tree", "--name-only", head, into], { timeoutMs: 30_000 })).code === 1;
    if (this.conflicts.size > 500) this.conflicts.clear();
    this.conflicts.set(key, found);
    return found;
  }
}

/** What `link` wrote at the end before. */
const LINKS = /\s*Goes together with https:\/\/\S+( and https:\/\/\S+)*\s*$/;
const mergeTime = (p: PullSummary): string => p.mergedAt ?? p.updatedAt;
const keyOf = (r: RepoName, branch: string) => `${r.host}/${r.owner}/${r.name}`.toLowerCase() + `:${branch}`;
/** The first words for Claude. */
const aboutRepo = (rel: string) => (rel === "" ? [] : [`This is about the repo in the folder ${rel}, which is a repo of its own: do all of it in there.`]);
const aboutOf = (pull: PullSummary, commentId: string) => `${pullKey(pull)}|${commentId}`;
const eventOf = (c: PullComment): WatchEvent => ({ key: c.id, subject: "", kind: "comment", who: c.author, text: c.text, data: { bot: c.bot, trusted: c.trusted, url: c.url, comment: { id: c.id, kind: c.kind, replyTo: c.replyTo, path: c.path, line: c.line } }, old: false, at: c.at, seenAt: c.at });
