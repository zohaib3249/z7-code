import { randomUUID } from "node:crypto";
import { notHere } from "../../../shared/notHere.ts";
import { branchFrom } from "../../../shared/branchName.ts";
import { titleOf } from "../../../shared/agentName.ts";
import type { ChatFrom, ChatMode, RepoName } from "../../../shared/work.ts";
import type { Artifacts } from "../artifacts/artifacts.ts";
import type { ChatBus } from "../chats/bus.ts";
import type { ChatStore } from "../chats/store.ts";
import type { ChatEvent, Run, RunSource, Thread } from "../chats/types.ts";
import { git } from "../git/git.ts";
import { repoKey } from "../git/remote.ts";
import type { Pulls } from "../github/pulls.ts";
import type { Pull } from "../github/pullTypes.ts";
import type { Decisions } from "../inbox/decisions.ts";
import type { DecisionKinds, ReplyTo } from "../inbox/types.ts";
import { JiraError } from "../jira/api.ts";
import type { Jira } from "../jira/jira.ts";
import type { Jobs } from "../jobs/jobs.ts";
import type { Changes } from "../lib/changes.ts";
import { saysKeep } from "../auto/kept.ts";
import { AppError } from "../lib/errors.ts";
import { quote } from "../lib/quote.ts";
import type { Rules } from "../rules/rules.ts";
import type { ChangedFile } from "../rules/touches.ts";
import type { Touch } from "../rules/types.ts";
import type { RuleWriter } from "../rules/writer.ts";
import type { SettingsStore } from "../settings/store.ts";
import type { Agents } from "../skills/agents.ts";
import { answerAfterChange, type Answer, draftReply, judgeComments, type Patch, patchesOf, review, type Speaker } from "./asks.ts";
import { type AutomationRow, type AutomationStore, pullKey, type RunData, type RunRow, ticketKey, type Watched, type WatchedPull, type WatchedTicket, type WatchEvent } from "./store.ts";
import { diffOf, markedAt } from "./lines.ts";
import { CHANGED, type RepoNotes } from "./notes.ts";
import type { AutomationFields } from "./types.ts";
import type { Watcher } from "./watcher.ts";
import { BUILTIN, BUILTINS, dayOf, MENTION, needsRepo, nextTime, onlyDrafts } from "./when.ts";

/** What automations need of the chats. */
export interface Hands {
  /** A chat on this branch to change it by hand: nothing is asked of an agent. `threadId` = this one, when it is still there. */
  openIn(repo: RepoName, at: { branch: string; title: string; threadId: string | null }): Promise<{ threadId: string; path: string }>;
  /** Clones first when the repo is not here. The same `commandId` is the same chat. */
  startIn(repo: RepoName, chat: { commandId: string; mode: ChatMode; agent: string | null; from: ChatFrom; text: string; attachments: string[]; title?: string; source?: RunSource; ticket?: string | null }): Promise<{ threadId: string }>;
  say(threadId: string, text: string, commandId: string): Promise<unknown>;
  push(threadId: string): Promise<unknown>;
  /** Everything that is not committed, as one commit. Throws when git or a check of the repo refuses it. */
  commit(threadId: string, message: string): Promise<unknown>;
  /** Which repo of GitHub each folder is. */
  here(): Promise<{ projectId: string; repo: RepoName }[]>;
  /** Get what is new on GitHub, so a branch can be found. */
  refresh(projectId: string): Promise<unknown>;
}

export interface EngineDeps {
  store: AutomationStore;
  chats: ChatStore;
  bus: ChatBus;
  changes: Changes;
  decisions: Decisions;
  agents: Agents;
  rules: Rules;
  ruleWriter: RuleWriter;
  jobs: Jobs;
  /** Everything that uses Claude is stopped now. */
  stopped?: (() => boolean) | undefined;
  settings: SettingsStore;
  jira: Jira;
  pulls: Pulls;
  hands: Hands;
  watcher: Watcher;
  notes: RepoNotes;
  artifacts: Pick<Artifacts, "list">;
  /** The user wants nothing sent from this chat without being asked. */
  keeps?: (threadId: string) => boolean;
  /** One of the user's own accounts. */
  isMe: (host: string, login: string) => boolean;
  /** A chat on Auto works on this branch and watches it itself. */
  held?: ((repo: RepoName, branch: string) => boolean) | undefined;
  /** What of a change other repos use too. `about` = a repo here, or `notHere(…)`. */
  touches: (about: string, files: readonly ChangedFile[]) => Touch[];
}

const EVERY_MS = 60_000;
const LOOK_EVERY_MS = 3 * 60_000;
const TRIES = 3;
/** More answers than this in an hour look like two programs talking with each other. */
const ANSWERS_AN_HOUR = 5;
const ALL_STOPPED = "Waits: all agents are stopped. See Limits for why, and until when";

const TOGETHER = "Answered together with another comment";

/** Not now: it goes back in line. */
class Later extends Error {}
/** The end of a run that is not a success and not a mistake either. */
class Ends extends Error {
  readonly state: "done" | "stopped";
  constructor(state: "done" | "stopped", said: string) {
    super(said);
    this.state = state;
  }
}
type Ctx = { run: RunRow; row: AutomationRow; f: AutomationFields; event: WatchEvent | null; signal: AbortSignal };

const isPull = (w: Watched | null): w is Watched & WatchedPull => w?.kind === "pull";
const isTicket = (w: Watched | null): w is Watched & WatchedTicket => w?.kind === "ticket";
const nameOfPull = (p: { number: number; title: string }) => `pull request ${p.number}, ${p.title}`;
const plural = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

/** Turns what the watcher saw into work, and carries it out. */
export class Engine {
  private readonly deps: EngineDeps;
  private readonly going = new Map<string, AbortController>();
  private readonly settling = new Set<string>();
  private timer: NodeJS.Timeout | undefined;
  private lastLook = 0;
  private readonly off: (() => void)[] = [];
  private closed = false;

  constructor(deps: EngineDeps) {
    this.deps = deps;
    const { store, decisions, watcher, notes } = deps;
    for (const id of [...BUILTIN, MENTION]) if (!store.automation(id)) store.save(id, false, BUILTINS[id as keyof typeof BUILTINS]);
    // Words of an earlier version the user never changed. It does more than rules now.
    const merged = store.automation("merged");
    if (merged?.fields.what === "Suggests new lines for the repo rules, so agents know it next time") store.save("merged", false, { ...merged.fields, what: BUILTINS.merged.what });
    decisions.handle("reply", (d, a) => this.sendReply(d, a));
    decisions.handle("ticket", (d, a) => this.startTicket(d, a));
    decisions.handle("note", (d, a) => this.answerNote(d.key, a.choice));
    watcher.onEdited = (key) => this.again(key, "They changed their message, so this answer no longer fits. A new one is on its way.");
    watcher.onMine = (e) => this.answeredElsewhere(e);
    watcher.onDropped = (p) => notes.drop(p, p.branch);
  }

  /** Call once at start-up, after the chats have recovered. */
  start(): void {
    const { store, bus, changes } = this.deps;
    for (const r of store.runs({ states: ["working"] })) if (r.threadId === null) store.change(r.id, { state: "waiting", said: "Starts again after the app was closed" });
    const onEvent = (e: ChatEvent) => {
      if (e.type === "run.upserted") void this.settle(e.threadId);
    };
    bus.on("event", onEvent);
    this.off.push(() => bus.off("event", onEvent));
    this.off.push(changes.listen((what) => {
      if (what === "decisions") this.lookAtDecisions();
      if (what === "settings" || what === "limits") this.pump();
      // A look that is going on now began without this account.
      if (what === "repos" && this.deps.watcher.unread) void this.deps.watcher.look().then(() => this.deps.watcher.unread && this.lookSoon());
      if (what === "jira") {
        if (this.deps.jira.view().state === "none") this.deps.store.forgetSource("jira");
        else this.lookSoon();
      }
    }));
    this.timer = setInterval(() => void this.tick(), EVERY_MS);
    this.timer.unref();
    void this.tick();
  }

  stop(): void {
    this.closed = true;
    clearInterval(this.timer);
    for (const off of this.off) off();
    for (const stop of this.going.values()) stop.abort();
  }

  private changed(): void {
    this.deps.changes.tell("automations");
  }
  /** Something was saved from the page. */
  told(): void {
    this.changed();
    this.pump();
  }
  lookSoon(): void {
    this.lastLook = 0;
    void this.tick();
  }

