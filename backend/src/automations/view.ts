import type { DatabaseSync } from "node:sqlite";
import { titleOf } from "../../../shared/agentName.ts";
import { agentsText } from "../../../shared/agentNames.ts";
import { pullState, STATE } from "../../../shared/states.ts";
import type { RepoName } from "../../../shared/work.ts";
import { repoKey } from "../git/remote.ts";
import type { GitHub } from "../github/github.ts";
import type { Feed } from "../inbox/feed.ts";
import type { Decisions } from "../inbox/decisions.ts";
import type { DecisionRow } from "../inbox/types.ts";
import type { Jira } from "../jira/jira.ts";
import type { Tickets } from "../jira/tickets.ts";
import type { Hands } from "./engine.ts";
import { type AutomationRow, type AutomationStore, pullKey, type RunRow, ticketKey, type Watched, type WatchedPull, type WatchedTicket } from "./store.ts";
import type { Reviews } from "./reviews.ts";
import type { Automation, AutomationRun, AutomationsView, Connected, NeedsView, ReviewRow, RunState, TodayView, WatchedEvent, WatchedRow, WatchedView } from "./types.ts";
import { sourceOf, type Watcher } from "./watcher.ts";
import { MENTION, onlyDrafts } from "./when.ts";

type State = WatchedRow["state"];
const READY: Record<string, string> = { reply: "Reply ready", ticket: "Waits for you", plan: "Plan ready" };
const DOES: Record<string, string> = { check: "Fixing", comment: "Answering", mention: "Writing a reply", review: "Reviewing", ticket: "Working", label: "Working", conflict: "Solving a conflict", commits: "Working", approved: "Working", closed: "Working", merged: "Learning", time: "Working", waiting: "Working" };
const REVIEW: Record<ReviewRow["state"], State> = {
  new: { text: "Review asked", tone: "ask" },
  waiting: { text: STATE.waiting, tone: "quiet" },
  reading: { text: "Being read", tone: "good" },
  ready: { text: "Review ready", tone: "ask" },
  sent: { text: "You answered", tone: "quiet" },
  failed: { text: "Could not be read", tone: "ask" },
};
const needs = (r: WatchedRow) => r.state.tone === "ask";
const chat = (id: string) => `/chat/${encodeURIComponent(id)}`;

/** What the pages show of the automations and of what they watch. */
export class AutomationPages {
  private readonly deps: { db: DatabaseSync; store: AutomationStore; decisions: Decisions; github: Pick<GitHub, "accounts" | "repos">; jira: Jira; tickets: Tickets; reviews: Reviews; hands: Pick<Hands, "here">; watcher: Watcher; feed: Pick<Feed, "waiting"> };
  constructor(deps: AutomationPages["deps"]) {
    this.deps = deps;
  }

  /** `fresh` = the user pressed "Look now". */
  async connected(fresh = false): Promise<Connected> {
    const { github, jira, hands, watcher } = this.deps;
    const { all, rows, opened } = this.rows();
    const here = (await hands.here()).map((h) => h.repo);
    const known = github.repos();
    const view = jira.view();
    // A pull request two accounts can see stands with the one the repo belongs to.
    const accounts = github.accounts().filter((a) => !a.hidden);
    return {
      jira: view.state === "none" ? { state: "none", tickets: [], problem: null, boards: [], noBoards: null, placing: false } : this.jiraOf(view.state, all.filter((w) => w.kind === "ticket"), rows, fresh),
      github: accounts.map((a) => {
        const pulls = all.filter((w): w is Watched & WatchedPull => w.kind === "pull" && w.account.host === a.host && w.account.login === a.login);
        const mine = here.filter((r) => known.some((k) => repoKey(k) === repoKey(r) && k.host === a.host && k.accounts[0] === a.login));
        const repos = new Map<string, RepoName>([...mine, ...pulls].map((r) => [repoKey(r), { host: r.host, owner: r.owner, name: r.name }]));
        return {
          host: a.host,
          login: a.login,
          problem: a.state === "signed-out" ? "The sign-in ended. Sign in again in Settings." : watcher.problem(sourceOf(a)),
          repos: [...repos].map(([key, repo]) => {
            // What waits for the user is found at once.
            const list = pulls.filter((p) => repoKey(p) === key).map((p) => rows.get(p.key)!).sort((x, y) => Number(needs(y)) - Number(needs(x)));
            return { repo, open: list.length, pulls: list };
          }).sort((x, y) => Number(y.pulls.some(needs)) - Number(x.pulls.some(needs)) || Number(y.open > 0) - Number(x.open > 0) || x.repo.name.localeCompare(y.repo.name)),
        };
      }),
      opened,
      needYou: this.needs().count,
      readAt: watcher.readAt,
      reading: watcher.reading,
    };
  }

