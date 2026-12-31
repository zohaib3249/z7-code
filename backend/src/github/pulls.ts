import type { DatabaseSync } from "node:sqlite";
import type { RepoName } from "../../../shared/work.ts";
import type { GitAccess } from "../git/access.ts";
import { AppError } from "../lib/errors.ts";
import { GitHubError, problemOf, signedOut } from "./api.ts";
import type { GitHub } from "./github.ts";
import { type CommitNodes, commitsOf, FIND_QUERY, type FoundList, LOOK_QUERY, mayWrite, MINE_QUERY, NAMED_QUERY, nextOf, OLDER_QUERY, OPEN_QUERY, openOf, READY_QUERY, STORY_QUERY, storyOf, TALKS_QUERY, TOO_BIG, pullOf, summaryOf, talkOf, type TalkNode, type Look, type Node, type OpenList, type StoryNode } from "./pullQuery.ts";
import type { LineWords, MergeStyle, NewPull, Pull, PullComment, PullRef, PullStory, PullSummary, Push, ReviewDraft, Talk } from "./pullTypes.ts";

export interface PullsDeps {
  db: DatabaseSync;
  github: GitHub;
  access: Pick<GitAccess, "accountsFor">;
}
interface Account {
  host: string;
  login: string;
}
type Json = Record<string, unknown>;

const PULLS = ({ owner, name }: RepoName) => `repos/${enc(owner)}/${enc(name)}/pulls`;
const ISSUES = ({ owner, name }: RepoName) => `repos/${enc(owner)}/${enc(name)}/issues`;
const enc = encodeURIComponent;
const MAX_LOG = 12_000;
/** So long what was said there counts as new for a page. */
const SAID_MS = 45_000;
const KEPT_SAID = 50;
/** For GitHub a merged one is closed too. */
const IS = { open: "is:open", merged: "is:merged", closed: "is:closed is:unmerged" } as const;
/** An open one as a list shows it. */
export type OpenSummary = PullSummary & { base: string; fork: boolean };
export interface OpenPage {
  pulls: OpenSummary[];
  /** Where the next page begins. Null = this was the last. */
  next: string | null;
}

/**
 * Pull requests on GitHub, through `gh`. Reading is free; everything that writes takes the `commandId` of the click
 * and does it once, also when the click comes again or the app stopped in the middle.
 */
export class Pulls {
  private readonly deps: PullsDeps;
  private readonly running = new Map<string, Promise<unknown>>();
  /** What was said in each, as it was read last. */
  private readonly said = new Map<string, { at: number; all: Promise<PullComment[]> }>();

  constructor(deps: PullsDeps) {
    this.deps = deps;
  }

  /** What this account has open, what waits for its review, where else it is in the talk, and what it merged since `mergedSince`. */
  async mine(account: Account, mergedSince: string): Promise<{ own: PullSummary[]; toReview: PullSummary[]; involved: PullSummary[]; merged: PullSummary[] }> {
    const q = (rest: string) => `is:pr archived:false sort:updated-desc ${rest}`;
    const data = await this.graph<Record<"own" | "toReview" | "involved" | "merged", { nodes: Node[] }>>(account, MINE_QUERY, {
      own: q(`is:open author:${account.login}`),
      review: q(`is:open review-requested:${account.login}`),
      involved: q(`is:open involves:${account.login} -author:${account.login} -review-requested:${account.login}`),
      merged: q(`is:merged author:${account.login} merged:>=${mergedSince.slice(0, 19)}Z`),
    });
    const list = (part: { nodes: Node[] }) => part.nodes.filter((n) => n?.number !== undefined).map((n) => summaryOf(account.host, n));
    return { own: list(data.own), toReview: list(data.toReview), involved: list(data.involved), merged: list(data.merged) };
  }