  /** Once a minute: is it time for something, and every few minutes: what is new outside? `now` for tests. */
  async tick(now = new Date()): Promise<void> {
    if (this.closed) return;
    this.onTime(now);
    if (now.getTime() - this.lastLook >= LOOK_EVERY_MS) {
      this.lastLook = now.getTime();
      await this.look(now);
    }
    for (const r of this.deps.store.runs({ states: ["working"] })) if (r.threadId !== null) await this.settle(r.threadId);
    this.pump();
  }

  /** Look outside now, and act on what is new. */
  async look(now = new Date()): Promise<void> {
    await this.deps.watcher.look();
    if (this.closed) return;
    this.dueTickets(now);
    this.waitingPulls(now);
    this.fromEvents();
    this.pump();
    this.changed();
  }

  // ---------- what starts one ----------

  private fromEvents(): void {
    const { store } = this.deps;
    const on = store.automations().filter((a) => a.on && a.onAt !== null);
    if (on.length === 0) return;
    const first = on.map((a) => a.onAt!).sort()[0]!;
    for (const e of store.eventsSince(first)) {
      const w = store.watched(e.subject);
      for (const a of on) {
        // What was written before it was turned on is not answered.
        if (e.at < a.onAt! || e.seenAt < a.onAt! || !this.fits(a.fields, e, w)) continue;
        // A chat on Auto has it. What is still open when that is over is taken then.
        if (["comment", "check", "conflict", "commits"].includes(e.kind) && isPull(w) && this.deps.held?.(w, w.branch)) continue;
        // Two that would change the same branch, or answer the same words: the first one takes it.
        if (["comment", "check", "conflict", "commits"].includes(e.kind) && store.runs({ eventKey: e.key }, 1).length > 0) break;
        store.addRun({ id: randomUUID(), automationId: a.id, eventKey: e.key, subject: e.subject, said: `Waits: ${this.about(w)}` });
      }
    }
  }

  private fits(f: AutomationFields, e: WatchEvent, w: Watched | null): boolean {
    if (!w) return false;
    if (f.repo !== null && isPull(w) && repoKey(w) !== repoKey(f.repo)) return false;
    const own = isPull(w) && w.relation === "own";
    const theirs = e.kind === "comment" && e.data.mine !== true && e.data.bot !== true && e.text !== "";
    switch (f.trigger.kind) {
      case "ticket":
        return e.kind === "assigned";
      case "label":
        return e.kind === "label" && e.data.label?.toLowerCase() === f.trigger.label.toLowerCase();
      case "check":
        return e.kind === "check" && own;
      case "comment":
        return theirs && own;
      case "mention":
        return theirs && e.data.mentionsMe === true;
      case "merged":
        return e.kind === "merged";
      case "conflict":
      case "commits":
      case "approved":
      case "closed":
        return e.kind === f.trigger.kind && own && e.data.bot !== true;
      case "review":
        return e.kind === "review";
      default:
        return false;
    }
  }

  private onTime(now: Date): void {
    const { store } = this.deps;
    for (const a of store.automations()) {
      if (!a.on || a.fields.trigger.kind !== "time") continue;
      const next = nextTime(a.fields.trigger, now).toISOString();
      // The computer slept through some of them: it runs once.
      if (a.nextAt !== null && a.nextAt <= now.toISOString()) store.addRun({ id: randomUUID(), automationId: a.id, eventKey: `time:${a.nextAt}`, subject: null, said: `Waits: ${a.fields.title}` });
      if (a.nextAt !== next) store.setNext(a.id, next);
    }
  }

  private waitingPulls(now: Date): void {
    const { store } = this.deps;
    for (const a of store.automations()) {
      const t = a.fields.trigger;
      if (!a.on || t.kind !== "waiting") continue;
      for (const w of store.allOpen()) {
        if (!isPull(w) || w.relation !== "own" || w.draft || w.review === "approved" || w.review === "changes") continue;
        if (a.fields.repo !== null && repoKey(w) !== repoKey(a.fields.repo)) continue;
        if (now.getTime() - Date.parse(w.updatedAt) < t.days * 24 * 3600_000) continue;
        store.addRun({ id: randomUUID(), automationId: a.id, eventKey: `waiting:${w.key}:${w.updatedAt}`, subject: w.key, said: `Waits: ${this.about(w)}` });
      }
    }
  }

  /** Costs nothing and changes nothing, so it needs no switch. */
  private dueTickets(now: Date): void {
    const { store, decisions } = this.deps;
    const today = dayOf(now);
    for (const w of store.allOpen("jira")) {
      if (!isTicket(w) || !w.assignedToMe || w.phase !== "todo" || w.due === null || w.due > today) continue;
      const subject = ticketKey(w.key);
      // "Not today" means: ask again tomorrow.
      const key = `${subject}|ticket|${today}`;
      if (decisions.byKey(key) || decisions.about(subject).length > 0 || decisions.hasChat(subject) || store.runs({ subject }).some((r) => r.threadId !== null)) continue;
      void this.openTicket(key, w, { mode: "auto", agent: null }).catch((err: unknown) => console.error(`the ticket ${w.key} could not be put in the inbox`, err));
    }
  }

  private async openTicket(key: string, w: WatchedTicket, how: { mode: ChatMode; agent: string | null }): Promise<void> {
    const { jira, decisions } = this.deps;
    const full = await jira.ticket(w.key);
    const repo = await this.repoFor(full);
    const late = w.due !== null && w.due < dayOf(new Date());
    decisions.open({
      kind: "ticket",
      key,
      projectId: repo ? await this.projectOf(repo) : null,
      title: w.due === null ? `Which repo is ${w.key} for?` : `${late ? "Overdue" : "Due today"}: ${full.title}`,
      details: { key: w.key, title: full.title, asked: full.text.slice(0, 5_000), due: w.due, repo, branch: branchOf(full), url: w.url, ...how },
    });
  }

  // ---------- the line ----------

  /** Starts what waits, as many as there is room for, and one at a time for each ticket and pull request. */
  pump(): void {
    if (this.closed) return;
    const { store, settings } = this.deps;
    const waiting = store.runs({ states: ["waiting"] }).reverse();
    if (waiting.length === 0) return;
    const working = store.runs({ states: ["working"] });
    const busy = new Set(working.map((r) => r.subject).filter((s) => s !== null));
    let room = settings.get().agentsAtOnce - working.length;
    const stopped = this.deps.stopped?.() === true;
    for (const r of waiting) {
      const row = store.automation(r.automationId);
      if (!row || (!row.on && !byHand(r))) {
        store.change(r.id, { state: "stopped", said: row ? "Turned off before it began" : "Deleted before it began" });
        continue;
      }
      if (stopped && row.fields.agent !== null) {
        if (r.said !== ALL_STOPPED) store.change(r.id, { said: ALL_STOPPED });
        continue;
      }
      if (room <= 0 || (r.subject !== null && busy.has(r.subject)) || this.going.has(r.id)) continue;
      room -= 1;
      if (r.subject !== null) busy.add(r.subject);
      const run = store.change(r.id, { state: "working" });
      this.drive(run, row, (c) => this.carryOut(c));
    }
    this.changed();
  }

  private drive(run: RunRow, row: AutomationRow, work: (c: Ctx) => Promise<void>): void {
    const { store } = this.deps;
    const stop = new AbortController();
    this.going.set(run.id, stop);
    void work({ run, row, f: row.fields, event: store.event(this.originalKey(run)), signal: stop.signal })
      .catch((err: unknown) => {
        if (this.closed) return; // it starts again next time
        if (err instanceof Later) return void store.change(run.id, { state: "waiting", said: err.message });
        if (err instanceof Ends) return void store.change(run.id, { state: err.state, said: err.message });
        if (stop.signal.aborted) return void store.change(run.id, { state: "stopped", said: "Stopped" });
        const plain = err instanceof AppError || err instanceof JiraError;
        if (!plain) console.error(`automation ${run.automationId} failed`, err);
        store.change(run.id, { state: "failed", said: plain ? (err as Error).message : "Something went wrong in the app. Try it again." });
      })
      .finally(() => {
        this.going.delete(run.id);
        if (this.closed) return;
        this.changed();
        // Not at once: what waits for something would ask again and again.
        if (store.run(run.id)?.state !== "waiting") this.pump();
      });
  }