  /** What only the user can do, counted here for every page: each open decision, and each review they were asked for that nobody has read. `count` = those of them that are about an automation or what it watches. */
  needs(): NeedsView {
    const { asked, others } = this.deps.reviews.list();
    const reviews = [...asked, ...others].filter((r) => r.state === "new" || r.state === "failed");
    const open = this.openDecisions();
    const chats = new Set((this.deps.db.prepare("SELECT DISTINCT thread_id AS id FROM automation_runs WHERE thread_id IS NOT NULL").all() as { id: string }[]).map((r) => r.id));
    const here = open.filter((d) => ["reply", "ticket", "note", "review"].includes(d.kind) || (d.threadId !== null && chats.has(d.threadId)));
    return { count: here.length + reviews.length, inbox: this.deps.feed.waiting(), reviews };
  }

  /** Everything that is watched, and the pull requests the user opened by a link. */
  private rows(): { all: Watched[]; rows: Map<string, WatchedRow>; opened: WatchedRow[] } {
    const open = this.openDecisions();
    const reviews = this.deps.reviews.list();
    const states = new Map([...reviews.asked, ...reviews.others].map((r) => [r.key, r]));
    const all = this.deps.store.allOpen().filter((w) => w.kind !== "ticket" || this.deps.jira.view().state !== "none");
    const rows = new Map(all.map((w) => [w.kind === "pull" ? w.key : ticketKey(w.key), this.row(w, open, states.get(w.key) ?? null)]));
    return { all, rows, opened: reviews.others.map((r) => rows.get(r.key) ?? this.openedRow(r, open)) };
  }

  private jiraOf(state: "ok" | "signed-out" | "unreachable", own: (Watched & WatchedTicket)[], rows: ReadonlyMap<string, WatchedRow>, fresh: boolean): Connected["jira"] {
    const { boards, none, reading } = this.deps.tickets.places(own, fresh);
    const away = state === "signed-out" ? "Jira no longer takes your sign-in. Connect it again in Settings." : state === "unreachable" ? "Jira can’t be reached right now. You see what was there before." : null;
    return { state, tickets: own.map((w) => rows.get(ticketKey(w.key))!), problem: away ?? this.deps.watcher.problem("jira"), boards, noBoards: none, placing: reading };
  }

  /** Null = the app does not follow it: of others, or finished before the app looked. */
  watched(asked: string): WatchedView | null {
    const { store } = this.deps;
    // Addresses are typed and pasted with capitals.
    const subject = asked.startsWith("pull:") ? asked.toLowerCase() : asked;
    const w = store.watched(subject);
    const { asked: toReview, others } = this.deps.reviews.list();
    const review = [...toReview, ...others].find((r) => r.key === subject) ?? null;
    if (!w && !review) return null;
    const open = this.openDecisions();
    const runs = store.runs({ subject }, 50);
    const events = store.eventsOf(subject).filter((e) => e.kind !== "label");
    const all: WatchedEvent[] = [
      ...events.map((e): WatchedEvent => ({ key: e.key, who: e.data.mine ? "You" : e.who, text: e.text, at: e.at, tone: e.kind === "check" || e.kind === "conflict" ? "bad" : e.kind === "comment" ? "person" : "quiet", url: e.data.url ?? null })),
      // How far a review is stands above, with its buttons.
      ...runs.filter((r) => !(r.automationId === "review" && ["waiting", "working", "needs"].includes(r.state)) && !(r.state === "stopped" && r.threadId === null && r.said.startsWith("Turned off"))).map((r): WatchedEvent => ({ key: r.id, who: r.said.startsWith("You ") ? "You" : this.agentOf(r), text: r.said, at: r.endedAt ?? r.createdAt, tone: r.state === "failed" ? "bad" : r.said.startsWith("You ") ? "quiet" : "agent", url: null })),
    ].sort((a, b) => a.at.localeCompare(b.at));
    const last = events.findLast((e) => e.kind === "comment");
    const waits = this.decisionFor(subject, runs, open);
    return {
      row: w ? this.row(w, open, review) : this.openedRow(review!, open),
      events: all,
      decisionId: waits?.id ?? null,
      threadId: runs.find((r) => r.threadId !== null)?.threadId ?? null,
      review,
      canDraft: last !== undefined && !last.data.mine && last.text !== "" && !runs.some((r) => ["waiting", "working", "needs"].includes(r.state)),
    };
  }

