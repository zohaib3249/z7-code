import type { Changes } from "../lib/changes.ts";
import { GitHubError } from "../github/api.ts";
import type { GitHub } from "../github/github.ts";
import type { PullComment, PullSummary, Talk } from "../github/pullTypes.ts";
import type { Pulls } from "../github/pulls.ts";
import type { Decisions } from "../inbox/decisions.ts";
import { JiraError } from "../jira/api.ts";
import type { Jira } from "../jira/jira.ts";
import type { JiraComment, JiraTicket } from "../jira/types.ts";
import { AppError } from "../lib/errors.ts";
import { type Account, type AutomationStore, pullKey, ticketKey, type WatchedPull, type WatchedTicket, type WatchEvent } from "./store.ts";

const JIRA = "jira";
const PAUSE_MS = 15 * 60_000;
/** Read again from a bit before the last time: GitHub and Jira need a moment until everything can be found. */
const OVERLAP_MS = 5 * 60_000;
const AT_ONCE = 4;
/** How far back the first look goes for what names the user. */
const BACK_MS = 30 * 24 * 3600_000;
const JIRA_NAMED = "jira:named";
export const sourceOf = (a: Account) => `github:${a.host}/${a.login}`.toLowerCase();
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** What is known of the connection. */
export interface Offline {
  /** There is none, so nobody is asked. */
  is(): boolean;
  /** Somebody could not be reached. */
  failed(): void;
}

export interface WatcherDeps {
  store: AutomationStore;
  github: Pick<GitHub, "accounts">;
  pulls: Pulls;
  jira: Jira;
  decisions: Decisions;
  changes: Changes;
  offline?: Offline | undefined;
}

/** Asks GitHub and Jira what is new for the user and keeps it as events. It only reads. */
export class Watcher {
  private readonly deps: WatcherDeps;
  private running: Promise<void> | null = null;
  /** Sources that never answered. */
  private readonly never = new Map<string, string>();
  readAt: string | null = null;

  constructor(deps: WatcherDeps) {
    this.deps = deps;
  }

  get reading(): boolean {
    return this.running !== null;
  }
  problem(source: string): string | null {
    return this.deps.store.source(source)?.problem ?? this.never.get(source) ?? null;
  }
  accounts(): Account[] {
    return this.deps.github.accounts().filter((a) => a.state === "ok" && !a.hidden);
  }

  /** An account that nobody looked at yet: signed in just now, or the first start, where GitHub answers after the first look. */
  get unread(): boolean {
    return this.accounts().some((a) => this.deps.store.source(sourceOf(a)) === null && !this.never.has(sourceOf(a)));
  }

  /** One look at everything. Two askers share it. Never rejects: what went wrong stands beside its source. */
  look(): Promise<void> {
    this.running ??= this.lookOnce().finally(() => {
      this.running = null;
      this.readAt = new Date().toISOString();
      this.deps.changes.tell("automations");
    });
    return this.running;
  }

  private async lookOnce(): Promise<void> {
    if (this.deps.offline?.is()) return;
    this.deps.changes.tell("automations");
    await Promise.all([
      ...this.accounts().map((a) => this.guarded(sourceOf(a), (at, first) => this.readPulls(a, at, first))),
      ...(this.deps.jira.connected() ? [this.guarded(JIRA, (at, first) => this.readTickets(at, first))] : []),
    ]);
  }

  private async guarded(source: string, read: (at: string, first: boolean) => Promise<void>): Promise<void> {
    const { store } = this.deps;
    const before = store.source(source);
    if (before?.pauseUntil && before.pauseUntil > new Date().toISOString()) return;
    const at = new Date().toISOString();
    try {
      await read(at, before === null);
      store.wasRead(source, at);
      this.never.delete(source);
    } catch (err) {
      if (!(err instanceof AppError) && !(err instanceof JiraError)) console.error(`could not read ${source}`, err);
      const said = err instanceof AppError || err instanceof JiraError ? err.message : "It could not be read. It is tried again in a few minutes.";
      if ((err instanceof GitHubError && err.kind === "network") || (err instanceof JiraError && err.problem === "unreachable")) this.deps.offline?.failed();
      const slow = (err instanceof GitHubError && err.kind === "limit") || (err instanceof JiraError && err.problem === "busy");
      this.never.set(source, said);
      store.failed(source, said, slow ? new Date(Date.now() + PAUSE_MS).toISOString() : null);
    }
  }

  // ---------- GitHub ----------