  /** Only what works outside of a chat; a chat has its own stop. */
  stopRun(id: string): void {
    const { store } = this.deps;
    const going = this.going.get(id);
    if (going) going.abort();
    else if (["waiting", "needs"].includes(store.run(id)?.state ?? "")) store.change(id, { state: "stopped", said: "Stopped" });
    this.changed();
  }

  // ---------- what one does ----------

  private async carryOut(c: Ctx): Promise<void> {
    const w = c.run.subject === null ? null : this.deps.store.watched(c.run.subject);
    // Asked for by hand it is always read, also when the automation only reminds.
    if (c.run.data.pull && c.row.id === "review" && c.f.agent === null) c.f = { ...c.f, agent: "reviewer" };
    if (c.f.agent === null) return this.remind(c, w);
    switch (c.f.trigger.kind) {
      case "ticket":
      case "label":
        return this.ticket(c, w);
      case "check":
        return this.check(c, w);
      case "comment":
        return this.comments(c, w);
      case "mention":
        return this.mention(c, w);
      case "review":
        return this.review(c, w);
      case "conflict":
      case "commits":
        return this.onBranch(c, w);
      case "merged":
        return c.row.own ? this.freeWork(c, w) : this.merged(c, w);
      default:
        return this.freeWork(c, w);
    }
  }

  private needsUser(c: Ctx, said: string, details: Partial<DecisionKinds["note"]["details"]> & { text: string }, title: string, more: RunData = {}): void {
    const { store, decisions } = this.deps;
    const run = store.run(c.run.id)!;
    const key = `${run.subject ?? `automation:${c.row.id}`}|note|${run.id}:${randomUUID().slice(0, 8)}`;
    // First the run: opening the decision tells everybody to look.
    store.change(run.id, { state: "needs", said, data: { ...run.data, ...more, decisionKey: key } });
    decisions.open({ kind: "note", key, threadId: run.threadId, title, details: { yes: null, no: "Done", url: null, href: null, ...details } });
  }

  private remind(c: Ctx, w: Watched | null): void {
    const days = c.f.trigger.kind === "waiting" ? c.f.trigger.days : null;
    const what = w ? this.about(w) : c.f.title;
    const title = days !== null && isPull(w) ? `Pull request ${w.number} waits for ${plural(days, "day")} or more` : c.f.title;
    this.needsUser(c, `Reminded you: ${what}`, { text: [w && `${isPull(w) ? w.title : `${w.key} ${w.title}`}.`, c.event && `${c.event.who}: ${c.event.text}`, c.f.what].filter(Boolean).join("\n\n"), url: w?.url ?? null }, title);
  }

  private async ticket(c: Ctx, w: Watched | null): Promise<void> {
    const { jira, store, decisions } = this.deps;
    if (!isTicket(w)) throw new AppError("not_found", "This ticket is no longer there.");
    const full = await jira.ticket(w.key);
    if (full.phase === "done") throw new Ends("done", `${w.key} is finished already`);
    if (c.f.trigger.kind === "ticket" && !full.assignedToMe) throw new Ends("stopped", `${w.key} was given to someone else meanwhile`);
    const repo = c.f.repo ?? (await this.repoFor(full));
    const mode: ChatMode = c.f.stop === "change" ? "plan" : "auto";
    if (repo === null) {
      const key = `${ticketKey(w.key)}|ticket|${c.run.id}`;
      store.change(c.run.id, { state: "needs", said: `Which repo is ${w.key} for?`, data: { ...c.run.data, decisionKey: key } });
      await this.openTicket(key, { ...w, due: null }, { mode, agent: c.f.agent });
      if (!decisions.byKey(key)) throw new AppError("internal", "The ticket could not be put in the Inbox. Try it again.");
      return;
    }
    await this.chat(c, repo, { mode, from: { new: null }, title: `${full.key} ${full.title}`, said: `${this.who(c)} works on ${full.key}`, text: ticketText(full, c.f.what), ticket: full.key });
  }

  private async check(c: Ctx, w: Watched | null): Promise<void> {
    const { pulls, store } = this.deps;
    if (!isPull(w)) throw new AppError("not_found", "This pull request is no longer there.");
    const pull = await pulls.get(w);
    if (pull.state !== "open") throw new Ends("stopped", `Pull request ${w.number} is ${pull.state} meanwhile`);
    const failed = pull.checkList.filter((x) => x.state === "failed");
    if (failed.length === 0) throw new Ends("done", pull.headSha === c.event?.data.headSha ? `The checks of pull request ${w.number} are fine again` : `New commits came in on pull request ${w.number}; its checks are watched again`);
    if (this.notOurs(c, pull)) return;
    const tries = store.runs({ automationId: c.row.id, subject: w.key, since: pullSince(w) }).filter((r) => r.threadId !== null || r.id === c.run.id).length;
    if (tries > TRIES && !c.run.data.mayPush && !byHand(c.run)) {
      return this.needsUser(c, `Gave up on pull request ${w.number} after ${TRIES} tries`, { text: `${this.who(c)} tried ${TRIES} times to make the checks of “${w.title}” pass, and ${failed.map((x) => x.name).join(", ")} still fails.\n\nLook at the chat to see what was tried, or let it try again.`, yes: "Try again", no: "Leave it to me", url: pull.url }, `Checks still fail: ${w.title}`);
    }
    await this.freeBranch(c, pull);
    const logs = await Promise.all([...new Set(failed.map((x) => x.runId).filter((id) => id !== null))].slice(0, 3).map((id) => pulls.failedLog(pull, id)));
    const text = [
      `A check failed on my pull request ${pull.number}, “${pull.title}”: ${failed.map((x) => x.name).join(", ")}.`,
      c.f.what,
      `Find out why, fix the cause and not the check, run the same check here, and commit. Don't push: that is done for you. If the reason is not in this repo or not in this change, change nothing and say what it is.`,
      logs.flat().length > 0 ? logs.flat().map((l) => quote("log", `${l.job}\n${l.log}`)).join("\n") : "GitHub has no log of it: it comes from another service. Run the checks of this repo here to find out.",
    ].join("\n\n");
    await this.chat(c, pull, { mode: c.f.stop === "change" ? "plan" : "auto", from: { branch: pull.branch }, title: `Fix the checks of ${pull.title}`, said: `${this.who(c)} is fixing a failed check on ${pull.title}. Try ${Math.min(tries, TRIES)} of ${TRIES}`, text, source: "pr_watch", data: { headBefore: pull.headSha } });
  }

  /** Work on the branch of the pull request itself. */
  private async onBranch(c: Ctx, w: Watched | null): Promise<void> {
    const { pulls, store } = this.deps;
    if (!isPull(w)) throw new AppError("not_found", "This pull request is no longer there.");
    const pull = await pulls.get(w);
    if (pull.state !== "open") throw new Ends("stopped", `Pull request ${w.number} is ${pull.state} meanwhile`);
    const conflict = c.f.trigger.kind === "conflict";
    if (conflict && !["conflict", "checking"].includes(pull.mergeable)) throw new Ends("done", `Pull request ${w.number} has no conflict any more`);
    if (this.notOurs(c, pull)) return;
    const tries = store.runs({ automationId: c.row.id, subject: w.key, since: new Date(Date.now() - 24 * 3600_000).toISOString() }).filter((r) => r.threadId !== null || r.id === c.run.id).length;
    if (tries > TRIES && !byHand(c.run)) {
      return this.needsUser(c, `Gave up on pull request ${w.number} after ${TRIES} tries`, { text: `${this.who(c)} worked ${TRIES} times on “${w.title}” today, and it ${conflict ? "still has a conflict" : "changed again"}.\n\nLook at the chat to see what was tried, or let it try again.`, yes: "Try again", no: "Leave it to me", url: pull.url }, `${conflict ? "Still a conflict" : "Changed again"}: ${w.title}`);
    }
    await this.freeBranch(c, pull);
    const text = [
      conflict ? `My pull request ${pull.number}, “${pull.title}”, has a conflict with ${pull.base}.` : `${c.event?.who ?? "Somebody"} pushed new commits to my pull request ${pull.number}, “${pull.title}”.`,
      c.f.what,
      conflict ? `Merge origin/${pull.base} into this branch, solve each conflict so that both sides keep working, run the tests, and commit. Don't rebase. If it is not clear which side is right, change nothing and say what you need to know.` : "If something has to change, commit it. If not, change nothing and say so.",
      "Don't push: that is done for you.",
    ].join("\n\n");
    await this.chat(c, pull, { mode: c.f.stop === "change" ? "plan" : "auto", from: { branch: pull.branch }, title: `${conflict ? "Solve the conflict of" : "New commits on"} ${pull.title}`, said: `${this.who(c)} ${conflict ? "solves the conflict of" : "looks at new commits on"} ${pull.title}`, text, source: "pr_watch", data: { headBefore: pull.headSha } });
  }