  automations(): AutomationsView {
    const { store } = this.deps;
    const all = store.automations().map((a) => this.automation(a));
    const names = new Map(all.map((a) => [a.id, a.title]));
    const open = this.openDecisions();
    // Built-in ones first, as on the page; the user's own below, oldest first.
    return { automations: all.filter((a) => a.id !== MENTION).sort((a, b) => Number(a.own) - Number(b.own)), mention: all.find((a) => a.id === MENTION)!, runs: store.runs({}, 30).map((r) => this.run(r, names.get(r.automationId) ?? "Deleted automation", open)) };
  }

  /** The chats that began without the user, each with the name of what began it. */
  began(): { chats: Record<string, string> } {
    const rows = this.deps.db
      .prepare(
        `SELECT t.id, a.automation_id AS by FROM threads t
           JOIN automation_runs a ON a.id = (SELECT id FROM automation_runs WHERE thread_id = t.id ORDER BY created_at, id LIMIT 1)
         WHERE t.deleted_at IS NULL AND (SELECT source FROM runs WHERE thread_id = t.id ORDER BY ordinal LIMIT 1) IN ('schedule', 'pr_watch')`,
      )
      .all() as { id: string; by: string }[];
    const names = new Map(this.deps.store.automations().map((a) => [a.id, a.fields.title]));
    return { chats: Object.fromEntries(rows.map((r) => [r.id, names.get(r.by) ?? "an automation that was deleted"])) };
  }

  today(): TodayView {
    const { store, db } = this.deps;
    const midnight = new Date();
    midnight.setHours(0, 0, 0, 0);
    const since = midnight.toISOString();
    const names = new Map(store.automations().map((a) => [a.id, a.fields.title]));
    const working = store.runs({ states: ["working"] });
    const busy = db.prepare("SELECT id, title, run_state, waits_json FROM threads WHERE (run_state IN ('running', 'queued') OR badge = 'auto') AND run_state <> 'waiting' AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 50").all() as { id: string; title: string; run_state: string; waits_json: string | null }[];
    const ofRuns = new Set(store.runs({ since }).map((r) => r.threadId));
    const chats = db
      .prepare("SELECT t.id, t.title FROM threads t WHERE t.deleted_at IS NULL AND t.run_state NOT IN ('running', 'queued', 'waiting') AND t.badge IS NOT 'auto' AND EXISTS (SELECT 1 FROM runs r WHERE r.thread_id = t.id AND r.status = 'completed' AND r.completed_at >= ?) ORDER BY t.updated_at DESC LIMIT 100")
      .all(since) as { id: string; title: string }[];
    return {
      now: [
        ...working.map((r) => ({ id: r.id, title: names.get(r.automationId) ?? "Automation", said: r.said, href: r.threadId ? chat(r.threadId) : null })),
        ...busy.filter((t) => !working.some((r) => r.threadId === t.id)).map((t) => ({ id: t.id, title: t.title, said: t.run_state === "queued" ? STATE.waiting : t.run_state === "running" && t.waits_json !== null ? `Waiting for ${agentsText(JSON.parse(t.waits_json) as string[])}` : STATE.working, href: chat(t.id) })),
      ],
      done: [
        ...store.runs({ states: ["done"] }, 200).filter((r) => (r.endedAt ?? "") >= since).map((r) => ({ id: r.id, said: r.said, href: r.data.href ?? (r.threadId ? chat(r.threadId) : null) })),
        ...chats.filter((t) => !ofRuns.has(t.id)).map((t) => ({ id: t.id, said: t.title, href: chat(t.id) })),
      ],
    };
  }

  private automation(a: AutomationRow): Automation {
    const [last] = this.deps.store.runs({ automationId: a.id }, 1);
    return { ...a.fields, id: a.id, own: a.own, on: a.on, agentTitle: a.fields.agent === null ? null : titleOf(a.fields.agent), onlyDrafts: onlyDrafts(a.id, a.fields), last: last ? { said: last.said, at: last.endedAt ?? last.createdAt } : null, nextAt: a.on ? a.nextAt : null };
  }