  private async readPulls(account: Account, at: string, first: boolean): Promise<void> {
    const { store, pulls } = this.deps;
    const source = sourceOf(account);
    const since = new Date(Date.parse(store.source(source)?.readAt ?? at) - 24 * 3600_000).toISOString();
    const mine = await pulls.mine(account, since);
    const found = new Map<string, () => Promise<void>>();
    for (const [relation, list] of [["own", mine.own], ["review", mine.toReview], ["involved", mine.involved]] as const) {
      for (const p of list) found.set(pullKey(p), () => this.readPull(source, account, p, relation, at, first));
    }
    for (const p of mine.merged) {
      const news = this.add({ key: `merged:${pullKey(p)}`, subject: pullKey(p), kind: "merged", who: "GitHub", text: "Merged", data: { url: p.url }, old: first, at: p.updatedAt });
      const before = store.watched(pullKey(p));
      store.keep(source, { ...(before?.kind === "pull" ? before : { round: 0, okAt: null, commentsAt: null }), ...p, kind: "pull", relation: "own", account }, false);
      // It stays in this list for days: what was suggested because of the merge must not go away again.
      if (news) this.ended(pullKey(p), "The pull request was merged meanwhile.");
      this.onPull(p);
    }
    await inTurn([...found.values()]);
    await this.readTalks(account, new Set(found.keys()), at);
    // A full list says nothing about what is not on it.
    if ([mine.own, mine.toReview, mine.involved].some((l) => l.length >= 50)) return;
    for (const w of store.allOpen(source)) {
      if (w.kind !== "pull" || found.has(w.key)) continue;
      const now = await pulls.get(w).catch((err: unknown) => {
        if (err instanceof GitHubError && err.kind === "gone") return null;
        throw err;
      });
      store.keep(source, { ...w, ...(now ? { state: now.state } : {}) }, false);
      if (now?.state === "closed") {
        this.add({ key: `closed:${w.key}:${now.updatedAt}`, subject: w.key, kind: "closed", who: "GitHub", text: "Closed without a merge", data: { url: now.url }, old: false, at: isoOf(now.updatedAt) });
        if (w.relation === "own") this.onDropped(w);
      }
      if (now && w.relation === "own") this.onPull(now);
      this.ended(w.key, now?.state === "merged" ? "The pull request was merged meanwhile." : now?.state === "closed" ? "The pull request was closed meanwhile." : "You are no longer part of this pull request.");
    }
  }

  /** Where else the user is named. For the Inbox only: no automation starts because of it. */
  private async readTalks(account: Account, known: ReadonlySet<string>, at: string): Promise<void> {
    const { store, pulls } = this.deps;
    const mark = `${sourceOf(account)}:named`;
    const before = store.source(mark)?.readAt ?? null;
    const since = isoOf(new Date(Date.parse(before ?? at) - (before === null ? BACK_MS : 24 * 3600_000)).toISOString());
    let talks: Talk[];
    try {
      talks = await pulls.talks(account, since);
    } catch (err) {
      if (!(err instanceof GitHubError)) throw err;
      // The pull requests were read; the next look tries this again.
      if (err.kind === "network" || err.kind === "limit") throw err;
      return;
    }
    for (const t of talks) {
      const ref = `${t.host}/${t.owner}/${t.name}#${t.number}`.toLowerCase();
      const key = `${t.kind}:${ref}`;
      if (known.has(key)) continue;
      const old = { old: true } as const;
      const fresh = before !== null;
      const words = t.words.filter((w) => w.at >= since);
      const own = words.some((w) => same(w.who, account.login));
      for (const w of words) {
        const mine = same(w.who, account.login);
        const named = !mine && names(w.text, account.login);
        // Of a pull request that is over only what names the user, and what they said to it.
        if ((mine && !own) || (w.bot && !named) || (t.kind !== "issue" && !named && !mine) || (w.id === "text" && !named)) continue;
        this.add({ key: `github:${key}:${w.id}`, subject: key, kind: "comment", who: w.who, text: w.text, data: { url: w.url, mine, bot: w.bot, named, fresh }, ...old, at: isoOf(w.at) });
      }
      for (const g of t.given) if (g.at >= since && same(g.to, account.login) && !same(g.by, account.login)) this.add({ key: `assigned:${key}:${g.at}`, subject: key, kind: "assigned", who: g.by, text: "Assigned it to you", data: { url: t.url, fresh }, ...old, at: isoOf(g.at) });
      store.keepAbout(sourceOf(account), { key, title: t.title, place: `${t.owner}/${t.name} ${t.number}`, url: t.url });
    }
    store.wasRead(mark, at);
  }