  private async comments(c: Ctx, w: Watched | null): Promise<void> {
    const { pulls, store } = this.deps;
    if (!isPull(w)) throw new AppError("not_found", "This pull request is no longer there.");
    const messages = this.takeAlong(c);
    const pull = await pulls.get(w);
    if (pull.state !== "open") throw new Ends("stopped", `Pull request ${w.number} is ${pull.state} meanwhile`);
    const there = new Map((await pulls.comments(pull)).map((x) => [x.id, x]));
    const now = messages.filter((m) => there.has(m.data.comment!.id));
    if (now.length === 0) throw new Ends("stopped", "The comment was deleted meanwhile");
    // Somebody outside of the team can write anything: they get an answer from the user, never a change by itself.
    const strangers = now.some((m) => m.data.trusted !== true);
    const speaker = await this.speaker(c, pull);
    store.change(c.run.id, { said: `${this.who(c)} reads ${plural(now.length, "comment")} on ${pull.title}` });
    this.changed();
    const judged = await judgeComments(speaker, { subject: `${pull.title}\n\n${pull.text}`, messages: now, events: store.eventsOf(w.key), diff: await pulls.diff(pull) });
    if (!judged.change) return this.answer(c, w, now, judged, { mayPost: !strangers });
    if (strangers) return this.answer(c, w, now, { answer: "Thanks, I will look into it.", because: `They may be right: ${judged.task} Nothing was changed, because they are not part of the team of this repo` }, { mayPost: false });
    if (this.notOurs(c, pull)) return;
    await this.freeBranch(c, pull);
    const text = [
      `${names(now)} commented on my pull request ${pull.number}, “${pull.title}”:`,
      now.map((m) => quote("comment", `${m.who}${m.data.comment?.path ? ` on ${m.data.comment.path}, line ${m.data.comment.line ?? "?"}` : ""}: ${m.text}`)).join("\n"),
      `They are right, so change it: ${judged.task}`,
      c.f.what,
      "Do only this, run the tests, and commit. Don't push and don't answer them: that is done for you.",
    ].join("\n\n");
    await this.chat(c, pull, { mode: c.f.stop === "change" ? "plan" : "auto", from: { branch: pull.branch }, title: `Comments on ${pull.title}`, said: `${this.who(c)} changes ${pull.title} after ${plural(now.length, "comment")}`, text, source: "pr_watch", data: { headBefore: pull.headSha, change: judged.task } });
  }

  private async mention(c: Ctx, w: Watched | null): Promise<void> {
    const { pulls, jira, store } = this.deps;
    const [message] = this.takeAlong(c).slice(-1);
    if (!w || !message) throw new AppError("not_found", "This message is no longer there.");
    store.change(c.run.id, { said: `${this.who(c)} writes a reply to ${message.who}` });
    this.changed();
    if (isPull(w)) {
      const pull = await pulls.get(w);
      const speaker = await this.speaker(c, pull);
      return this.answer(c, w, [message], await draftReply(speaker, { subject: `${pull.title}\n\n${pull.text}`, message, events: store.eventsOf(w.key), diff: await pulls.diff(pull) }), { mayPost: false });
    }
    const full = await jira.ticket(w.key);
    const speaker = await this.speaker(c, c.f.repo ?? (await this.repoFor(full)));
    return this.answer(c, w, [message], await draftReply(speaker, { subject: `${full.key} ${full.title}\n\n${full.text}`, message, events: store.eventsOf(ticketKey(w.key)), diff: null }), { mayPost: false });
  }

  /** Posts it when the user let it, or lays it before them. */
  private async answer(c: Ctx, w: Watched, messages: readonly WatchEvent[], { answer, because }: Answer, { mayPost }: { mayPost: boolean }): Promise<void> {
    const { store, decisions, pulls } = this.deps;
    const last = messages.at(-1)!;
    const to = replyTo(w, last);
    const lately = store.runs({ automationId: c.row.id, subject: c.run.subject!, since: new Date(Date.now() - 3600_000).toISOString() }).filter((r) => r.said !== TOGETHER).length;
    const on = store.automation(c.row.id)?.on === true || byHand(c.run);
    if (mayPost && on && c.f.stop !== "change" && isPull(w) && w.relation === "own" && to.kind === "pull" && lately <= ANSWERS_AN_HOUR && (c.f.stop === "needed" || !store.run(c.run.id)!.data.pushed)) {
      await pulls.reply(to.ref, { text: answer, to: to.comment, commandId: `${c.run.id}:reply` });
      const after = store.run(c.run.id)!;
      store.change(c.run.id, { state: "done", said: `${this.who(c)} answered ${plural(messages.length, "comment")} on ${w.title}${after.data.pushed ? " and pushed a change" : ""}` });
      this.lookSoon();
      return;
    }
    const key = `${c.run.subject}|reply|${c.run.id}:${randomUUID().slice(0, 8)}`;
    store.change(c.run.id, { state: "needs", said: `Reply to ${last.who} is ready: ${this.about(w)}`, data: { ...store.run(c.run.id)!.data, decisionKey: key } });
    decisions.open({
      kind: "reply",
      key,
      projectId: isPull(w) ? await this.projectOf(w) : null,
      title: `${last.who} wrote about ${isPull(w) ? w.title : w.title}`,
      details: { from: last.who, message: messages.map((m) => m.text).join("\n\n").slice(0, 20_000), draft: answer, because, url: last.data.url ?? w.url, place: isPull(w) ? `Pull request ${w.number} in ${w.name}` : `${w.key} in Jira`, about: isPull(w) ? w.title : `${w.key}, ${w.title}`, by: this.who(c), to },
    });
  }

  private async review(c: Ctx, w: Watched | null): Promise<void> {
    const { pulls, store, decisions } = this.deps;
    const ref = isPull(w) ? w : c.run.data.pull;
    if (!ref) throw new AppError("not_found", "This pull request is no longer there.");
    const subject = pullKey(ref);
    const pull = await pulls.get(ref);
    if (pull.state !== "open") throw new Ends("stopped", `Pull request ${ref.number} is ${pull.state} meanwhile`);
    store.change(c.run.id, { said: `${this.who(c)} reads ${pull.title}` });
    this.changed();
    const diff = await pulls.diff(pull);
    const patches = patchesOf(diff);
    const projectId = await this.projectOf(pull);
    const touches = this.deps.touches(projectId ?? notHere(pull), patches).map(({ repo, text, sure }) => ({ repo, text, sure }));
    const found = await review(await this.speaker(c, pull), { subject: `${pull.title}\nby ${pull.author}\n\n${pull.text}`, diff, events: store.eventsOf(subject), touches: touches.map((x) => x.text) });
    c.signal.throwIfAborted();
    const key = `${subject}|review|${c.run.id}:${randomUUID().slice(0, 8)}`;
    const n = found.comments.length;
    store.change(c.run.id, { state: "needs", said: `Review of ${pull.title} is ready`, data: { ...c.run.data, pull: { host: pull.host, owner: pull.owner, name: pull.name, number: pull.number, title: pull.title, author: pull.author, url: pull.url }, decisionKey: key } });
    decisions.open({
      kind: "review",
      key,
      projectId,
      title: `Review ready: ${n === 0 ? "nothing to complain about" : `${plural(n, "comment")} to send`}`,
      details: { verdict: found.verdict, comments: found.comments.map((x, i) => ({ id: String(i + 1), ...x, ...marksOf(patches, x) })), url: pull.url, ref: { host: pull.host, owner: pull.owner, name: pull.name, number: pull.number }, title: pull.title, author: pull.author, headSha: pull.headSha, files: patches.length, explain: found.explain, partly: found.partly, plus: patches.reduce((sum, p) => sum + p.plus, 0), minus: patches.reduce((sum, p) => sum + p.minus, 0), branch: pull.branch, fork: pull.fork, own: this.deps.isMe(pull.host, pull.author), touches },
    });
  }