  /** Where else this account is named or takes part since then: issues, discussions, and pull requests that name it, also closed ones. */
  async talks(account: Account, since: string): Promise<Talk[]> {
    const q = (rest: string) => `${rest} updated:>=${since.slice(0, 19)}Z sort:updated-desc`;
    const of = (part: { nodes: (TalkNode | null)[] }) => part.nodes.filter((n): n is TalkNode => n?.number !== undefined).map((n) => talkOf(account.host, n));
    const [{ issues, pulls }, talks] = await Promise.all([
      this.graph<Record<"issues" | "pulls", { nodes: TalkNode[] }>>(account, NAMED_QUERY, { issues: q(`is:issue archived:false involves:${account.login}`), pulls: q(`is:pr archived:false mentions:${account.login}`) }),
      this.graph<{ talks: { nodes: TalkNode[] } }>(account, TALKS_QUERY, { talks: q(`mentions:${account.login}`) }).then(
        (d) => of(d.talks),
        (err: unknown) => {
          if (err instanceof GitHubError && err.kind !== "network" && err.kind !== "limit") return [];
          throw err;
        },
      ),
    ]);
    return [...of(issues), ...of(pulls), ...talks];
  }

  get(ref: PullRef): Promise<Pull> {
    return this.each(ref, (a) => this.look(a, ref));
  }

  /** The open pull request of a branch in the repo itself, newest first. */
  async findOpen(repo: RepoName, branch: string): Promise<PullRef | null> {
    const [found] = await this.each(repo, (a) => this.api<{ number: number }[]>(a, `${PULLS(repo)}?state=open&per_page=1&head=${enc(`${repo.owner}:${branch}`)}`));
    return found ? { host: repo.host, owner: repo.owner, name: repo.name, number: found.number } : null;
  }

  /** The one that belongs to a branch of the repo itself: the open one, else the newest that is over. */
  async ofBranch(repo: RepoName, branch: string): Promise<PullRef | null> {
    const all = await this.each(repo, (a) => this.api<{ number: number; state: string }[]>(a, `${PULLS(repo)}?state=all&sort=created&direction=desc&per_page=20&head=${enc(`${repo.owner}:${branch}`)}`));
    const found = all.find((p) => p.state === "open") ?? all[0];
    return found ? { host: repo.host, owner: repo.owner, name: repo.name, number: found.number } : null;
  }

  /** Those in this state, the last changed first, and if this account may push there. `after` = `next` of the page before. */
  listOf(repo: RepoName, state: PullSummary["state"], after: string | null = null): Promise<OpenPage & { total: number; mayPush: boolean }> {
    return this.each(repo, async (a) => {
      const { repository: r } = await this.graph<OpenList>(a, OPEN_QUERY, { owner: repo.owner, name: repo.name, states: [state.toUpperCase()], after });
      if (!r) throw new GitHubError("gone", `GitHub does not show ${repo.owner}/${repo.name} to ${a.login}. It was removed, or the account has no access.`);
      return { pulls: r.pullRequests.nodes.map((n) => openOf(repo.host, n)), next: nextOf(r.pullRequests.pageInfo), total: r.pullRequests.totalCount, mayPush: mayWrite(r.viewerPermission) };
    });
  }