  private async readPull(source: string, account: Account, p: PullSummary, relation: WatchedPull["relation"], at: string, first: boolean): Promise<void> {
    const { store, pulls } = this.deps;
    const key = pullKey(p);
    const known = store.watched(key);
    const before = known?.kind === "pull" ? known : null;
    const asked = relation === "review" && (before?.relation !== "review" || !before.open);
    const w: WatchedPull = { ...p, kind: "pull", relation, account, commentsAt: before?.commentsAt ?? null, round: (before?.round ?? 0) + Number(asked), okAt: p.checks === "ok" ? at : (before?.okAt ?? null) };
    if (before === null || !before.open || before.updatedAt !== p.updatedAt || before.commentsAt === null) {
      const comments = await pulls.comments(p, w.commentsAt === null ? null : new Date(Date.parse(w.commentsAt) - OVERLAP_MS).toISOString());
      const own = new Set(comments.filter((c) => same(c.author, account.login)).map((c) => c.id));
      for (const c of comments) this.addComment(key, account, c, own, relation);
      w.commentsAt = at;
    }
    if (p.checks === "failed" && relation === "own") this.add({ key: `check:${key}:${p.headSha}`, subject: key, kind: "check", who: "GitHub", text: "A check failed", data: { url: p.url, headSha: p.headSha }, old: first, at });
    const tell = (kind: "conflict" | "commits" | "approved", who: string, text: string) => this.add({ key: `${kind}:${key}:${p.headSha}`, subject: key, kind, who, text, data: { url: p.url, headSha: p.headSha, bot: /\[bot\]$/i.test(who) }, old: first, at });
    // What the user or an agent of theirs pushed is no news.
    if (before?.open && before.headSha !== p.headSha && p.headBy !== null && !same(p.headBy, account.login)) tell("commits", p.headBy, "Pushed new commits");
    if (relation === "own" && p.mergeable === "conflict") tell("conflict", "GitHub", "It has a conflict with the branch it goes into");
    if (relation === "own" && p.review === "approved" && before?.review !== "approved") tell("approved", "GitHub", "Approved");
    if (asked) this.add({ key: `review:${key}:${w.round}`, subject: key, kind: "review", who: p.author, text: "Asked for your review", data: { url: p.url, headSha: p.headSha }, old: first, at });
    if (before?.relation === "review" && relation !== "review") this.gone(`review:${key}`, "Your review is no longer asked for.");
    store.keep(source, w, true);
    if (relation === "own") this.onPull(p);
  }

  private addComment(subject: string, account: Account, c: PullComment, own: ReadonlySet<string>, relation: WatchedPull["relation"]): void {
    const mine = same(c.author, account.login);
    const byName = names(c.text, account.login);
    const named = byName || (c.replyTo !== null && own.has(c.replyTo));
    const text = c.text || (c.verdict === "approved" ? "Approved it" : "Asked for changes");
    this.add({
      key: `github:${subject}:${c.id}`,
      subject,
      kind: "comment",
      who: c.author,
      text,
      data: { url: c.url, mine, bot: c.bot, trusted: c.trusted, mentionsMe: !mine && relation !== "own" && named, named: !mine && byName, comment: { id: c.id, kind: c.kind, replyTo: c.replyTo, path: c.path, line: c.line } },
      // An approval without words asks for nothing.
      old: c.text === "",
      at: isoOf(c.at),
    });
  }

  // ---------- Jira ----------

  private async readTickets(at: string, first: boolean): Promise<void> {
    const { store, jira } = this.deps;
    const since = store.source(JIRA)?.readAt;
    const mine = await jira.mine();
    // The first time only what is there now, without reading what was said long ago.
    const changed = since === undefined ? [] : await jira.changedSince(new Date(Date.parse(since) - OVERLAP_MS));
    const all = new Map([...changed, ...mine].map((t) => [t.key, t]));
    for (const w of store.allOpen(JIRA)) if (w.kind === "ticket" && w.assignedToMe && !all.has(w.key)) {
      const now = await jira.ticket(w.key).catch((err: unknown) => {
        if (err instanceof JiraError && err.problem === "not-found") return null;
        throw err;
      });
      all.set(w.key, now ? { ...now, assignedToMe: now.assignedToMe } : { ...w, phase: "done" });
    }
    // Once: what named the user before the app looked, for the Inbox.
    const early = store.source(JIRA_NAMED) === null ? await jira.changedSince(new Date(Date.parse(at) - BACK_MS), true) : [];
    const late = new Set(early.filter((t) => !all.has(t.key)).map((t) => t.key));
    for (const t of early) if (late.has(t.key)) all.set(t.key, t);
    const news = new Set([...changed, ...early].map((t) => t.key));
    await inTurn([...all.values()].map((t) => () => this.readTicket(t, at, first, news.has(t.key) || !store.watched(ticketKey(t.key)), late.has(t.key))));
    if (store.source(JIRA_NAMED) === null) store.wasRead(JIRA_NAMED, at);
  }