  /** What the team wrote about the repo is brought up to date, as one change the user reads. */
  private async merged(c: Ctx, w: Watched | null): Promise<void> {
    const { pulls, store, ruleWriter, jobs, notes } = this.deps;
    if (!isPull(w)) throw new AppError("not_found", "This pull request is no longer there.");
    store.change(c.run.id, { said: `${this.who(c)} looks at what ${w.title} changes for the pages, rules and skills of ${w.name}` });
    this.changed();
    const comments = await pulls.comments(w);
    // Words of strangers don't become rules of the team.
    const team = comments.filter((x) => x.text !== "" && x.trusted && !x.bot);
    const found = await notes.fold(jobs.asker("team pages", c.signal, true), w, { diff: await pulls.diff(w), comments: team, wish: c.f.what }, c.signal);
    if (found === null) return this.rulesFrom(c, w, await this.projectOf(w), comments, ruleWriter, jobs);
    if (found.pages.length === 0) throw new Ends("done", `Nothing had to change for the agents after ${w.title}`);
    this.needsUser(c, `Changes for ${w.name} in the skills repo are ready to read`, { text: found.said, yes: "Open the pull request", no: "Not now", files: found.pages }, `What agents should know about ${w.name} after ${w.title}`, { pages: found });
  }

  private async rulesFrom(c: Ctx, w: WatchedPull, projectId: string | null, all: Awaited<ReturnType<Pulls["comments"]>>, writer: RuleWriter, jobs: Jobs): Promise<void> {
    const { store } = this.deps;
    const comments = all.filter((x) => x.text !== "" && !x.bot && x.author.toLowerCase() !== w.account.login.toLowerCase());
    if (comments.length === 0) throw new Ends("done", `Nobody commented on ${w.title}, so there is nothing to learn`);
    if (projectId === null) throw new Ends("done", `${w.name} is not on this computer, so no rules were suggested`);
    let job;
    try {
      job = writer.start(`${c.run.id}:rules`, projectId, { kind: "learn", text: "" }, [{ pull: w, comments }]);
    } catch (err) {
      if (err instanceof AppError && err.code === "busy") throw new Later("Waits: the rule writer is busy with something else");
      throw err;
    }
    const done = (await jobs.ended(job.id)) as Awaited<ReturnType<Jobs["ended"]>> & { result: { adds: { lines: string }[]; said: string } | null };
    if (done.status !== "done" || !done.result) throw new AppError("internal", done.error ?? "The rule writer was stopped.");
    const lines = done.result.adds.reduce((n, a) => n + a.lines.split("\n").length, 0);
    if (lines === 0) throw new Ends("done", `Learned from ${w.title}: no new rule is needed`);
    this.needsUser(c, `Suggested ${plural(lines, "new line")} for the rules of ${w.name}`, { text: `${done.result.said}\n\n${done.result.adds.map((a) => a.lines).join("\n")}`, href: `/skills/rules/${encodeURIComponent(projectId)}/writer` }, `New ${lines === 1 ? "line" : "lines"} for the rules of ${w.name}`);
  }

  /** What the user described in their own words. */
  private async freeWork(c: Ctx, w: Watched | null): Promise<void> {
    const repo = c.f.repo ?? (isPull(w) ? w : null);
    if (repo === null) throw new AppError("bad_request", "This automation has no repo. Open Edit and pick one.");
    const text = [c.f.what, isPull(w) && c.event ? quote("happened", `${c.event.who}: ${c.event.text}\nPull request ${w.number}: ${w.title}`) : "", c.f.stop === "change" ? "" : `Work on a branch of your own and commit when it is done. Don't push${c.f.opensPull ? " and don't open a pull request" : ""}: that is done for you. If there is nothing to do, change nothing and say so. When the result is something to read, like a report, make it an artifact instead of a file in the repo.`].filter(Boolean).join("\n\n");
    await this.chat(c, repo, { mode: c.f.stop === "change" ? "plan" : "auto", from: { new: null }, title: c.f.title, said: `${this.who(c)} works: ${c.f.title}`, text, source: "schedule" });
  }

  // ---------- with a chat ----------

  private async chat(c: Ctx, repo: RepoName, chat: { mode: ChatMode; from: ChatFrom; title: string; text: string; said: string; source?: RunSource; data?: RunData; ticket?: string }): Promise<void> {
    const { store, hands, chats } = this.deps;
    const { host, owner, name } = repo;
    const data = { ...c.run.data, ...chat.data };
    // Tries on the same pull request go on in one chat, so it knows what it did before.
    const before = "branch" in chat.from && c.run.subject !== null ? store.runs({ automationId: c.row.id, subject: c.run.subject }).find((r) => r.id !== c.run.id && r.threadId !== null)?.threadId : null;
    const old = before ? chats.getThread(before) : null;
    let threadId: string;
    if (old && old.deletedAt === null && old.archivedAt === null && old.mode === chat.mode) {
      threadId = old.id;
      store.change(c.run.id, { threadId, said: chat.said, data });
      await hands.say(threadId, chat.text, c.run.id);
    } else {
      const known = chats.threadOfCommand(c.run.id);
      threadId = known ?? (await hands.startIn({ host, owner, name }, { commandId: c.run.id, mode: chat.mode, agent: c.f.agent, from: chat.from, text: chat.text, attachments: [], title: chat.title.slice(0, 120), source: chat.source ?? "schedule", ticket: chat.ticket ?? null })).threadId;
      store.change(c.run.id, { threadId, said: chat.said, data });
    }
    this.changed();
  }

  /** The answer in a chat ended, or something else happened to it. */
  private async settle(threadId: string): Promise<void> {
    const { store, chats } = this.deps;
    const run = store.runOfThread(threadId);
    if (!run || this.settling.has(run.id) || this.going.has(run.id)) return;
    const row = store.automation(run.automationId);
    const thread = chats.getThread(threadId);
    const end = (state: "stopped" | "failed" | "done", said: string) => {
      store.change(run.id, { state, said });
      this.changed();
      this.pump();
    };
    if (!row) return end("stopped", "The automation was deleted");
    if (!thread || thread.deletedAt !== null) return end("stopped", "The chat was deleted");
    const last = this.answerTo(run, threadId);
    if (!last || !["completed", "failed", "interrupted", "cancelled"].includes(last.status)) return;
    if (last.status === "failed" && last.errorClass === "usage_limit") return; // it goes on later
    if (last.status === "interrupted" && last.stopRequestedAt === null) return; // the app was closed; the chat goes on by itself
    if (last.status !== "completed") return end(last.status === "failed" ? "failed" : "stopped", last.status === "failed" ? (last.errorText ?? "The chat stopped because something went wrong. Open it to see what") : "You stopped it in the chat");
    this.settling.add(run.id);
    this.drive(store.change(run.id, { chatRunId: last.id }), row, async (c) => {
      try {
        await this.finish(c, thread);
      } finally {
        this.settling.delete(run.id);
      }
    });
  }

  /** The newest answer that belongs to this run: the one to its message, or one that went on from there. */
  private answerTo(run: RunRow, threadId: string): Run | null {
    const { chats } = this.deps;
    const runs = chats.getSnapshot(threadId)?.runs ?? [];
    const sent = this.deps.store.chatRunOf(run.id);
    const from = runs.findIndex((r) => r.id === sent);
    if (from < 0) return null;
    let last = runs[from]!;
    for (const r of runs.slice(from + 1)) if (r.continuationOfRunId === last.id) last = r;
    return last;
  }