  /** Those in this state with these words in the title; one word also finds a branch that begins so, an author and a number. */
  async find(repo: RepoName, state: PullSummary["state"], words: string, after: string | null = null): Promise<OpenPage> {
    // In quotes, so nothing that is typed becomes an order to look elsewhere.
    const all = words.replace(/["\\]/g, " ").split(/\s+/).filter(Boolean);
    if (all.length === 0) return { pulls: [], next: null };
    const [word] = all;
    const looks = [`${all.map((w) => `"${w}"`).join(" ")} in:title`, ...(all.length > 1 ? [] : [...(/^[\w./-]+$/.test(word!) ? [`head:${word}`] : []), ...(/^[\w-]+$/.test(word!) ? [`author:${word}`] : [])])];
    // Each look has its own next page.
    const places = after === null ? looks.map(() => "") : placesOf(after, looks.length);
    const byNumber = after === null && all.length === 1 && /^\d{1,9}$/.test(word!) ? this.get({ host: repo.host, owner: repo.owner, name: repo.name, number: Number(word) }).catch(ifNone(null)) : null;
    const read = this.each(repo, (a) =>
      Promise.all(
        looks.map(async (look, i): Promise<OpenPage> => {
          const at = places[i];
          if (at === null) return { pulls: [], next: null };
          const asked = this.graph<FoundList>(a, FIND_QUERY, { owner: repo.owner, name: repo.name, q: `repo:${repo.owner}/${repo.name} is:pr ${IS[state]} sort:updated-desc ${look}`, after: at || null });
          // Nobody has that name: GitHub calls it a mistake.
          const got = await (i === 0 ? asked : asked.catch(ifNone(null)));
          return got === null ? { pulls: [], next: null } : { pulls: got.search.nodes.filter((n) => n?.number !== undefined).map((n) => openOf(repo.host, n)), next: nextOf(got.search.pageInfo) };
        }),
      ),
    );
    const [pages, exact] = await Promise.all([read, byNumber]);
    const found = new Map<number, OpenSummary>();
    if (exact?.state === state) {
      const { text: _, nodeId: _id, checkList: _all, styles: _ways, mayMerge: _may, ...one } = exact;
      found.set(one.number, one);
    }
    for (const p of pages.flatMap((x) => x.pulls).sort((x, y) => y.updatedAt.localeCompare(x.updatedAt))) if (!found.has(p.number)) found.set(p.number, p);
    return { pulls: [...found.values()], next: pages.some((p) => p.next !== null) ? JSON.stringify(pages.map((p) => p.next)) : null };
  }

  /** Its commits, and when they were replaced by others. */
  story(ref: PullRef): Promise<PullStory> {
    return this.each(ref, async (a) => {
      const data = await this.graph<{ repository: { pullRequest: StoryNode | null } | null }>(a, STORY_QUERY, { owner: ref.owner, name: ref.name, number: ref.number });
      if (!data.repository?.pullRequest) throw new GitHubError("gone", "This pull request is not on GitHub any more.");
      return storyOf(data.repository.pullRequest);
    });
  }

  /** A hundred commits before those of the story. `before` = its `older`. */
  olderCommits(ref: PullRef, before: string): Promise<Pick<PullStory, "commits" | "older">> {
    return this.each(ref, async (a) => {
      const data = await this.graph<{ repository: { pullRequest: { commits: CommitNodes } | null } | null }>(a, OLDER_QUERY, { owner: ref.owner, name: ref.name, number: ref.number, before });
      if (!data.repository?.pullRequest) throw new GitHubError("gone", "This pull request is not on GitHub any more.");
      return commitsOf(data.repository.pullRequest.commits);
    });
  }

  /** What was sent to a branch, oldest first: the newest hundred times. Null = GitHub does not say it here. */
  async pushes(repo: RepoName, branch: string): Promise<Push[] | null> {
    try {
      const all = await this.each(repo, (a) => this.api<Json[]>(a, `repos/${enc(repo.owner)}/${enc(repo.name)}/activity?ref=${enc(`refs/heads/${branch}`)}&per_page=100`));
      if (!Array.isArray(all)) return null;
      return all
        .filter((p) => ["push", "force_push", "branch_creation"].includes(str(p.activity_type)) && str(p.ref) === `refs/heads/${branch}`)
        .map((p) => ({ at: str(p.timestamp), by: str((p.actor as Json | null)?.login) || null, before: /^0*$/.test(str(p.before)) ? null : str(p.before), after: str(p.after), forced: p.activity_type === "force_push" }))
        .sort((x, y) => x.at.localeCompare(y.at));
    } catch (err) {
      // An older GitHub of a company doesn't know the question.
      if (err instanceof GitHubError && ["gone", "refused"].includes(err.kind)) return null;
      throw err;
    }
  }

  /** The newest merged ones of the user's own accounts in this repo. */
  lastMerged(repo: RepoName, count = 15): Promise<Pick<PullSummary, "number" | "title">[]> {
    return this.each(repo, async (a) => {
      const mine = this.deps.access.accountsFor(repo);
      const closed = await this.api<Json[]>(a, `${PULLS(repo)}?state=closed&sort=updated&direction=desc&per_page=100`);
      return closed.filter((p) => p.merged_at && mine.some((m) => same(m, str((p.user as Json | null)?.login)))).slice(0, count).map((p) => ({ number: Number(p.number), title: str(p.title) }));
    });
  }

  /** Oldest first. `since` = only what is new or changed from then on. */
  comments(ref: PullRef, since: string | null = null): Promise<PullComment[]> {
    const from = since === null ? "" : `&since=${enc(since)}`;
    const work = this.each(ref, async (a) => {
      const [talk, lines, reviews] = await Promise.all([this.pages(a, `${ISSUES(ref)}/${ref.number}/comments?per_page=100${from}`), this.pages(a, `${PULLS(ref)}/${ref.number}/comments?per_page=100${from}`), this.pages(a, `${PULLS(ref)}/${ref.number}/reviews?per_page=100`)]);
      const out = [...talk.map((c) => commentOf("talk", c)), ...lines.map((c) => commentOf("line", c)), ...reviews.filter((r) => r.state !== "PENDING").map((c) => commentOf("review", c))];
      return out.filter((c) => (c.text !== "" || (c.verdict !== null && c.verdict !== "comment")) && (since === null || c.updatedAt >= since)).sort((x, y) => x.at.localeCompare(y.at));
    });
    const key = saidKey(ref);
    if (since === null) {
      const now = { at: Date.now(), all: work };
      this.said.delete(key);
      this.said.set(key, now);
      if (this.said.size > KEPT_SAID) this.said.delete(this.said.keys().next().value!);
      work.catch(() => this.said.get(key) === now && this.said.delete(key));
      return work;
    }
    const known = this.said.get(key);
    if (!known) return work;
    // Something the pages were not told yet.
    return work.then(async (news) => {
      const had = new Set((await known.all.catch(() => [])).map((c) => `${c.id} ${c.updatedAt}`));
      if (this.said.get(key) === known && news.some((c) => !had.has(`${c.id} ${c.updatedAt}`))) this.said.delete(key);
      return news;
    });
  }
  /** For a page: as it was read within the last moments. What the user writes shows at once all the same. */
  commentsSoon(ref: PullRef): Promise<PullComment[]> {
    const known = this.said.get(saidKey(ref));
    return known && Date.now() - known.at < SAID_MS ? known.all : this.comments(ref);
  }
  /** The next look asks GitHub. Without one: for all of them. */
  forgetSaid(ref?: PullRef): void {
    if (ref) this.said.delete(saidKey(ref));
    else this.said.clear();
  }
  private async writing<T>(ref: PullRef, work: () => Promise<T>): Promise<T> {
    this.forgetSaid(ref);
    try {
      return await work();
    } finally {
      // Read while it was on its way: maybe without it.
      this.forgetSaid(ref);
    }
  }

  /** The changes, as Git writes them. */
  diff(ref: PullRef): Promise<string> {
    return this.each(ref, async (a) => {
      try {
        return await this.text(a, ["-H", "Accept: application/vnd.github.diff", `${PULLS(ref)}/${ref.number}`]);
      } catch (err) {
        // More than 300 files or 20,000 lines are refused as one text. File by file it works.
        if (!(err instanceof GitHubError) || !/HTTP 406|too_large|exceeded the maximum/i.test(err.said)) throw err;
        return (await this.pages(a, `${PULLS(ref)}/${ref.number}/files?per_page=100`)).map(patchOf).join("");
      }
    });
  }

  /** A file as it is at a commit, also one of a fork. */
  fileText(ref: PullRef, sha: string, path: string): Promise<string> {
    return this.each(ref, (a) => this.text(a, ["-H", "Accept: application/vnd.github.raw+json", `repos/${enc(ref.owner)}/${enc(ref.name)}/contents/${path.split("/").map(enc).join("/")}?ref=${enc(sha)}`]));
  }

  /** The end of what each failed job of a run wrote. */
  failedLog(repo: RepoName, runId: number): Promise<{ job: string; log: string }[]> {
    const actions = `repos/${enc(repo.owner)}/${enc(repo.name)}/actions`;
    return this.each(repo, async (a) => {
      const { jobs } = await this.api<{ jobs: { id: number; name: string; conclusion: string | null }[] }>(a, `${actions}/runs/${runId}/jobs?filter=latest&per_page=100`);
      const failed = jobs.filter((j) => ["failure", "timed_out", "startup_failure"].includes(j.conclusion ?? "")).slice(0, 5);
      return Promise.all(
        failed.map(async (j) => {
          try {
            return { job: j.name, log: tail(await this.text(a, [`${actions}/jobs/${j.id}/logs`])) };
          } catch (err) {
            if (err instanceof GitHubError && err.kind === "gone") return { job: j.name, log: "GitHub no longer has the log of this job." };
            throw err;
          }
        }),
      );
    });
  }

  /** Under the pull request, or in the thread of a comment on a line. */
  async reply(ref: PullRef, { text, to, commandId }: { text: string; to: Pick<PullComment, "id" | "kind" | "replyTo"> | null; commandId: string }): Promise<PullComment> {
    const body = checked(text, "Write something first.");
    const line = to?.kind === "line" ? (to.replyTo ?? to.id).split(":")[1]! : null;
    return this.writing(ref, () => this.each(ref, (a) =>
      this.once(
        commandId,
        `comment on ${ref.owner}/${ref.name} ${ref.number}`,
        async () => commentOf(line ? "line" : "talk", await this.write<Json>(a, "POST", line ? `${PULLS(ref)}/${ref.number}/comments/${line}/replies` : `${ISSUES(ref)}/${ref.number}/comments`, { body })),
        async (since) => (await this.comments(ref, since)).find((c) => same(c.author, a.login) && c.text.trim() === body.trim()) ?? null,
      ),
    ));
  }

  review(ref: PullRef, { verdict, text, comments, headSha, commandId }: ReviewDraft & { /** What was read; comments belong to it. */ headSha: string; commandId: string }): Promise<{ url: string }> {
    const event = { approve: "APPROVE", changes: "REQUEST_CHANGES", comment: "COMMENT" }[verdict];
    const body = text.trim() || (verdict === "approve" ? "" : comments.length > 0 ? "Please see the comments." : "");
    return this.writing(ref, () => this.each(ref, (a) =>
      this.once(
        commandId,
        `review of ${ref.owner}/${ref.name} ${ref.number}`,
        async () => {
          try {
            const r = await this.write<{ html_url: string }>(a, "POST", `${PULLS(ref)}/${ref.number}/reviews`, { event, body, commit_id: headSha, comments: comments.map(lineBody) });
            return { url: r.html_url };
          } catch (err) {
            throw said(err, [
              [/your own pull request/i, "GitHub doesn't let you approve or ask for changes on your own pull request."],
              [/must be part of the diff|line could not be resolved|pull_request_review_thread|path is invalid/i, "A comment is on a line that is not in the changes any more. Nothing was sent. Look at the newest changes, then send again."],
            ]);
          }
        },
        async (since) => {
          const mine = (await this.pages(a, `${PULLS(ref)}/${ref.number}/reviews?per_page=100`)).find((r) => same(str((r.user as Json | null)?.login), a.login) && str(r.submitted_at) >= since && r.state === { APPROVE: "APPROVED", REQUEST_CHANGES: "CHANGES_REQUESTED", COMMENT: "COMMENTED" }[event] && str(r.body).trim() === body.trim());
          return mine ? { url: str(mine.html_url) } : null;
        },
      ),
    ));
  }

  /** One comment on a line, at once and without a review around it. */
  say(ref: PullRef, { comment, headSha, commandId }: { comment: LineWords; headSha: string; commandId: string }): Promise<PullComment> {
    checked(comment.text, "Write something first.");
    return this.writing(ref, () => this.each(ref, (a) =>
      this.once(
        commandId,
        `comment on a line of ${ref.owner}/${ref.name} ${ref.number}`,
        async () => {
          try {
            return commentOf("line", await this.write<Json>(a, "POST", `${PULLS(ref)}/${ref.number}/comments`, { ...lineBody(comment), commit_id: headSha }));
          } catch (err) {
            throw said(err, [[/must be part of the diff|line could not be resolved|pull_request_review_thread|path is invalid/i, "This line is not in the changes any more. Nothing was sent. Look at the newest changes, then send again."]]);
          }
        },
        async (since) => (await this.comments(ref, since)).find((c) => c.kind === "line" && same(c.author, a.login) && c.path === comment.path && c.text.trim() === comment.text.trim()) ?? null,
      ),
    ));
  }

  /** This click arrived already. */
  wrote(commandId: string): boolean {
    return this.deps.db.prepare("SELECT 1 FROM github_writes WHERE command_id = ? AND result_json IS NOT NULL").get(commandId) !== undefined;
  }

  /** Only the parts that failed, or `all`. */
  rerun(repo: RepoName, runId: number, commandId: string, all = false): Promise<Record<string, never>> {
    return this.each(repo, (a) =>
      this.once(commandId, `run ${runId} again`, async () => {
        try {
          await this.write(a, "POST", `repos/${enc(repo.owner)}/${enc(repo.name)}/actions/runs/${runId}/${all ? "rerun" : "rerun-failed-jobs"}`, {});
        } catch (err) {
          throw said(err, [
            [/already running|in progress/i, "It is running already."],
            [/created over a month ago|unable to retry/i, "This check is too old to run again. Push a new commit instead."],
          ]);
        }
        return {};
      }),
    );
  }

  /** `existed` = the branch had an open one already; that one is given back. */
  async create(repo: RepoName, { branch, base, title, text, draft }: NewPull, commandId: string, account?: string): Promise<PullRef & { existed: boolean }> {
    checked(title, "Give the pull request a title.");
    const at = (number: number, existed: boolean) => ({ host: repo.host, owner: repo.owner, name: repo.name, number, existed });
    const make = async (a: Account) => {
      try {
        return at((await this.write<{ number: number }>(a, "POST", PULLS(repo), { head: branch, base, title: title.trim(), body: text, draft })).number, false);
      } catch (err) {
        if (err instanceof GitHubError && /already exists/i.test(err.said)) {
          const open = await this.findOpen(repo, branch);
          if (open) return at(open.number, true);
        }
        throw said(err, [
          [/No commits between/i, `There is nothing in this branch that ${base} doesn't have yet.`],
          [/draft pull requests are not supported/i, "This repo doesn't have draft pull requests. Open a normal one."],
          [/"?field"?:\s*"?head|head.*invalid/i, "The branch is not on GitHub yet. Push it first."],
          [/"?field"?:\s*"?base|base.*invalid/i, `The branch ${base} is not on GitHub.`],
        ]);
      }
    };
    const recover = async () => {
      const open = await this.findOpen(repo, branch);
      return open ? at(open.number, false) : null;
    };
    if (account !== undefined) return this.once(commandId, `pull request for ${branch}`, () => make({ host: repo.host, login: account }), recover);
    return this.each(repo, (a) => this.once(commandId, `pull request for ${branch}`, () => make(a), recover));
  }

  /** Puts another text in the place of its own. Twice is fine. */
  async reword(ref: PullRef, text: string): Promise<void> {
    await this.each(ref, (a) => this.write(a, "PATCH", `${PULLS(ref)}/${ref.number}`, { body: text }));
  }

  /** No draft any more: others are asked to look at it. */
  ready(pull: Pull): Promise<void> {
    return this.each(pull, async (a) => {
      try {
        await this.graph(a, READY_QUERY, { id: pull.nodeId });
      } catch (err) {
        if (!(await this.look(a, pull)).draft) return;
        throw said(err, [[/HTTP 40[35]|not authorized|resource not accessible|permission/i, `${a.login} may not change this pull request.`]]);
      }
    });
  }

  /** Only ever from a click of the user. `headSha` = what the user saw: something pushed since then is not merged unseen. */
  merge(ref: PullRef, { style, headSha, commandId }: { style: MergeStyle; headSha: string; commandId: string }): Promise<{ sha: string | null }> {
    return this.each(ref, (a) =>
      this.once(
        commandId,
        `merge of ${ref.owner}/${ref.name} ${ref.number}`,
        async () => {
          try {
            return { sha: (await this.write<{ sha?: string }>(a, "PUT", `${PULLS(ref)}/${ref.number}/merge`, { sha: headSha, merge_method: style })).sha ?? null };
          } catch (err) {
            if (!(err instanceof GitHubError) || err.kind === "network" || err.kind === "signed-out") throw err;
            const now = await this.look(a, ref).catch(() => null);
            if (now?.state === "merged") return { sha: null };
            if (now?.state === "closed") throw new GitHubError("refused", "This pull request was closed on GitHub meanwhile.");
            if ((now && now.headSha !== headSha) || /head branch was modified|HTTP 409/i.test(err.said)) throw new GitHubError("refused", "Something new was pushed since you looked. Look at the changes again, then merge.");
            if (now?.draft) throw new GitHubError("refused", "This is still a draft. Mark it as ready first.");
            if (now?.mergeable === "conflict") throw new GitHubError("refused", `It changes the same lines as ${now.base}. Bring ${now.base} into the branch first.`);
            if (now?.mergeable === "behind") throw new GitHubError("refused", `The branch needs the newest ${now.base} first.`);
            throw said(err, [
              [/(merge commits|squash merges?|rebase merges?) (are|is) not allowed/i, "The repo doesn't allow this way of merging. Pick another one."],
              [/review is required|approving review/i, "Somebody has to approve it first. The repo asks for that."],
              [/status check/i, "A check that the repo needs is not finished or failed."],
              [/HTTP 40[35]|not (mergeable|authorized)|resource not accessible/i, now && !now.mayMerge ? `${a.login} may not merge in this repo.` : "The rules of the repo don't allow this merge yet. Open it on GitHub to see what is missing."],
            ]);
          }
        },
        async () => ((await this.look(a, ref)).state === "merged" ? { sha: null } : null),
      ),
    );
  }

  /** A write that was started and never came back: `done` looks if GitHub has it all the same. */
  private once<T>(commandId: string, what: string, run: () => Promise<T>, done: (since: string) => Promise<T | null> = async () => null): Promise<T> {
    const now = this.running.get(commandId);
    if (now) return now as Promise<T>;
    const { db } = this.deps;
    const work = (async (): Promise<T> => {
      const row = db.prepare("SELECT result_json, at FROM github_writes WHERE command_id = ?").get(commandId) as { result_json: string | null; at: string } | undefined;
      if (row?.result_json) return JSON.parse(row.result_json) as T;
      let result: T | null = null;
      // A minute of room: the clock here and there may differ.
      if (row) result = await done(new Date(Date.parse(row.at) - 60_000).toISOString());
      else db.prepare("INSERT INTO github_writes (command_id, what, at) VALUES (?, ?, ?)").run(commandId, what, new Date().toISOString());
      try {
        result ??= await run();
      } catch (err) {
        // GitHub said no: nothing was written, so the next try starts fresh. After a broken line we can't know.
        if (!(err instanceof GitHubError) || !["network", "other"].includes(err.kind)) db.prepare("DELETE FROM github_writes WHERE command_id = ?").run(commandId);
        throw err;
      }
      db.prepare("UPDATE github_writes SET result_json = ? WHERE command_id = ?").run(JSON.stringify(result), commandId);
      return result;
    })().finally(() => this.running.delete(commandId));
    this.running.set(commandId, work);
    return work;
  }

  private async look(a: Account, ref: PullRef): Promise<Pull> {
    const data = await this.graph<Look>(a, LOOK_QUERY, { owner: ref.owner, name: ref.name, number: ref.number });
    if (!data.repository?.pullRequest) throw new GitHubError("gone", "This pull request is not on GitHub any more.");
    return pullOf(ref.host, data);
  }

  /** As the first account that may. */
  private async each<T>(repo: RepoName, work: (account: Account) => Promise<T>): Promise<T> {
    const logins = this.deps.access.accountsFor(repo);
    let first: unknown;
    for (const login of logins) {
      try {
        return await work({ host: repo.host, login });
      } catch (err) {
        first ??= err;
        if (!(err instanceof GitHubError) || !["gone", "signed-out"].includes(err.kind)) throw err;
      }
    }
    throw first ?? new GitHubError("signed-out", `None of your accounts can open ${repo.owner}/${repo.name}. Sign in to GitHub under Settings.`);
  }

  private async graph<T>(a: Account, query: string, variables: Json): Promise<T> {
    const text = await this.text(a, ["graphql", "--input", "-"], JSON.stringify({ query, variables }));
    const { data } = parse<{ data?: T }>(text);
    if (!data) throw new GitHubError("other", "GitHub gave an answer that can't be used. Try again in a minute.", text.slice(0, 1000));
    return data;
  }
  private async api<T>(a: Account, path: string): Promise<T> {
    return parse<T>(await this.text(a, [path]));
  }
  private async pages(a: Account, path: string): Promise<Json[]> {
    return parse<Json[][]>(await this.text(a, ["--paginate", "--slurp", path])).flat();
  }
  private async write<T>(a: Account, method: "POST" | "PUT" | "PATCH", path: string, body: Json): Promise<T> {
    const text = await this.text(a, ["-X", method, path, "--input", "-"], JSON.stringify(body));
    return text.trim() === "" ? ({} as T) : parse<T>(text);
  }
  private async text(a: Account, args: string[], input?: string): Promise<string> {
    const r = await this.deps.github.as(a, ["api", "--hostname", a.host, ...args], input === undefined ? {} : { input });
    if (!r) throw signedOut(a.login);
    if (r.code !== 0) throw problemOf(r, a.login);
    return r.stdout;
  }
}

function parse<T>(text: string): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new GitHubError("other", "GitHub gave an answer that can't be used. Try again in a minute.");
  }
}

/** Plain words for a refusal we know; else what we had. */
function said(err: unknown, known: readonly (readonly [RegExp, string])[]): unknown {
  if (!(err instanceof GitHubError) || err.kind === "network" || err.kind === "limit" || err.kind === "signed-out") return err;
  const found = known.find(([look]) => look.test(err.said));
  return found ? new GitHubError("refused", found[1], err.said) : err;
}

const saidKey = ({ host, owner, name, number }: PullRef) => `${host}/${owner}/${name}#${number}`.toLowerCase();
/** Nothing there is an answer too. That GitHub is away, or wants a pause, is none. */
const ifNone = <T>(none: T) => (err: unknown): T => {
  if (err instanceof GitHubError && ["gone", "refused", "other"].includes(err.kind)) return none;
  throw err;
};
/** Null = that look is at its end. */
function placesOf(after: string, many: number): (string | null)[] {
  try {
    const all: unknown = JSON.parse(after);
    if (Array.isArray(all) && all.length === many && all.every((p) => p === null || typeof p === "string")) return all;
  } catch {
    // Below.
  }
  throw new AppError("bad_request", "The list could not go on from here. Search again.");
}
const str = (v: unknown) => (typeof v === "string" ? v : "");
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
function checked(text: string, message: string): string {
  if (text.trim() === "") throw new AppError("bad_request", message);
  return text;
}

const SIDE = { old: "LEFT", now: "RIGHT" };
const lineBody = ({ path, line, side = "now", from, text }: LineWords): Json => ({ path, line, side: SIDE[side], ...(from ? { start_line: from.line, start_side: SIDE[from.side] } : {}), body: text });
const sideOf = (v: unknown) => (v === "LEFT" ? ("old" as const) : ("now" as const));

/** One file as Git would write it. GitHub leaves the lines out of a file that is no text, or too big. */
function patchOf(f: Json): string {
  const [path, status, patch] = [str(f.filename), str(f.status), str(f.patch)];
  const before = str(f.previous_filename) || path;
  const lines = [`diff --git a/${before} b/${path}`];
  if (status === "added") lines.push("new file mode 100644");
  if (status === "removed") lines.push("deleted file mode 100644");
  if (status === "renamed") lines.push(`rename from ${before}`, `rename to ${path}`);
  if (patch !== "") lines.push(`--- ${status === "added" ? "/dev/null" : `a/${before}`}`, `+++ ${status === "removed" ? "/dev/null" : `b/${path}`}`, patch);
  else if (Number(f.changes) > 0) lines.push(`${TOO_BIG} +${Number(f.additions)} -${Number(f.deletions)}`);
  else if (status !== "renamed") lines.push("Binary files differ");
  return `${lines.join("\n")}\n`;
}

function commentOf(kind: PullComment["kind"], c: Json): PullComment {
  const user = (c.user ?? {}) as Json;
  const login = str(user.login) || "ghost";
  const at = str(c.created_at) || str(c.submitted_at);
  const state = str(c.state);
  return {
    id: `${kind}:${String(c.id)}`,
    kind,
    author: login,
    bot: user.type === "Bot" || login.endsWith("[bot]"),
    text: str(c.body),
    trusted: ["OWNER", "MEMBER", "COLLABORATOR"].includes(str(c.author_association)),
    path: str(c.path) || null,
    line: typeof c.line === "number" ? c.line : typeof c.original_line === "number" ? c.original_line : null,
    ...(kind === "line" ? { side: sideOf(c.side), from: typeof c.start_line === "number" ? { side: sideOf(c.start_side ?? c.side), line: c.start_line } : null, past: typeof c.line !== "number" } : {}),
    replyTo: typeof c.in_reply_to_id === "number" ? `line:${c.in_reply_to_id}` : null,
    verdict: kind !== "review" ? null : state === "APPROVED" ? "approved" : state === "CHANGES_REQUESTED" ? "changes" : "comment",
    url: str(c.html_url),
    at,
    updatedAt: str(c.updated_at) || at,
  };
}

/** Without times and colours, and only the end: that is where the reason stands. */
function tail(log: string): string {
  const clean = log.replace(/\u001b\[[\d;]*m/g, "").replace(/^﻿?\d{4}-\d\d-\d\dT[\d:.]+Z ?/gm, "").trimEnd();
  return clean.length > MAX_LOG ? `…\n${clean.slice(-MAX_LOG).replace(/^[^\n]*\n/, "")}` : clean;
}