  private async readTicket(t: JiraTicket, at: string, first: boolean, read: boolean, /** From before the app looked. */ early = false): Promise<void> {
    const { store, jira } = this.deps;
    const subject = ticketKey(t.key);
    const known = store.watched(subject);
    const before = known?.kind === "ticket" ? known : null;
    const given = t.assignedToMe && t.phase !== "done" && !(before?.assignedToMe && before.open);
    const w: WatchedTicket = { kind: "ticket", key: t.key, title: t.title, status: t.status, type: t.type, assignee: t.assignee, phase: t.phase, labels: t.labels, url: t.url, updatedAt: isoOf(t.updatedAt), assignedToMe: t.assignedToMe, due: t.due, round: (before?.round ?? 0) + Number(given) };
    if (read) for (const c of await jira.comments(t.key)) this.addTicketComment(subject, t, c, early);
    if (t.namesMe) this.add({ key: `named:${t.key}`, subject, kind: "comment", who: "Jira", text: "The text of the ticket names you", data: { url: t.url, named: true, bot: true, fresh: !first && !early }, old: true, at: isoOf(t.updatedAt) });
    if (given) this.add({ key: `assigned:${t.key}:${w.round}`, subject, kind: "assigned", who: "Jira", text: "Assigned to you", data: { url: t.url }, old: first, at });
    for (const label of t.labels) if (!before?.labels.includes(label)) this.add({ key: `label:${t.key}:${label}`, subject, kind: "label", who: "Jira", text: `Got the label ${label}`, data: { url: t.url, label }, old: first, at });
    if (before?.assignedToMe && !t.assignedToMe) this.ended(subject, `${t.key} was given to someone else meanwhile.`, "ticket");
    if (t.phase === "done") this.ended(subject, `${t.key} was finished meanwhile.`);
    // Tickets of others stay in the tree only while something in them is about the user.
    const about = store.eventsOf(subject).some((e) => e.data.mentionsMe && !e.old);
    store.keep(JIRA, w, t.phase !== "done" && (t.assignedToMe || about));
  }

  /** The user changed it from here: the tree says so at once, not at the next look. */
  async ticketNow(key: string): Promise<void> {
    const { store, jira, changes } = this.deps;
    if (!store.watched(ticketKey(key))) return;
    try {
      await this.readTicket(await jira.ticket(key), new Date().toISOString(), false, true);
      changes.tell("automations");
    } catch (err) {
      // The change is made; the next look brings it.
      if (!(err instanceof JiraError)) console.error(`the ticket ${key} could not be read again`, err);
    }
  }

  private addTicketComment(subject: string, t: JiraTicket, c: JiraComment, old: boolean): void {
    this.add({ key: `jira:${c.id}`, subject, kind: "comment", who: c.author, text: c.text, data: { url: `${t.url}?focusedCommentId=${c.id}`, mine: c.mine, bot: c.bot, trusted: true, mentionsMe: c.mentionsMe && !c.mine }, old, at: isoOf(c.at) });
  }

  // ---------- both ----------

  /** One of the user's own pull requests was read. */
  onPull: (pull: PullSummary) => void = () => {};
  /** Set by the engine: a comment says something else now. */
  onEdited: (eventKey: string) => void = () => {};
  /** The user wrote something themselves. */
  onMine: (e: Omit<WatchEvent, "seenAt">) => void = () => {};
  /** A pull request was closed and not merged. */
  onDropped: (pull: WatchedPull) => void = () => {};

  /** True = it was not known before. */
  private add(e: Parameters<AutomationStore["addEvent"]>[0]): boolean {
    const how = this.deps.store.addEvent(e);
    if (how === "changed") this.onEdited(e.key);
    if (how === "new" && e.data.mine && !e.old) this.onMine(e);
    return how === "new";
  }

  /** What waits for the user about it is no longer needed. */
  private ended(subject: string, reason: string, kind?: "ticket"): void {
    for (const d of this.deps.decisions.about(subject)) if (kind === undefined || d.kind === kind) this.deps.decisions.close(d.key, reason);
  }
  private gone(start: string, reason: string): void {
    for (const d of this.deps.decisions.about(start.slice(start.indexOf(":") + 1))) if (d.kind === "review") this.deps.decisions.close(d.key, reason);
  }
}

/** "@me", and not "@me-too" or "a@me.com". */
const names = (text: string, login: string) => new RegExp(`(?<![\\w.])@${login}(?![\\w-]|\\.\\w)`, "i").test(text);

/** Jira writes "+0000", GitHub "Z": compared as text later. */
export const isoOf = (at: string): string => {
  const ms = Date.parse(at);
  return Number.isNaN(ms) ? new Date().toISOString() : new Date(ms).toISOString();
};

async function inTurn(work: (() => Promise<void>)[]): Promise<void> {
  const left = [...work];
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let next = left.shift(); next; next = left.shift()) await next();
  }));
}