  private async finish(c: Ctx, thread: Thread): Promise<void> {
    const { store } = this.deps;
    const w = c.run.subject === null ? null : store.watched(c.run.subject);
    const about = w ? this.about(w) : c.f.title;
    if (thread.mode === "plan") throw new Ends("done", `${this.who(c)} wrote a plan for ${about}`);
    const pushed = await this.ship(c, thread, w, about);
    if (pushed === null) return; // it waits for the user
    if (c.f.trigger.kind === "comment" && isPull(w)) {
      const messages = this.taken(c);
      const said = this.lastWords(thread.id);
      const answer = await answerAfterChange(await this.speaker(c, w), { messages, said, commits: pushed.log || "Nothing was changed." });
      return this.answer({ ...c, run: store.run(c.run.id)! }, w, messages, answer, { mayPost: true });
    }
    if (!pushed.sent) {
      const conflict = c.f.trigger.kind === "conflict";
      if (c.f.trigger.kind !== "check" && !conflict) {
        const [made] = this.deps.artifacts.list({ threadId: thread.id }).filter((a) => a.updatedAt >= c.run.createdAt);
        if (made) {
          store.change(c.run.id, { data: { ...store.run(c.run.id)!.data, href: `/artifacts/${encodeURIComponent(made.id)}` } });
          throw new Ends("done", `${this.who(c)} made “${made.title}”: ${about}`);
        }
        throw new Ends("done", `${this.who(c)} is done and changed nothing in the repo: ${about}`);
      }
      return this.needsUser(c, `${conflict ? "Conflict not solved" : "No fix for the checks"} of ${about}`, { text: `${this.who(c)} looked at the ${conflict ? "conflict" : "failed checks"} of “${isPull(w) ? w.title : about}” and changed nothing. It says:\n\n${this.lastWords(thread.id)}`, yes: "Try again", no: "Leave it to me", url: w?.url ?? null }, `${conflict ? "Still a conflict" : "Checks still fail"}: ${about}`);
    }
    throw new Ends("done", pushed.pull !== null ? `${this.who(c)} opened pull request ${pushed.pull}: ${thread.title}` : `${this.who(c)} pushed ${plural(pushed.commits, "commit")} to ${thread.branch}`);
  }

  /** Sends what was committed. Null = the user is asked first. */
  private async ship(c: Ctx, thread: Thread, w: Watched | null, about: string): Promise<{ sent: boolean; commits: number; log: string; pull: number | null } | null> {
    const { store, hands, pulls } = this.deps;
    const data = store.run(c.run.id)!.data;
    // Work that began because of a pull request can still have a branch of its own.
    const opens = c.f.opensPull && !(isPull(w) && thread.branch === w.branch);
    if (thread.worktreePath === null) return { sent: false, commits: 0, log: "", pull: null };
    const state = await stateOf(thread.worktreePath, data.headBefore ?? null);
    const sent = data.pushed !== undefined;
    if (state.ahead === 0 && !sent) {
      if (state.dirty === 0) return { sent: false, commits: 0, log: "", pull: null };
      this.needsUser(c, `${this.who(c)} left changes that are not committed: ${about}`, { text: `${this.who(c)} changed ${plural(state.dirty, "file")} for “${about}” and did not commit. Look at the chat and tell it what to do.` }, `Not finished: ${about}`);
      return null;
    }
    const on = store.automation(c.row.id)?.on === true || byHand(c.run);
    // The user wrote in the chat, or in the automation itself, that nothing should be sent.
    const keeps = this.deps.keeps?.(thread.id) === true || (opens && saysKeep(c.f.what));
    if (!sent && !data.mayPush && (c.f.stop === "push" || !on || keeps)) {
      this.needsUser(c, `Asks before it pushes: ${about}`, { text: `${this.who(c)} is done with “${about}” and made ${plural(state.ahead, "commit")}:\n\n${state.subjects.map((s) => `- ${s}`).join("\n")}\n\n${this.lastWords(thread.id)}`, yes: opens ? "Push and open a pull request" : "Push", no: "Not now" }, `Push the changes for ${about}?`);
      return null;
    }
    if (state.ahead > 0) await hands.push(thread.id);
    store.change(c.run.id, { data: { ...store.run(c.run.id)!.data, pushed: state.head } });
    let pull: number | null = null;
    if (opens) {
      const repo = await this.repoOf(thread.projectId);
      if (!repo) throw new AppError("conflict", "This repo is not on GitHub, so no pull request can be opened.");
      const made = await pulls.create(repo, { branch: thread.branch!, base: thread.baseRef ?? (await stateOf.main(thread.worktreePath)), title: thread.title, text: [this.lastWords(thread.id), isTicket(w) ? w.url : ""].filter(Boolean).join("\n\n"), draft: false }, `${c.run.id}:pull`);
      pull = made.number;
    }
    this.lookSoon();
    return { sent: true, commits: Math.max(state.ahead, 1), log: state.log, pull };
  }

  private lastWords(threadId: string): string {
    return (this.deps.chats.latestOfType(threadId, "assistant_message")?.text ?? "").trim().slice(0, 10_000);
  }

  // ---------- the user's answers ----------

  runOfDecision(key: string): RunRow | null {
    return this.deps.store.runs({ states: ["needs"] }).find((r) => r.data.decisionKey === key) ?? null;
  }

  private async sendReply(d: { key: string; details: DecisionKinds["reply"]["details"]; createdAt: string }, a: DecisionKinds["reply"]["answer"]): Promise<void> {
    const { jira, pulls, decisions, store } = this.deps;
    const run = this.runOfDecision(d.key);
    if (a.choice === "skip") return void (run && this.ended(run, "stopped", `You skipped the reply to ${d.details.from}`));
    const text = (a.text ?? d.details.draft).trim();
    if (text === "") throw new AppError("bad_request", "Write something first.");
    const { to } = d.details;
    const gone = () => {
      const reason = `${d.details.from} deleted the message meanwhile, so nothing was sent.`;
      decisions.close(d.key, reason);
      return new AppError("conflict", reason);
    };
    if (to.kind === "pull") {
      const there = await pulls.comments(to.ref);
      if (!there.some((x) => x.id === to.comment.id)) throw gone();
      await pulls.reply(to.ref, { text, to: to.comment, commandId: `${d.key}:send` });
    } else {
      const there = await jiraWords(jira.comments(to.key));
      if (!there.some((x) => x.id === to.commentId)) throw gone();
      // Sent before, but the app stopped before it was written down.
      const sent = there.some((x) => x.mine && x.text.trim() === text && Date.parse(x.at) >= Date.parse(d.createdAt));
      if (!sent) await jiraWords(jira.comment(to.key, text));
    }
    if (run) this.ended(run, "done", `You answered ${d.details.from}: ${d.details.about}`);
    this.lookSoon();
  }

  private async startTicket(d: { key: string; details: DecisionKinds["ticket"]["details"] }, a: DecisionKinds["ticket"]["answer"]): Promise<void> {
    const { jira, store, hands, decisions } = this.deps;
    const run = this.runOfDecision(d.key);
    const { key, agent, mode } = d.details;
    if (a.choice === "skip") return void (run && this.ended(run, "stopped", `You left ${key} for later`));
    const full = await jiraWords(jira.ticket(key));
    if (!full.assignedToMe || full.phase === "done") {
      const reason = full.phase === "done" ? `${key} was finished meanwhile, so nothing was started.` : `${key} was given to ${full.assignee ?? "nobody"} meanwhile, so nothing was started.`;
      decisions.close(d.key, reason);
      throw new AppError("conflict", reason);
    }
    const repo = a.repo!;
    store.setRepoOfTicket(key, repo);
    const row = run && store.automation(run.automationId);
    const start = (branch: string | null) => hands.startIn(repo, { commandId: run?.id ?? d.key, mode, agent, from: { new: branch }, text: ticketText(full, row?.fields.what ?? ""), attachments: [], title: `${full.key} ${full.title}`.slice(0, 120), source: run ? "schedule" : "user", ticket: full.key });
    const { threadId } = await start(d.details.branch).catch((err: unknown) => {
      // There is a branch with this name from an earlier try: it gets another one.
      if (err instanceof AppError && /already a branch/.test(err.message)) return start(null);
      throw err;
    });
    decisions.link(d.key, threadId);
    if (run) store.change(run.id, { state: "working", threadId, said: `${agent ? titleOf(agent) : "Claude"} works on ${key}` });
    this.changed();
  }