  private run(r: RunRow, automation: string, open: DecisionRow[]): AutomationRun {
    const waits = r.state === "needs" || r.state === "working" || r.state === "done" ? this.decisionOf(r, open) : null;
    const state: RunState = waits ? "needs" : r.state;
    const w = r.subject === null ? null : this.deps.store.watched(r.subject);
    const repo = w?.kind === "pull" ? { host: w.host, owner: w.owner, name: w.name } : (this.deps.store.automation(r.automationId)?.fields.repo ?? null);
    return { id: r.id, automationId: r.automationId, automation, repo, state, said: r.said, at: r.createdAt, endedAt: r.endedAt, threadId: r.threadId, decisionId: waits?.id ?? null, href: r.data.href ?? null };
  }

  private openDecisions(): DecisionRow[] {
    return this.deps.decisions.listOpen();
  }
  private decisionOf(r: RunRow, open: readonly DecisionRow[]): DecisionRow | null {
    return open.find((d) => d.key === r.data.decisionKey || (r.threadId !== null && d.threadId === r.threadId)) ?? null;
  }
  private decisionFor(subject: string, runs: readonly RunRow[], open: readonly DecisionRow[]): DecisionRow | null {
    const own = open.find((d) => d.kind !== "review" && d.key.startsWith(`${subject}|`));
    if (own) return own;
    for (const r of runs) {
      const d = this.decisionOf(r, open);
      if (d && d.kind !== "review") return d;
    }
    return null;
  }
  private agentOf(r: RunRow): string {
    const a = this.deps.store.automation(r.automationId)?.fields.agent;
    return a ? titleOf(a) : "Z7 Code";
  }

  private openedRow(r: ReviewRow, open: readonly DecisionRow[]): WatchedRow {
    const waits = this.decisionFor(r.key, this.deps.store.runs({ subject: r.key }, 20), open);
    return { key: r.key, kind: "pull", title: r.title, number: String(r.ref.number), repo: { host: r.ref.host, owner: r.ref.owner, name: r.ref.name }, account: null, url: r.url, state: waits ? { text: READY[waits.kind] ?? "Needs you", tone: "ask" } : REVIEW[r.state], review: r.state };
  }

  private row(w: Watched, open: readonly DecisionRow[], review: ReviewRow | null): WatchedRow {
    const pull = w.kind === "pull" ? w : null;
    return {
      key: pull ? pullKey(pull) : ticketKey((w as { key: string }).key),
      kind: w.kind,
      title: w.title,
      number: pull ? String(pull.number) : w.key,
      repo: pull ? { host: pull.host, owner: pull.owner, name: pull.name } : null,
      account: pull ? pull.account.login : null,
      url: w.url,
      state: this.stateOf(w, open, review),
      review: review?.state ?? null,
    };
  }

  private stateOf(w: Watched, open: readonly DecisionRow[], review: ReviewRow | null): State {
    const { store } = this.deps;
    const subject = w.kind === "pull" ? w.key : ticketKey(w.key);
    const runs = store.runs({ subject }, 20);
    const waits = this.decisionFor(subject, runs, open);
    if (waits) return { text: READY[waits.kind] ?? "Needs you", tone: "ask" };
    if (review) return REVIEW[review.state];
    const works = runs.find((r) => r.state === "working");
    if (works) return { text: DOES[store.automation(works.automationId)?.fields.trigger.kind ?? "time"]!, tone: "good" };
    if (runs.some((r) => r.state === "waiting")) return { text: STATE.waiting, tone: "quiet" };
    const [last] = runs;
    const events = store.eventsOf(subject);
    const news = events.at(-1);
    const lastWords = events.findLast((e) => e.kind === "comment");
    const isLast = last?.endedAt && (!news || news.data.mine || news.at <= last.endedAt);
    if (isLast && last.state === "failed") return { text: STATE.failed, tone: "bad" };
    if (isLast && last.state === "stopped" && last.said.startsWith("You skipped")) return { text: "Skipped", tone: "quiet" };
    if (lastWords?.data.mine && lastWords === news) {
      return { text: isLast && last.said.includes(" answered ") && !last.said.startsWith("You") ? "Answered" : "You answered", tone: isLast && !last.said.startsWith("You") && last.said.includes(" answered ") ? "good" : "quiet" };
    }
    if (lastWords?.data.mentionsMe) return { text: "Asked you", tone: "quiet" };
    if (w.kind === "ticket") return { text: w.status, tone: "quiet" };
    const { words, tone } = pullState(w);
    // Yellow is for what needs the user; how a pull request of others is going is theirs.
    return { text: words, tone: tone === "good" || (tone === "bad" && w.relation === "own") ? tone : "quiet" };
  }
}