  private async answerNote(key: string, choice: "yes" | "no"): Promise<void> {
    const { store, notes } = this.deps;
    const run = this.runOfDecision(key);
    if (!run) return;
    if (choice === "no") return this.ended(run, "done", run.said);
    const row = store.automation(run.automationId);
    if (!row) throw new AppError("not_found", "This automation was deleted meanwhile.");
    if (run.data.pages) {
      const w = store.watched(run.subject!);
      if (!isPull(w)) throw new AppError("not_found", "This pull request is no longer there.");
      try {
        const { url } = await notes.send(`${run.id}:pages`, w, run.data.pages);
        store.change(run.id, { data: { ...run.data, href: url } });
        return this.ended(store.run(run.id)!, "done", `You opened a pull request with what agents should know about ${w.name}`);
      } catch (err) {
        if (!(err instanceof AppError) || err.message !== CHANGED) throw err;
        this.deps.decisions.close(key, CHANGED);
        store.change(run.id, { state: "waiting", said: "Waits: it is written again", data: {} });
        this.pump();
        throw err;
      }
    }
    // Done in the chat: only what comes after is left. Else it starts over.
    const thread = run.threadId === null ? null : this.deps.chats.getThread(run.threadId);
    const data = { ...run.data, mayPush: true };
    if (thread && run.said.startsWith("Asks before it pushes")) this.drive(store.change(run.id, { state: "working", data }), row, (c) => this.finish(c, thread));
    else {
      store.change(run.id, { state: "done" });
      store.addRun({ id: randomUUID(), automationId: run.automationId, eventKey: `now:${randomUUID()}:${this.originalKey(run)}`, subject: run.subject, said: "Waits: tries again" });
      this.pump();
    }
    this.changed();
  }

  ended(run: RunRow, state: "done" | "stopped", said: string): void {
    this.deps.store.change(run.id, { state, said });
    this.changed();
  }

  /** What a run waited for went away by itself. */
  private lookAtDecisions(): void {
    const { store, decisions } = this.deps;
    for (const r of store.runs({ states: ["needs"] })) {
      const d = r.data.decisionKey === undefined ? null : decisions.byKey(r.data.decisionKey);
      if (d?.status === "gone") this.ended(r, "stopped", d.goneReason ?? "No longer needed");
    }
  }

  private again(eventKey: string, reason: string): void {
    const { store, decisions } = this.deps;
    for (const r of store.runs({ states: ["needs"] })) {
      if (r.eventKey !== eventKey && !r.data.also?.includes(eventKey)) continue;
      if (r.data.decisionKey) {
        const key = r.data.decisionKey;
        store.change(r.id, { state: "waiting", said: "Waits: the message was changed", data: { ...r.data, decisionKey: undefined! } });
        decisions.close(key, reason);
      }
    }
  }

  /** The user wrote there themselves, so a drafted reply in the same place is no longer needed. */
  private answeredElsewhere(e: Omit<WatchEvent, "seenAt">): void {
    const thread = (c: WatchEvent["data"]["comment"]) => (c?.kind === "line" ? (c.replyTo ?? c.id) : "talk");
    for (const d of this.deps.decisions.about(e.subject)) {
      if (d.kind !== "reply" || d.createdAt > e.at) continue;
      if (d.details.to.kind === "ticket" || thread({ path: null, line: null, ...d.details.to.comment }) === thread(e.data.comment)) this.deps.decisions.close(d.key, "You answered this yourself meanwhile.");
    }
  }

  // ---------- by hand ----------

  /** Does it once for the newest thing it fits. Says what it began with. */
  async runNow(id: string, commandId: string): Promise<{ said: string; started: boolean }> {
    const { store } = this.deps;
    const row = store.automation(id);
    if (!row) throw new AppError("not_found", "This automation was deleted. Reload the page.");
    const t = row.fields.trigger;
    const start = (subject: string | null, eventKey: string, what: string) => {
      const key = `now:${commandId}:${eventKey}`;
      store.addRun({ id: randomUUID(), automationId: id, eventKey: key, subject, said: `Waits: ${what}` });
      this.pump();
      this.changed();
      return { said: `Started: ${what}`, started: true };
    };
    if (store.runs({ automationId: id }).some((r) => r.eventKey.startsWith(`now:${commandId}:`))) return { said: "Started", started: true };
    if (t.kind === "time") return start(null, "time", row.fields.title);
    await this.deps.watcher.look();
    const active = new Set(store.runs({ states: ["waiting", "working", "needs"], automationId: id }).map((r) => r.subject));
    const open = store.allOpen().filter((w) => !active.has(isPull(w) ? w.key : ticketKey(w.key)) && (row.fields.repo === null || !isPull(w) || repoKey(w) === repoKey(row.fields.repo)));
    const nothing = (said: string) => ({ said, started: false });
    if (t.kind === "waiting") {
      const w = open.find((x) => isPull(x) && x.relation === "own" && Date.now() - Date.parse(x.updatedAt) >= t.days * 24 * 3600_000) as WatchedPull | undefined;
      return w ? start(pullKey(w), "waiting", this.about(w as Watched)) : nothing(`None of your pull requests waits for ${plural(t.days, "day")}.`);
    }
    if (t.kind === "merged") {
      const events = store.recentEvents("merged").filter((e) => this.fits(row.fields, e, store.watched(e.subject)));
      return events[0] ? start(events[0].subject, events[0].key, this.about(store.watched(events[0].subject))) : nothing("None of your pull requests was merged lately.");
    }
    if (t.kind === "closed") {
      const e = store.recentEvents("closed").find((x) => this.fits(row.fields, x, store.watched(x.subject)));
      return e ? start(e.subject, e.key, this.about(store.watched(e.subject))) : nothing("None of your pull requests was closed lately.");
    }
    for (const w of open) {
      const subject = isPull(w) ? w.key : ticketKey(w.key);
      const events = store.eventsOf(subject);
      const fits = events.findLast((e) => this.fits(row.fields, e, w));
      // Only what is still so: a check that fails now, words nobody answered since.
      const stillSo = fits && (fits.kind === "check" ? isPull(w) && w.checks === "failed" : fits.kind === "comment" ? !events.some((e) => e.data.mine && e.at > fits.at) : fits.kind === "conflict" ? isPull(w) && w.mergeable === "conflict" : fits.kind === "approved" ? isPull(w) && w.review === "approved" : fits.kind === "review" ? isPull(w) && w.relation === "review" : true);
      if (stillSo) return start(subject, fits.key, this.about(w));
    }
    return nothing({ ticket: "No open ticket is assigned to you.", label: "None of your tickets has this label.", check: "No check fails on your pull requests.", conflict: "None of your pull requests has a conflict.", commits: "Nobody else pushed to your pull requests.", approved: "None of your pull requests is approved.", comment: "There is no comment on your pull requests that waits for an answer.", review: "Nobody waits for your review.", mention: "Nobody waits for your answer." }[t.kind]);
  }

  /** The user wants a reply to the last message there, also when the switch is off. */
  draftFor(subject: string, commandId: string): void {
    const { store } = this.deps;
    const message = store.eventsOf(subject).findLast((e) => e.kind === "comment" && !e.data.mine && e.text !== "");
    if (!message) throw new AppError("conflict", "Nobody else wrote something here, so there is nothing to answer.");
    if (store.runs({ subject, states: ["waiting", "working"] }).some((r) => r.automationId === MENTION)) return;
    store.addRun({ id: randomUUID(), automationId: MENTION, eventKey: `now:${commandId}:${message.key}`, subject, said: `Waits: a reply to ${message.who}` });
    this.pump();
    this.changed();
  }

  /**
   * The user asks for it now, whether the automation is on or not. A new one takes the place of one that waits for an answer.
   * The chat with changes that were not sent goes along; which comments it was about does not, their numbers begin again.
   */
  readPull(pull: NonNullable<RunData["pull"]>, commandId: string): void {
    const { store, decisions } = this.deps;
    const subject = pullKey(pull);
    const eventKey = `now:${commandId}:review`;
    const runs = store.runs({ subject }).filter((r) => r.automationId === "review");
    if (runs.some((r) => r.eventKey === eventKey || ["waiting", "working"].includes(r.state))) return;
    for (const r of runs.filter((x) => x.state === "needs")) {
      this.ended(r, "stopped", `It is read again: ${pull.title}`);
      if (r.data.decisionKey) decisions.close(r.data.decisionKey, "The pull request is read again. The new review comes in a few minutes.");
    }
    store.addRun({ id: randomUUID(), automationId: "review", eventKey, subject, said: `Waits: ${nameOfPull(pull)}`, data: { pull, ...(runs[0]?.data.fix && runs[0].data.pushed === undefined ? { fix: { ...runs[0].data.fix, commentIds: [] } } : {}) } });
    this.pump();
    this.changed();
  }

  turn(id: string, on: boolean): void {
    const { store } = this.deps;
    const row = store.automation(id);
    if (!row) throw new AppError("not_found", "This automation was deleted. Reload the page.");
    if (on && row.fields.trigger.kind === "time") store.setNext(id, nextTime(row.fields.trigger, new Date()).toISOString());
    if (on && needsRepo(row.fields.trigger) && row.fields.agent !== null && row.fields.repo === null) throw new AppError("bad_request", "Pick a repo for it first, under Edit.");
    store.turn(id, on);
    this.changed();
    if (on) this.lookSoon();
    else this.pump();
  }

  remove(id: string): void {
    const { store, decisions } = this.deps;
    store.removeAutomation(id);
    for (const r of store.runs({ automationId: id, states: ["waiting", "working", "needs"] })) {
      this.going.get(r.id)?.abort();
      store.change(r.id, { state: "stopped", said: "The automation was deleted" });
      if (r.data.decisionKey) decisions.close(r.data.decisionKey, "The automation was deleted.");
    }
    this.changed();
  }

  // ---------- small things ----------

  private who(c: Ctx): string {
    return c.f.agent === null ? "Z7 Code" : titleOf(c.f.agent);
  }
  about(w: Watched | null): string {
    return !w ? "something" : isPull(w) ? nameOfPull(w) : `${w.key}, ${w.title}`;
  }
  private originalKey(run: RunRow): string {
    return byHand(run) ? run.eventKey.split(":").slice(2).join(":") : run.eventKey;
  }

  /** All that waits for the same answer, so it is written once. */
  private takeAlong(c: Ctx): WatchEvent[] {
    const { store } = this.deps;
    const others = store.runs({ automationId: c.row.id, subject: c.run.subject!, states: ["waiting"] }).filter((r) => r.id !== c.run.id);
    for (const r of others) store.change(r.id, { state: "done", said: TOGETHER });
    const also = [...(c.run.data.also ?? []), ...others.map((r) => this.originalKey(r))];
    c.run = store.change(c.run.id, { data: { ...c.run.data, also } });
    return this.taken(c);
  }
  private taken(c: Ctx): WatchEvent[] {
    return [this.originalKey(c.run), ...(c.run.data.also ?? [])]
      .map((k) => this.deps.store.event(k))
      .filter((e) => e !== null)
      .sort((a, b) => a.at.localeCompare(b.at));
  }

  /** The branch is in somebody's copy of the repo: it can't be changed from here. */
  private notOurs(c: Ctx, pull: Pull): boolean {
    if (!pull.fork) return false;
    this.needsUser(c, `Can't change ${pull.title} from here`, { text: `The branch of “${pull.title}” is in another copy of the repo (a fork), and Z7 Code only works on branches of the repo itself. Please do this one yourself.`, url: pull.url }, `Needs you: ${pull.title}`);
    return true;
  }

  /** One agent at a time on a branch, also when the other one is in a chat of the user. */
  private async freeBranch(c: Ctx, pull: Pull): Promise<void> {
    const { chats, hands } = this.deps;
    const projectId = await this.projectOf(pull);
    if (projectId === null) return;
    const other = chats.listThreads({ projectId }).find((t) => t.branch === pull.branch && ["running", "queued", "waiting"].includes(t.runState));
    if (other) throw new Later(`Waits: the chat “${other.title}” works on this branch`);
    await hands.refresh(projectId);
    c.signal.throwIfAborted();
  }

  async projectOf(repo: RepoName): Promise<string | null> {
    return (await this.deps.hands.here()).find((h) => repoKey(h.repo) === repoKey(repo))?.projectId ?? null;
  }
  /** The user works on this ticket there; the next of the same project most likely too. */
  async worksIn(key: string, projectId: string): Promise<void> {
    const repo = await this.repoOf(projectId);
    if (repo) this.deps.store.setRepoOfTicket(key, repo);
  }
  private async repoOf(projectId: string): Promise<RepoName | null> {
    return (await this.deps.hands.here()).find((h) => h.projectId === projectId)?.repo ?? null;
  }

  /** The user said it before, its text names one, or there is only one. */
  async repoFor(t: { key: string; title: string; text: string; labels: string[] }): Promise<RepoName | null> {
    const known = this.deps.store.repoOfTicket(t.key);
    if (known) return known;
    const here = await this.deps.hands.here();
    const words = `${t.title}\n${t.text}\n${t.labels.join("\n")}`.toLowerCase();
    const named = here.filter((h) => new RegExp(`(^|[^\\w-])${h.repo.name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`).test(words));
    return named.length === 1 ? named[0]!.repo : here.length === 1 ? here[0]!.repo : null;
  }

  private async speaker(c: Ctx, repo: RepoName | null): Promise<Speaker> {
    const { agents, rules, jobs, chats } = this.deps;
    const projectId = repo === null ? null : await this.projectOf(repo);
    const at = projectId ?? (repo === null ? null : notHere(repo));
    const root = projectId === null ? null : (chats.getProject(projectId)?.rootPath ?? null);
    const told = rules.forAgents(at);
    return { ask: jobs.asker("automations", c.signal, true), knows: `${agents.snapshot(at, c.f.agent!).instructions}\n\n${told.text}`.trim(), wish: c.f.what, readIn: root, alsoRead: told.readFolders };
  }
}

const byHand = (r: RunRow) => r.eventKey.startsWith("now:");
/** Tries are counted from the last time the checks were fine. */
const pullSince = (w: WatchedPull) => w.okAt ?? "1970";
const names = (messages: readonly WatchEvent[]) => [...new Set(messages.map((m) => m.who))].join(" and ");
const replyTo = (w: Watched, e: WatchEvent): ReplyTo => (isPull(w) ? { kind: "pull", ref: { host: w.host, owner: w.owner, name: w.name, number: w.number }, comment: { id: e.data.comment!.id, kind: e.data.comment!.kind, replyTo: e.data.comment!.replyTo } } : { kind: "ticket", key: w.key, commentId: e.key.slice("jira:".length) });
const branchOf = (t: { key: string; title: string }) => branchFrom(`${t.key} ${t.title}`, 7) || "ticket";
const ticketText = (t: { key: string; title: string; text: string; url: string }, wish: string) => [`Work on the ticket ${t.key}, “${t.title}”, which is assigned to me.`, wish, quote("ticket", `${t.key} ${t.title}\n${t.url}\n\n${t.text}`)].filter(Boolean).join("\n\n");

/** Jira's problem in the words of the page. */
const jiraWords = <T>(work: Promise<T>): Promise<T> =>
  work.catch((err: unknown) => {
    throw err instanceof JiraError ? new AppError(err.problem === "unreachable" || err.problem === "busy" ? "busy" : "conflict", err.message) : err;
  });

/** What stands at a comment, so it is found again after the next push. */
function marksOf(patches: readonly Patch[], { path, line }: { path: string; line: number }): { code: string; before: string | null; after: string | null } | null {
  const patch = patches.find((p) => p.path === path);
  const diff = patch && diffOf(patch);
  const found = diff?.state === "lines" ? markedAt(diff.lines, { side: "now", line, from: null }) : null;
  return found && { code: found.code, before: found.before, after: found.after };
}

/** What is in a chat's folder and not on GitHub yet. */
export async function stateOf(path: string, since: string | null): Promise<{ dirty: number; ahead: number; head: string; subjects: string[]; log: string }> {
  const out = async (args: string[]) => {
    const r = await git(path, args, { timeoutMs: 30_000 });
    return r.code === 0 ? r.stdout.trim() : null;
  };
  const dirty = await out(["status", "--porcelain"]);
  const subjects = await out(["log", "--format=%s", "-n50", "HEAD", "--not", "--remotes"]);
  const known = since !== null && /^[0-9a-f]{40}$/.test(since) && (await out(["cat-file", "-e", `${since}^{commit}`])) !== null;
  const log = await out(["log", "--stat", "--format=%s%n%b", "-n20", ...(known ? [`${since}..HEAD`] : ["HEAD", "--not", "--remotes"])]);
  const list = subjects?.split("\n").filter(Boolean) ?? [];
  return { dirty: dirty?.split("\n").filter(Boolean).length ?? 0, ahead: list.length, head: (await out(["rev-parse", "HEAD"])) ?? "", subjects: list, log: log ?? "" };
}
stateOf.main = async (path: string): Promise<string> => {
  const r = await git(path, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  return r.code === 0 ? r.stdout.trim().replace(/^origin\//, "") : "main";
};
