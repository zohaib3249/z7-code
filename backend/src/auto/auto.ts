import { WITHOUT_REPO } from "../../../shared/withoutRepo.ts";
import { DIRECT } from "../tools/direct.ts";
import type { ChatMode } from "../../../shared/work.ts";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { type AutoHelper, type AutoKind, type AutoLine, type AutoRound, type AutoStage, type AutoStep, type AutoStop, type AutoView, STAGES, stepId, stepName, STOPS } from "../../../shared/auto.ts";
import type { RepoName } from "../../../shared/work.ts";
import type { ChatBus } from "../chats/bus.ts";
import type { Checklist } from "../checklist/checklist.ts";
import { ACTIVE_RUN_STATUSES, type ChatStore, threadNotFound } from "../chats/store.ts";
import type { ChatEvent, HelperPayload, Item, Run, Thread, ToolPayload } from "../chats/types.ts";
import type { Branches } from "../git/branches.ts";
import type { Snapshots } from "../git/snapshots.ts";
import { readCommandLine } from "../guardrails/shell.ts";
import type { Decisions } from "../inbox/decisions.ts";
import type { DecisionKinds } from "../inbox/types.ts";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import { KeyedLock } from "../lib/keyedLock.ts";
import type { ToolCall, ToolVerdict } from "../providers/types.ts";
import type { HelperDesk } from "../runs/helpers.ts";
import type { ChatPull } from "../pull/chatPull.ts";
import type { PullTask, PullView } from "../pull/types.ts";
import { readOnly, refusedCommand } from "../runs/readOnly.ts";
import type { RunManager } from "../runs/RunManager.ts";
import { OwnToolError, type OwnTool } from "../tools/ownServer.ts";
import { ADD_FOLDER } from "../workspace/folders.ts";
import { Kept } from "./kept.ts";
import { besideNote, END, END_HERE, foundChanges, goOnText, NEXT, type Report, reportTool, ROUND_TEXT, stepsTool, type Wanted, TAKEN, TAKEN_NOTE, WHO } from "./words.ts";

const LOOK_MS = 20_000;
const TRIES = 3;
/** How often the lead is asked to go on when it ends without saying that a step is over. */
const NUDGES = 2;
const SENT_BACK = 2;
/** How a round ended that the user took over, before that was kept by itself. */
const TAKEN_BEFORE = "You took it over from here.";
const DOCUMENT = /\.(md|markdown|rst|adoc)$/i;
/** GitHub needs a moment until the checks of a new commit are in its list. */
const SETTLE_MS = 20_000;
const NO_CHECKS_MS = 2 * 60_000;
const TOO_LONG_MS = 60 * 60_000;
/** Closed for longer than this without going on: it doesn't by itself any more. */
const RESTART_MS = 60_000;

/** `repo` = how it is called in words, "" for the chat's own. `id` = the thread it belongs to, `path` = the folder inside its one; in older ones that is the chat, and `repo`. `at` = its branch on GitHub. */
interface Sent {
  repo: string;
  number: number;
  id?: string;
  path?: string;
  at?: string;
}
interface Work {
  id: string;
  path: string;
  rel: string;
  view: PullView;
}

interface Data {
  steps: AutoStep[];
  /** The agent made the list for this work. */
  picked?: boolean;
  why: string | null;
  helpers: Record<string, string>;
  /** How often the tests failed since the user was last asked. */
  tries: number;
  gaveUp: boolean;
  nudges: number;
  goes: number;
  /** How often it was sent back to points of the user that are open. */
  sentBack?: number;
  lines: number;
  pausedAt: string | null;
  /** The user started a plan of this round. */
  planned: boolean;
  /** Something was said about the tests. `tree` = how the files were then; null = nothing was tested. */
  tests: { tree: string | null } | null;
  reviewed: boolean;
  title: string;
  text: string;
  /** Its key among the decisions, while it waits for the user. */
  ask: string | null;
  mayOpen: boolean;
  /** It ended without sending anything, because the user wants it so. */
  kept?: boolean;
  /** The user leads from here: no steps by themselves until they hand it back. */
  taken?: boolean;
  /** Taken only for what they asked for in one message: with their next one the steps are back. */
  direct?: boolean;
  /** The user was asked already what to do at a step that Claude does not finish. */
  askedOnce?: boolean;
  /** It is held because of what the user wrote about sending: going on is their yes. */
  wished?: boolean;
  /** Where the branch is on GitHub. */
  at: string | null;
  /** The first of `pulls`. */
  pull: number | null;
  /** One for each repo with work. Missing in older ones. */
  pulls?: Sent[];
  watch: { /** When the pull request was there. */ from: string; since: string; /** By repo. */ tries: Record<string, number>; /** The message that asked for a fix, the repo, and the commit it was about. */ fix: string | null; repo?: string; about: string | null; commit: boolean } | null;
}
interface Round {
  id: string;
  threadId: string;
  state: "running" | "paused" | "done" | "stopped";
  data: Data;
  createdAt: string;
}

export interface AutoDeps {
  db: DatabaseSync;
  store: ChatStore;
  bus: ChatBus;
  helpers: Pick<HelperDesk, "check" | "list">;
  /** Another agent takes the chat over in a moment, and goes on. */
  switches?: { waits(threadId: string): boolean };
  /** Points of the user are done before anything is sent. */
  checklist?: Pick<Checklist, "left">;
  changes: Changes;
  decisions: Decisions;
  branches: Pick<Branches, "copyAt">;
  snapshots: Pick<Snapshots, "treeOf">;
  placeOf: (threadId: string) => Promise<{ repo: RepoName; branch: string } | null>;
  runs: () => Pick<RunManager, "dispatch" | "stop" | "asking">;
  pull: () => Pick<ChatPull, "all" | "get" | "open" | "push" | "fix">;
  /** An automation works on this pull request right now. */
  taken?: (repo: RepoName, pull: number) => boolean;
  /** The agent is woken by a program or at a time it planned. `lost` = it no longer is, and why. */
  later?: { waits(threadId: string): string | null; lost(threadId: string, since: string): string | null };
  /** For tests. */
  times?: { settleMs?: number; noChecksMs?: number; tooLongMs?: number };
}

const now = () => new Date().toISOString();
const keyOf = (r: RepoName, branch: string) => `${r.host}/${r.owner}/${r.name}`.toLowerCase() + `:${branch}`;
const inRepo = (repo: string) => (repo === "" ? "" : ` in ${repo}`);
/** Where in the chat's folder, when that is not just its own repo. */
const inRepos = (all: readonly { rel: string }[]) => (all.every((a) => a.rel === "") ? "" : ` in ${all.map((a) => a.rel || "the repo itself").join(" and ")}`);
const onBranches = (all: readonly { rel: string; view: PullView }[]) =>
  [...new Set(all.map((a) => a.view.branch))].map((b) => `${b === null ? "" : ` on the branch ${b}`}${inRepos(all.filter((a) => a.view.branch === b))}`).join(" and");
const capital = (s: string) => s[0]!.toUpperCase() + s.slice(1);
const numbers = (all: readonly { number: number }[]) => `pull request${all.length === 1 ? "" : "s"} ${all.map((p) => p.number).join(" and ")}`;
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

const fresh = (stage: AutoKind, id?: string): AutoStep => ({ stage, ...(id ? { id } : {}), state: "next", words: null, command: null, ms: 0, since: null });

/**
 * One request that goes on by itself to a pull request. The lead of the chat decides what is needed and says at the end of
 * each step that it is over; here that is checked, kept, and shown. Pushing, opening and watching is done here, never by an agent.
 */
export class Auto {
  private readonly deps: AutoDeps;
  private readonly kept: Kept;
  private readonly lock = new KeyedLock();
  /** The rounds that are not over, by chat. */
  private readonly live = new Map<string, Round>();
  /** Queued messages of the user the lead was told about. */
  private readonly told = new Set<string>();
  private readonly off: (() => void)[] = [];
  private timer: NodeJS.Timeout | undefined;

  constructor(deps: AutoDeps) {
    this.deps = deps;
    this.kept = new Kept(deps.db);
    const { db, decisions } = deps;
    for (const r of db.prepare("SELECT * FROM auto_rounds WHERE state IN ('running', 'paused') ORDER BY rowid").all() as Record<string, string>[]) this.live.set(r.thread_id!, { id: r.id!, threadId: r.thread_id!, state: r.state as Round["state"], data: JSON.parse(r.data_json!), createdAt: r.created_at! });
    decisions.handle("auto", (d, answer) => this.answered(d.threadId!, d.key, d.details.what, answer));
  }

  /** Call once at start-up, after the chats have recovered. */
  start(): void {
    const { bus, changes } = this.deps;
    const onEvent = (e: ChatEvent) => this.heard(e);
    bus.on("event", onEvent);
    this.off.push(() => bus.off("event", onEvent));
    this.off.push(changes.listen((what) => {
      if (what === "plans" || what === "decisions") this.tell();
      if (what === "plans") for (const id of this.live.keys()) this.lookSoon(id);
    }));
    this.timer = setInterval(() => this.tick(), LOOK_MS);
    this.timer.unref();
    for (const round of this.live.values()) this.badge(round);
    this.tick();
  }
  stop(): void {
    clearInterval(this.timer);
    for (const off of this.off) off();
  }
  tick(): void {
    for (const id of this.live.keys()) this.lookSoon(id);
  }
  private lookSoon(threadId: string): void {
    void this.look(threadId).catch((err: unknown) => console.error(`could not look how the work of chat ${threadId} goes on`, err));
  }

  // ---------- which chats ----------

  /** The user started it, or it does a part for a chat that works like this. Those of automations have their own end. */
  private leads(threadId: string): boolean {
    const by = this.deps.store.startedBy(threadId);
    if (by !== "delegated_result") return by === "user";
    const from = this.origin(threadId);
    return from !== null && this.leads(from) && this.modeOf(from) === "auto";
  }
  /** The same, when it is not yet known for which chat it does a part. */
  mayLead(threadId: string): boolean {
    return this.hasRepo(threadId) && ["user", "delegated_result"].includes(this.deps.store.startedBy(threadId) ?? "");
  }
  private origin(threadId: string): string | null {
    return this.deps.store.getThread(threadId)?.partOf ?? null;
  }
  private modeOf(threadId: string): ChatMode | null {
    const thread = this.deps.store.getThread(threadId);
    return thread && thread.mode;
  }
  /** Without one there is no branch to test and send. */
  private hasRepo(threadId: string): boolean {
    const thread = this.deps.store.getThread(threadId);
    return thread !== null && (thread.projectId !== WITHOUT_REPO || thread.partOf !== null);
  }
  can(threadId: string): boolean {
    return this.modeOf(threadId) === "auto" && this.hasRepo(threadId) && this.leads(threadId);
  }

  stopOf(threadId: string): AutoStop {
    const own = (this.deps.db.prepare("SELECT stop FROM auto_chats WHERE thread_id = ?").get(threadId) as { stop: AutoStop } | undefined)?.stop;
    if (own) return own;
    const from = this.origin(threadId);
    // A part of agreed work has no plan of its own to read.
    return from !== null && this.stopOf(from) === "pull" ? "pull" : "needed";
  }
  stopFor(threadId: string, stop: AutoStop): void {
    if (!STOPS.includes(stop)) throw new AppError("bad_request", "Reload the page and pick again when the agent should stop for you.");
    if (!this.deps.store.getThread(threadId)) throw threadNotFound();
    this.deps.db.prepare("INSERT INTO auto_chats (thread_id, stop) VALUES (?, ?) ON CONFLICT (thread_id) DO UPDATE SET stop = excluded.stop").run(threadId, stop);
    this.tell();
  }

  /** Nobody else works on this branch meanwhile. */
  holds(repo: RepoName, branch: string): boolean {
    const key = keyOf(repo, branch);
    return [...this.live.values()].some((r) => r.data.at === key || r.data.pulls?.some((p) => p.at === key));
  }
  isOn(threadId: string): boolean {
    return this.live.has(threadId);
  }

  /** The user took it over, here or in the chat this does a part for. */
  private isTaken(threadId: string): boolean {
    if (this.live.has(threadId)) return false;
    const last = this.lastOver(threadId);
    if (last) return last.data.taken ?? (last.state === "stopped" && last.data.why === TAKEN_BEFORE);
    const from = this.origin(threadId);
    return from !== null && this.isTaken(from);
  }
  /** The user leads from here on. What is being answered goes on, it only starts nothing after it. */
  takeOver(threadId: string, why?: string): Promise<void> {
    return this.lock.run(threadId, () => {
      const round = this.live.get(threadId);
      if (round) this.overTaken(round, why);
    });
  }
  /** The user said yes to doing something at once, without the steps. `sends` = it goes to GitHub or a server. */
  direct(threadId: string, sends: boolean): Promise<void> {
    return this.lock.run(threadId, () => {
      if (sends) this.kept.allowed(threadId);
      if (this.isTaken(threadId)) return;
      const live = this.live.get(threadId);
      const round = live ?? this.lastOver(threadId) ?? this.begin(threadId, "code");
      Object.assign(round.data, { taken: true, direct: true });
      if (!this.live.has(threadId)) return this.save(round);
      this.unask(round, null);
      this.over(round, "stopped", "Done right away, without the usual steps, as you wanted. They are back with your next work.", live === undefined);
    });
  }
  /** Their next message: what they said yes to is over. */
  stepsBack(run: Run): void {
    if (this.live.has(run.threadId) || !this.byUser(run) || !this.isDirect(run.threadId)) return;
    const last = this.lastOver(run.threadId)!;
    Object.assign(last.data, { taken: false, direct: false });
    this.save(last);
  }
  isDirect(threadId: string): boolean {
    return this.isTaken(threadId) && this.lastOver(threadId)?.data.direct === true;
  }
  /** The next work goes on by itself again. */
  handBack(threadId: string): Promise<void> {
    return this.lock.run(threadId, () => {
      const round = this.live.has(threadId) ? null : this.lastOver(threadId);
      if (!round || !this.isTaken(threadId)) return;
      Object.assign(round.data, { taken: false, direct: false });
      this.save(round);
    });
  }
  private overTaken(round: Round, why?: string): void {
    round.data.taken = true;
    this.over(round, "stopped", why ?? "You took it over. From here on the agent does only what you write: no tests, review or pull request by themselves. To hand it back, open Steps and let the agent lead again.");
  }

  // ---------- the lead ----------

  tool(threadId: string): OwnTool {
    return reportTool((report) => this.lock.run(threadId, () => this.take(threadId, report)));
  }

  stepsTool(threadId: string): OwnTool {
    return stepsTool((steps) => this.lock.run(threadId, () => this.set(threadId, steps)));
  }

  /** It said how it goes on with a message. What it gets told on top; empty = nothing. `send` "no" = the user wants nothing sent. */
  took(threadId: string, way: string, send = ""): Promise<string> {
    return this.lock.run(threadId, () => {
      if (send === "no" && this.kept.of(threadId) !== "no" && this.saidBy(this.running(threadId))) this.kept.keep(threadId);
      if ((way !== "plan" && way !== "code" && way !== "ui") || !this.can(threadId)) return "";
      if (this.isTaken(threadId)) return TAKEN;
      const stop = this.stopOf(threadId);
      const round = this.live.get(threadId);
      const byUser = this.byUser(this.running(threadId));
      if (round && round.data.watch && !byUser) return "This is a part of work that goes on by itself: do what was asked, commit it, and end your answer. The app sends it.";
      if (round?.state === "paused" && !this.resumes(round)) return "The user paused this work. End your answer now.";
      if (!round) this.begin(threadId, way === "plan" || (stop === "plan") ? "plan" : "code");
      else if (byUser) {
        this.unask(round, null);
        if (way === "plan") this.enter(round, "plan");
        // The change is made again, so what was found out about the old one no longer counts.
        else if (stop !== "plan" || round.data.planned) this.enter(round, "code");
        this.save(round);
      }
      return ROUND_TEXT(stop, this.own(threadId), this.kept.of(threadId) === "no");
    });
  }

  /** The user, or the chat it does a part for. A message of a button says "don't push" too: there the app pushes. */
  private saidBy(run: Run | null): boolean {
    if (run?.source === "delegated_result") return true;
    return run?.source === "user" && this.byUser(run) && !/: I do that\b/.test((run.userItemId && this.deps.store.getItem(run.userItemId)?.text) || "");
  }

  private begin(threadId: string, stage: AutoStage): Round {
    const round: Round = {
      id: randomUUID(),
      threadId,
      state: "running",
      createdAt: now(),
      data: { steps: STAGES.map((s) => fresh(s)), why: null, helpers: {}, tries: 0, gaveUp: false, nudges: 0, goes: 0, lines: 0, pausedAt: null, planned: false, tests: null, reviewed: false, title: "", text: "", ask: null, mayOpen: false, at: null, pull: null, watch: null },
    };
    this.enter(round, stage);
    this.deps.db.prepare("INSERT INTO auto_rounds (id, thread_id, state, data_json, created_at) VALUES (?, ?, ?, ?, ?)").run(round.id, threadId, round.state, JSON.stringify(round.data), round.createdAt);
    this.live.set(threadId, round);
    this.badge(round);
    this.tell();
    void this.place(round).catch((err: unknown) => console.error("could not see where the branch is on GitHub", err));
    return round;
  }
  private async place(round: Round): Promise<void> {
    const at = await this.deps.placeOf(round.threadId);
    round.data.at = at && keyOf(at.repo, at.branch);
    if (this.live.get(round.threadId) === round) this.save(round);
  }

  private save(round: Round): void {
    this.deps.db.prepare("UPDATE auto_rounds SET state = ?, data_json = ? WHERE id = ?").run(round.state, JSON.stringify(round.data), round.id);
    this.badge(round);
    this.tell();
  }
  /** The left bar says that it goes on, also while no answer runs. */
  private badge({ threadId, state }: Round): void {
    const now = this.deps.store.getThread(threadId)?.badge ?? null;
    if (state === "running" ? now === null || now === "ready" || now === "merged" : now === "auto") this.deps.store.setBadge(threadId, null);
  }
  private tell(): void {
    this.deps.changes.tell("auto");
  }

  private at(round: Round): AutoKind {
    return round.data.steps.find((s) => s.state === "now")?.stage ?? "plan";
  }
  /** What the step it is at is called. */
  private nameAt(round: Round): string {
    return stepName(round.data.steps.find((s) => s.state === "now") ?? { stage: "plan" });
  }
  private step(round: Round, stage: AutoStage): AutoStep {
    const { steps } = round.data;
    const there = steps.find((s) => s.stage === stage);
    if (there) return there;
    const made = fresh(stage);
    const after = steps.findIndex((s) => s.stage !== "part" && STAGES.indexOf(s.stage) > STAGES.indexOf(stage));
    steps.splice(after < 0 ? steps.length : after, 0, made);
    return made;
  }
  private has(round: Round, stage: AutoStage): boolean {
    return round.data.steps.some((s) => s.stage === stage);
  }
  /** Steps of the agent's own that come before this one and are not over. */
  private partsBefore(round: Round, stage: AutoStage): AutoStep[] {
    const { steps } = round.data;
    return steps.slice(0, steps.indexOf(this.step(round, stage))).filter((s) => s.stage === "part" && (s.state === "next" || s.state === "now"));
  }
  /** On to this step, or to one of the agent's own in front of it: then that is what it is told. */
  private go(round: Round, stage: AutoStage): string | null {
    const part = this.partsBefore(round, stage)[0];
    if (part) {
      this.enterStep(round, part);
      return NEXT.part(stepName(part));
    }
    this.enter(round, stage);
    return null;
  }

  /** The agent's list for this work. What is over stays on it, and what the app has to see is always there. */
  private set(threadId: string, wanted: readonly Wanted[]): string {
    if (!this.can(threadId)) throw new OwnToolError("This chat has no steps. Just do the work.");
    if (this.isTaken(threadId)) throw new OwnToolError(TAKEN);
    const round = this.live.get(threadId) ?? this.begin(threadId, "code");
    const { data } = round;
    if (round.state === "paused" && !this.resumes(round)) throw new OwnToolError("The user paused this work. End your answer now.");
    if (data.watch) throw new OwnToolError("The pull request is open and the app watches its checks, so the list stays. Commit what you changed and end your answer.");
    const old = data.steps;
    const over = (s: AutoStep) => s.state === "done" || s.state === "failed";
    const same = ({ kind, name }: Wanted) => old.find((s) => s.stage === kind && (kind !== "part" || stepName(s).toLowerCase() === name.toLowerCase()));
    const list = wanted.map((w): AutoStep => {
      const s = same(w) ?? fresh(w.kind, w.kind === "part" ? randomUUID() : undefined);
      return Object.assign(s, { name: w.name }, s.state === "skipped" ? { state: "next" as const, words: null } : {});
    });
    data.steps = [...old.filter((s) => over(s) && !list.includes(s)), ...list];
    data.picked = true;
    const must: AutoStage[] = ["code", "test", "pull", "checks"];
    if (this.stopOf(threadId) === "plan" && !data.planned) must.unshift("plan");
    for (const stage of must) this.step(round, stage);
    const first = data.steps.find((s) => s.state === "now" || s.state === "next")!;
    if (first.state !== "now") this.enterStep(round, first);
    this.save(round);
    return `Kept. The user sees: ${this.listOf(round).map((s) => `${stepName(s)}${over(s) ? " (done)" : s.state === "now" ? " (now)" : ""}`).join("; ")}. Go on with “${stepName(first)}” and report it as step "${first.stage}".`;
  }
  /** Without what this work never gets to. */
  private listOf({ threadId, data }: Round): AutoStep[] {
    if (!data.picked) return data.steps;
    const here = this.own(threadId);
    const never = (s: AutoStep) => s.state === "skipped" || (s.state === "next" && ((here && (s.stage === "pull" || s.stage === "checks")) || (s.stage === "checks" && this.kept.of(threadId) === "no")));
    return data.steps.filter((s) => !never(s));
  }

  /** It is at this step now. What comes after it is open again. */
  private enter(round: Round, stage: AutoStage): void {
    const { data } = round;
    const step = this.step(round, stage);
    const at = STAGES.indexOf(stage);
    if (at < STAGES.indexOf("test")) Object.assign(data, { tests: null, reviewed: false, tries: 0, gaveUp: false });
    if (at < STAGES.indexOf("pull")) data.mayOpen = false;
    if (stage !== "checks") data.watch = null;
    this.enterStep(round, step);
  }
  private enterStep(round: Round, step: AutoStep): void {
    const { data } = round;
    const at = data.steps.indexOf(step);
    data.steps.forEach((s, i) => {
      this.rest(s);
      if (i === at) return void Object.assign(s, { state: "now", since: round.state === "running" ? now() : null, ...(s.state === "skipped" ? { words: null } : {}) });
      if (i < at) return void (s.state === "next" ? Object.assign(s, { state: "skipped", words: "Not needed here" }) : s.state === "now" ? (s.state = "done") : null);
      if ((s.stage === "review" && data.reviewed) || (s.stage === "part" && s.state === "done")) return;
      Object.assign(s, { state: "next", words: null, command: null });
    });
  }
  /** The clock of a step stops. */
  private rest(s: AutoStep): void {
    if (s.since !== null) s.ms += Date.now() - Date.parse(s.since);
    s.since = null;
  }

  private line(round: Round, stage: AutoKind, text: string, bad = false, more: Partial<AutoLine> = {}): void {
    const run = this.latest(round.threadId);
    if (!run) return;
    const auto: AutoLine = { who: WHO[stage], stage, bad, ...more };
    this.deps.store.upsertItem({ id: `auto:${round.id}:${(round.data.lines += 1)}`, threadId: round.threadId, runId: run.id, type: "notice", status: "completed", text, payload: { auto } });
  }

  private partOf(round: Round, name: string): AutoStep {
    const parts = round.data.steps.filter((s) => s.stage === "part");
    const found = parts.find((s) => stepName(s).toLowerCase() === name.toLowerCase()) ?? (name === "" ? (parts.find((s) => s.state === "now") ?? null) : null);
    if (!found) throw new OwnToolError(parts.length === 0 ? "Your list has no step of this kind. Add it with set_steps, or report the step you are at." : `No part on your list is called that. There ${parts.length === 1 ? "is" : "are"}: ${parts.map(stepName).join("; ")}.`);
    return found;
  }

  /** At the end of a step. Returns what the lead does next. */
  private async take(threadId: string, report: Report): Promise<string> {
    if (!this.can(threadId)) throw new OwnToolError("This chat doesn't go on by itself. Say in your answer what you did.");
    if (this.isTaken(threadId)) throw new OwnToolError(TAKEN);
    let round = this.live.get(threadId) ?? (report.step === "pull" && report.outcome === "done" ? this.afterAll(threadId) : undefined);
    if (!round && (report.step === "review" || report.step === "pull")) throw new OwnToolError('The work is over, or none was begun. If you changed files since, run the tests and report step "test"; if not, end your answer.');
    round ??= this.begin(threadId, "code");
    const { data } = round;
    if (round.state === "paused" && !this.resumes(round)) throw new OwnToolError("The user paused this work. End your answer now.");
    if (data.watch) return "Kept. Commit what you changed and end your answer: the app sends it and watches the checks.";
    data.nudges = 0;
    data.askedOnce = false;
    const works = this.deps.helpers.list(threadId).filter((h) => h.parentId === null && (h.state === "working" || h.state === "needs"));
    if (works.length > 0) throw new OwnToolError(NEXT.works(works.map((h) => h.title)));
    const next = await this.checked(round, report);
    if (this.live.get(threadId) !== round) return next;
    this.save(round);
    const waits = this.waitingMessage(threadId);
    if (waits === null || data.watch || data.ask) return next;
    this.told.add(waits);
    return `Kept. ${NEXT.user}`;
  }

  private async checked(round: Round, r: Report): Promise<string> {
    const { data, threadId } = round;
    const say = (bad = false) => {
      this.line(round, r.step, r.line, bad);
      const step = part ?? this.step(round, r.step as AutoStage);
      step.words = r.short || r.line.slice(0, 60);
      step.command = r.command || null;
    };
    const part = r.step === "part" ? this.partOf(round, r.name) : null;
    if (r.step !== "part") {
      const open = this.partsBefore(round, r.step);
      if (open.length > 0) throw new OwnToolError(`Before this on your list ${open.length === 1 ? "is" : "are"} still: ${open.map(stepName).join("; ")}. Do and report ${open.length === 1 ? "it" : "them"} first, or change the list with set_steps.`);
    }
    switch (r.step) {
      case "part": {
        if (this.stopOf(threadId) === "plan" && !data.planned && this.changedFiles(round)) throw new OwnToolError("The user wants to read the plan before anything changes. Show it with the plan tool first.");
        const was = part!.state === "now";
        say();
        this.rest(part!);
        part!.state = "done";
        if (!was) return `Kept. You are still at “${this.nameAt(round)}”.`;
        const next = data.steps.find((s) => s.state === "next");
        if (next?.stage === "part") {
          this.enterStep(round, next);
          return NEXT.part(stepName(next));
        }
        // After the tests come only the review and the pull request.
        if (!next || next.stage === "pull" || next.stage === "checks") return this.toPull(round, r.step);
        // Entering the code again would forget what is known about it; it is open here anyway.
        this.enter(round, next.stage);
        return next.stage === "review" && data.tests?.tree == null ? NEXT.reviewUntested : NEXT[next.stage];
      }
      case "plan": {
        const plan = this.openPlan(threadId);
        if (this.stopOf(threadId) === "plan" && !data.planned && plan === null) throw new OwnToolError("The user wants to read the plan before anything changes. Show it with the plan tool first, then report this step.");
        if (data.planned && this.at(round) !== "plan") return NEXT.code;
        this.enter(round, "plan");
        say();
        if (plan !== null) return "Kept. The user reads the plan and starts it. End your answer now.";
        return this.go(round, "code") ?? NEXT.code;
      }
      case "code": {
        if (this.stopOf(threadId) === "plan" && !data.planned) throw new OwnToolError("The user has not started the plan yet, so nothing can be changed. Show it with the plan tool and end your answer.");
        if (this.at(round) !== "code") this.enter(round, "code");
        say();
        if (r.outcome === "nothing" && !this.changedFiles(round)) {
          this.over(round, "done", "Nothing had to change, so there is no pull request.");
          return "Kept. Tell the user in one or two sentences why nothing has to change, and end.";
        }
        return this.go(round, "test") ?? NEXT.test;
      }
      case "test": {
        if (r.outcome === "passed") await this.see(round, r.command);
        if (this.at(round) !== "test") this.enter(round, "test");
        say(r.outcome === "failed");
        data.gaveUp = false;
        if (r.outcome === "failed") {
          data.tests = null;
          data.tries += 1;
          if (data.tries < TRIES) return NEXT.fix(data.tries, TRIES);
          data.tries = 0;
          data.gaveUp = true;
          return NEXT.giveUp(TRIES);
        }
        data.tries = 0;
        data.tests = { tree: r.outcome === "passed" ? await this.tree(threadId) : null };
        const next = data.reviewed || !this.has(round, "review") ? this.toPull(round, r.step) : (this.go(round, "review") ?? (r.outcome === "passed" ? NEXT.review : NEXT.reviewUntested));
        if (r.outcome !== "passed" && !data.reviewed) this.step(round, "test").state = data.picked ? "done" : "skipped";
        return next;
      }
      case "review": {
        if (!data.tests) throw new OwnToolError(`Say first what came out of the tests: report step "test". If this repo has none, the outcome is "none".`);
        if (this.at(round) !== "review") this.enter(round, "review");
        data.reviewed = true;
        say();
        if (await this.moved(round)) {
          this.enter(round, "test");
          this.step(round, "review").state = "done";
          return NEXT.again;
        }
        return this.toPull(round, r.step);
      }
      case "pull": {
        if (!data.tests) throw new OwnToolError(`Say first what came out of the tests: report step "test". If this repo has none, the outcome is "none".`);
        const left = this.pointsLeft(round, r.step);
        if (left !== null) return left;
        if (r.outcome === "none") this.kept.keep(threadId);
        else Object.assign(data, { title: r.title, text: r.text });
        this.enter(round, "pull");
        return this.send(round);
      }
      case "checks":
        throw new OwnToolError("The app watches the checks. Report the step you did.");
    }
  }

  /** Did this command run here, and end well? */
  private async see(round: Round, command: string): Promise<void> {
    if (command === "") throw new OwnToolError('Give "command": the test command exactly as it was run.');
    const plain = command.replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, "x").replace(/\d?>&\d/g, "");
    if (/[|;\n`]|\$\(|&(?!&)(?<!&&)/.test(plain)) throw new OwnToolError("With a pipe, a second command or in the background, a failed test would go unnoticed. Run the test command by itself, then report again.");
    if (refusedCommand(command) === null) throw new OwnToolError("This command only reads, it tests nothing. Run the tests of this repo, or report that there are none.");
    const same = (i: Item<ToolPayload>) => typeof i.payload.input.command === "string" && i.payload.input.command.replace(/\s+/g, " ").trim() === command.replace(/\s+/g, " ").trim();
    const find = () => (this.deps.store.allOfType(round.threadId, "command") as Item<ToolPayload>[]).findLast((i) => i.createdAt >= round.createdAt && same(i));
    let found = find();
    // The report can be here before the end of the command is written down.
    for (let i = 0; i < 10 && (!found || found.status === "running"); i++) {
      await new Promise((done) => setTimeout(done, 100));
      found = find();
    }
    if (!found) throw new OwnToolError("The app saw no run of exactly this command in this work. Run it now, by itself, and report it exactly as it was run.");
    if (found.status === "running") throw new OwnToolError("This command still runs in the background. Wait until you are told that it is over, then report.");
    if (found.status !== "completed") throw new OwnToolError('This command ended with an error, so the tests did not pass. Report "failed", or run it again after the fix.');
    const later = (this.deps.store.allOfType(round.threadId, "file_change") as Item<ToolPayload>[]).some((i) => i.status === "completed" && i.createdAt > found.updatedAt);
    if (later) throw new OwnToolError("Files were changed after this run. Run the tests again, then report.");
  }

  private async tree(threadId: string): Promise<string | null> {
    const all = await Promise.all([this.deps.store.getThread(threadId)!, ...this.listed(threadId)].map((t) => (t.worktreePath === null ? null : this.deps.snapshots.treeOf(t.worktreePath).catch(() => null))));
    return all[0] == null ? null : all.join(" ");
  }
  /** Repos on the chat's list, in a folder of their own: what the app may send. */
  private listed(threadId: string): Thread[] {
    const { store } = this.deps;
    return store.partsOf(threadId).flatMap((id) => store.getThread(id) ?? []).filter((t) => t.workspaceKind === "new" && store.agentOf(t.id) === threadId);
  }
  /** The chat's own repo first, then those inside it and on its list. `rel` = how it is called in words. */
  private async works(threadId: string): Promise<Work[]> {
    const { store } = this.deps;
    const own = store.getThread(threadId)!;
    const at = async (id: string, name: string) => (await this.deps.pull().all(id)).map(({ rel, view }): Work => ({ id, path: rel, rel: [name, rel].filter(Boolean).join("/"), view }));
    const list = this.listed(threadId);
    const nameOf = (t: Thread) => ([own, ...list].some((o) => o !== t && o.projectId === t.projectId) ? `${t.title} (${t.branch})` : t.title);
    return (await Promise.all([at(threadId, ""), ...list.map((t) => at(t.id, nameOf(t)))])).flat();
  }
  private async moved(round: Round): Promise<boolean> {
    const before = round.data.tests?.tree ?? null;
    return before !== null && before !== (await this.tree(round.threadId));
  }

  // ---------- the pull request ----------

  /** The user's own folder: other work of theirs may be in it. */
  private own(threadId: string): boolean {
    return this.deps.store.getThread(threadId)?.workspaceKind !== "new";
  }
  private toPull(round: Round, from: AutoKind): string {
    const left = this.pointsLeft(round, from);
    if (left !== null) return left;
    const part = this.go(round, "pull");
    if (part !== null) return part;
    return this.own(round.threadId) ? this.overHere(round) : this.kept.of(round.threadId) === "no" ? NEXT.keep : NEXT.pull;
  }
  /** What the user put on the checklist is done first. Twice Claude is sent back to it, then the user is asked. */
  private pointsLeft(round: Round, step: AutoKind): string | null {
    const left = this.deps.checklist?.left(round.threadId);
    if (!left) return null;
    const { data } = round;
    data.sentBack = (data.sentBack ?? 0) + 1;
    if (data.sentBack > SENT_BACK) {
      data.sentBack = 0;
      return this.hold(round, `Points of yours on the checklist are still open: ${left.names.join("; ")}. Go on = the agent tries again. To go on without them, leave them out there first.`);
    }
    return `Kept, but it is not finished. ${left.text}\n\nDo them now, or say at the point why you leave one out, and mark each on your list. If files changed, test${this.own(round.threadId) ? "" : " and commit"} again. Then report step "${step}" again.`;
  }
  private overHere(round: Round): string {
    const onBranch = this.deps.store.getThread(round.threadId)!.branch !== null;
    this.over(round, "done", `The work is done in your own folder. Nothing was sent to GitHub, because other work of yours may be in there. Look at the changes. ${onBranch ? "If they are good, commit them and create the pull request." : "If they are good and you want a pull request, tell the agent to put them on a new branch."}`);
    return END;
  }

  /** Nothing was sent, and now the user wrote that it should be: the same work goes on from there. */
  private afterAll(threadId: string): Round | undefined {
    const round = this.lastOver(threadId);
    if (round?.state !== "done" || !round.data.kept || this.kept.of(threadId) === "no") return undefined;
    Object.assign(round.data, { kept: false, why: null });
    round.state = "running";
    this.live.set(threadId, round);
    void this.place(round).catch((err: unknown) => console.error("could not see where the branch is on GitHub", err));
    return round;
  }
  /** The work is committed and stays on this computer. */
  private keepHere(round: Round, works: readonly { rel: string; view: PullView }[]): string {
    const open = works.flatMap(({ view: { pull } }) => (pull?.state === "open" ? [pull] : []));
    round.data.kept = true;
    this.step(round, "pull").words = "Not sent, as you wanted";
    this.over(round, "done", `The work is done${onBranches(works)}, in this chat’s own copy on your computer. Nothing was sent to GitHub, because you wanted it so. ${open.length > 0 ? `${capital(numbers(open))} ${open.length === 1 ? "does" : "do"} not have the new commits yet. To send them, open it beside this chat, or say so here.` : "If you want a pull request later, press “Create pull request” in this chat, or ask for it here."}`);
    return END_HERE;
  }

  /** Push and open one for each repo with work, or whatever stands in the way. Returns what the lead has to do. */
  private async send(round: Round): Promise<string> {
    const { data, threadId } = round;
    const { store, branches } = this.deps;
    const again = (what: string) => {
      data.mayOpen = false;
      return what;
    };
    const thread = store.getThread(threadId)!;
    if (await this.moved(round)) {
      this.enter(round, "test");
      return again(NEXT.again);
    }
    if (this.own(threadId)) return this.overHere(round);
    const all = await this.works(threadId);
    const own = all[0]!.view;
    const keeps = this.kept.of(threadId);
    // Nothing goes to GitHub, so it doesn't matter if it can't be reached.
    const problem = keeps === "no" ? null : (all.find(({ view }) => view.problem !== null)?.view.problem ?? null);
    if (problem !== null || (own.not === null && own.here === null)) return this.hold(round, problem ?? "The folder of this branch is not on this computer any more. Write something in the chat to get it back.");
    const unsaved = all.filter(({ view }) => (view.here?.unsaved ?? 0) > 0);
    if (unsaved.length > 0) {
      const count = unsaved.reduce((n, { view }) => n + view.here!.unsaved, 0);
      return again(`${plural(count, "file")}${inRepos(unsaved)} ${count === 1 ? "is" : "are"} changed but in no commit. Commit what belongs to this work. Put back what doesn't, then report step "pull" again.`);
    }
    const worked = all.filter(({ rel, view }) => (view.here?.commits ?? 0) > 0 && (rel === "" || view.pull?.state !== "merged"));
    const loose = worked.filter(({ view }) => view.not !== null && view.needsBranch);
    if (loose.length > 0) return again(`The commits in ${loose.map((w) => w.rel).join(" and ")} are on no branch of their own. Put them on a new one there with \`git switch -c ${thread.branch ?? "<name>"}\`, then report step "pull" again.`);
    if (worked.length === 0 && own.not === null) {
      this.over(round, "done", "Nothing had to change, so there is no pull request.");
      return "There is nothing new on this branch, so there is no pull request. Say so in one sentence and end.";
    }
    const works = worked.filter(({ view }) => view.not === null);
    const stays = worked.flatMap(({ view }) => view.not ?? []).join(" ");
    if (works.length === 0) {
      this.over(round, "done", `The work is done${worked.length > 0 ? onBranches(worked) : thread.branch ? ` on the branch ${thread.branch}` : ""}. ${stays || own.not}`);
      return END;
    }
    const others = works.filter(({ view }) => view.here!.others.count > 0);
    if (others.length > 0 && keeps !== "no") return again(`${others.map(({ rel, view }) => `Somebody else pushed ${plural(view.here!.others.count, "commit")} to this branch${inRepo(rel)}. Bring them in${rel === "" ? "" : " there"} with \`git merge origin/${view.branch}\`, never with a rebase; keep what both wanted.`).join(" ")} Then run the tests, and report "test" and "pull" again.`);
    if (keeps === "no") return this.keepHere(round, worked);
    const before = works.filter(({ view }) => view.here!.own.length > 0);
    const isTheirs = works.some(({ id, path }) => {
      const copy = branches.copyAt(store.getThread(id)?.worktreePath ?? "");
      return (path === "" ? copy : copy?.inner?.[path])?.isNew !== true;
    });
    if (!data.mayOpen && (keeps === "ask" || this.stopOf(threadId) === "pull" || isTheirs || before.length > 0)) {
      const goes = works.map(({ rel, view }) => (view.pull?.state === "open" ? `The new commits${inRepo(rel)} go to pull request ${view.pull.number}, “${view.pull.title}”, by ${view.pull.author}.` : `This goes to GitHub${inRepo(rel)} from the branch ${view.branch}, into ${view.base}.`));
      const old = before.map(({ rel, view }) => `Commits of yours${inRepo(rel)} from before this chat, not on GitHub yet, go along: ${view.here!.own.map((s) => `“${s}”`).join(", ")}.`);
      const was = works.every(({ view }) => view.pull?.state === "open") ? works[0]!.view.pull : null;
      const many = works.length > 1;
      this.ask(round, { what: "pull", text: [...goes, ...old, ...(was ? [] : ["Nothing is merged."])].join(" "), yes: was ? "Send the commits" : many ? `Open ${works.length} pull requests` : "Open the pull request", no: "Not yet", pull: { title: was?.title ?? data.title, text: data.text } }, was ? `Send the work to ${numbers(works.map(({ view }) => view.pull!))}?` : many ? `Open ${works.length} pull requests, one for each repo?` : "Open the pull request?");
      return "The user looks at it first. End your answer with one sentence.";
    }
    const pulls: NonNullable<Data["pulls"]> = [];
    try {
      for (const { id, path, rel } of works) {
        // What goes along of the user's own was asked above.
        const made = await this.deps.pull().open(id, { title: data.title, text: data.text, draft: false, commandId: `auto:${round.id}:pull:${data.goes}${rel === "" ? "" : `:${rel}`}`, repo: path, sure: true });
        if ("own" in made) continue;
        pulls.push({ repo: rel, number: made.number, id, path });
        this.line(round, "pull", `${made.existed ? "Sent the work to" : "Opened"} pull request ${made.number}${inRepo(rel)}`);
      }
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      return this.hold(round, err.message);
    }
    data.pulls = pulls;
    data.pull = pulls[0]!.number;
    this.step(round, "pull").words = `Number ${pulls.map((p) => p.number).join(" and ")}`;
    if (stays !== "") this.line(round, "pull", stays);
    this.enter(round, "checks");
    data.watch = { from: now(), since: now(), tries: {}, fix: null, about: null, commit: false };
    this.save(round);
    void this.place(round).catch(() => {});
    return `${capital(numbers(pulls))} ${pulls.length === 1 ? "is open and the app watches its checks" : "are open and the app watches their checks"}. ${END}`;
  }

  private ask(round: Round, details: DecisionKinds["auto"]["details"], title: string): void {
    const { decisions, store } = this.deps;
    this.unask(round, null);
    const key = `auto:${round.id}:${details.what}:${(round.data.lines += 1)}`;
    round.data.ask = key;
    this.save(round);
    decisions.open({ kind: "auto", key, threadId: round.threadId, title, details });
    store.setBadge(round.threadId, "question");
  }
  private unask(round: Round, yes: boolean | null): void {
    const { decisions, store } = this.deps;
    const { ask } = round.data;
    if (ask === null) return;
    round.data.ask = null;
    if (yes === null) decisions.close(ask, "The work went on without it.");
    else decisions.answered(ask, { choice: yes ? "yes" : "no" });
    if (store.getThread(round.threadId)?.badge === "question") store.setBadge(round.threadId, null);
  }

  private answered(threadId: string, key: string, what: "pull" | "held", { choice, text }: DecisionKinds["auto"]["answer"]): Promise<void> {
    return this.lock.run(threadId, async () => {
      const round = this.live.get(threadId);
      if (round?.data.ask !== key) return;
      round.data.ask = null;
      if (this.deps.store.getThread(threadId)?.badge === "question") this.deps.store.setBadge(threadId, null);
      if (text) {
        round.data.mayOpen = false;
        this.wake(round);
        this.save(round);
        await this.deps.runs().dispatch({ commandId: `${key}:say`, threadId, text });
      } else if (choice === "yes") {
        if (what === "pull") round.data.mayOpen = true;
        await this.goOnNow(round);
      } else if (what === "held") this.overTaken(round);
      else {
        round.data.mayOpen = true;
        this.sleep(round, "The pull request is not open. Press Continue when it should be, or write what should be different.");
        this.save(round);
      }
    });
  }

  // ---------- pause, go on, end ----------

  async pause(threadId: string): Promise<void> {
    const round = this.live.get(threadId);
    if (round?.state !== "running") return;
    // At once, not after what is being sent right now.
    this.sleep(round, "You paused it. Press Continue, or write what should be different.");
    this.save(round);
    await this.deps.runs().stop(threadId);
  }
  private sleep(round: Round, why: string): void {
    round.state = "paused";
    round.data.why = why;
    round.data.pausedAt = now();
    round.data.steps.forEach((s) => this.rest(s));
  }
  private wake(round: Round): void {
    round.state = "running";
    Object.assign(round.data, { why: null, pausedAt: null, nudges: 0, gaveUp: false });
    for (const s of round.data.steps) if (s.state === "now") s.since = now();
    if (round.data.watch) Object.assign(round.data.watch, { since: now(), tries: {}, about: null });
  }
  /** It can't go on by itself. The user finds it in the Inbox too. */
  private hold(round: Round, why: string): string {
    this.sleep(round, why);
    this.line(round, this.at(round), why, true, { who: "Team" });
    this.ask(round, { what: "held", text: why, yes: "Go on", no: "I take over", pull: null }, `The work stopped at the step “${this.nameAt(round)}”`);
    return "It can't go on like this, and the user is told why. End your answer now with one sentence.";
  }
  /** The user wrote after the pause, and the lead takes that as a wish to go on. */
  private resumes(round: Round): boolean {
    const run = this.running(round.threadId);
    if (!run || !this.byUser(run) || run.requestedAt <= (round.data.pausedAt ?? "")) return false;
    this.unask(round, null);
    // What they wrote may be the opposite of a yes.
    round.data.mayOpen = false;
    this.wake(round);
    this.save(round);
    return true;
  }

  goOn(threadId: string): Promise<void> {
    return this.lock.run(threadId, async () => {
      const round = this.live.get(threadId);
      if (round?.state !== "paused") return;
      const waits = round.data.ask !== null && this.deps.decisions.byKey(round.data.ask)?.kind === "auto" && round.data.ask.includes(":pull:");
      if (waits) {
        this.wake(round);
        return this.save(round);
      }
      this.unask(round, true);
      await this.goOnNow(round);
    });
  }
  private async goOnNow(round: Round): Promise<void> {
    const { data, threadId } = round;
    if (data.mayOpen || data.wished) this.kept.allowed(threadId);
    data.wished = false;
    data.askedOnce = false;
    this.wake(round);
    data.goes += 1;
    this.save(round);
    if (data.watch) return this.lookSoon(threadId);
    if (this.openPlan(threadId) !== null) return;
    if (this.at(round) !== "pull" || data.title === "") return this.push(round, goOnText(this.nameAt(round)), `go:${data.goes}`);
    // Their yes to the pull request counts more than what is open.
    const says = (data.mayOpen ? null : this.pointsLeft(round, "pull")) ?? (await this.send(round));
    if (this.live.get(threadId) !== round) return;
    this.save(round);
    // What stands in the way is the lead's work.
    if (round.state === "running" && data.watch === null && data.ask === null) await this.push(round, says, `go:${data.goes}`);
  }
  private async push(round: Round, text: string, what: string): Promise<void> {
    await this.deps.runs().dispatch({ commandId: `auto:${round.id}:${what}`, threadId: round.threadId, text, source: "auto" });
  }

  private over(round: Round, state: "done" | "stopped", why: string, quiet = false): void {
    this.unask(round, null);
    for (const s of round.data.steps) {
      this.rest(s);
      if (s.state === "now") s.state = state === "done" && !(s.stage === "pull" && (round.data.pull === null || round.data.kept)) ? "done" : "skipped";
      else if (s.state === "next") Object.assign(s, { state: "skipped", words: null });
    }
    round.state = state;
    round.data.why = why;
    if (!quiet) this.line(round, "checks", why, false, { who: "Team", end: { pull: round.data.pull, changed: this.changedFiles(round) } });
    this.save(round);
    this.live.delete(round.threadId);
    // Now the left bar may say how the pull request is.
    if (round.data.pull !== null) void this.deps.pull().get(round.threadId).catch((err: unknown) => console.error("could not look at the pull request after the work ended", err));
  }

  // ---------- what happens in the chat ----------

  private heard(e: ChatEvent): void {
    if (e.type === "item.upserted" && e.payload.type === "subagent") return this.helper(e.payload as Item<HelperPayload>);
    if (e.type === "run.upserted") {
      if (this.live.has(e.threadId)) this.tell();
      if (e.payload.status === "completed" || e.payload.status === "failed" || e.payload.status === "interrupted") this.lookSoon(e.threadId);
      return;
    }
    if (e.type !== "thread.upserted" && e.type !== "thread.deleted") return;
    const round = this.live.get(e.threadId);
    if (!round) return;
    if (e.type === "thread.deleted" || e.payload.archivedAt !== null) this.over(round, "stopped", "The chat was put away.", true);
    else if (e.payload.mode !== "auto") this.over(round, "stopped", "You switched to another way of working, so it no longer goes on by itself.");
  }

  /** The agents it starts say best where the work is. */
  private helper(item: Item<HelperPayload>): void {
    const round = this.live.get(item.threadId);
    if (!round) return;
    if (round.data.helpers[item.id] !== undefined) return this.tell();
    if (item.status !== "running") return;
    const { data } = round;
    const { name } = item.payload;
    const at = this.at(round);
    if (item.parentItemId === null && round.state === "running" && !data.watch) {
      const coded = Object.values(data.helpers).includes("code");
      if (name === "planner" && at === "code" && !coded && !data.planned && !data.picked) this.enter(round, "plan");
      else if ((name === "coder" || name === "ui-designer" || name === "module-writer") && at === "plan" && this.openPlan(item.threadId) === null && (this.stopOf(item.threadId) !== "plan" || data.planned) && this.partsBefore(round, "code").length === 0) this.enter(round, "code");
      else if (name === "tester" && at === "code" && this.partsBefore(round, "test").length === 0) this.enter(round, "test");
    }
    // A check that a helper wants for itself is not the review of the whole.
    data.helpers[item.id] = name === "reviewer" && item.parentItemId === null && !data.watch && (!data.picked || this.has(round, "review")) ? "review" : stepId(data.steps.find((s) => s.state === "now") ?? { stage: "plan" });
    this.save(round);
  }

  /** Before each call of a chat. */
  check(threadId: string, call: ToolCall): { block: string } | { note: string } | null {
    const said = this.deps.helpers.check(threadId, call);
    if (said && "block" in said) return said;
    const round = this.live.get(threadId);
    if (call.tool === "Bash" && typeof call.input.command === "string" && sends(call.input.command) && (round || this.keeps(threadId))) return !round || this.kept.of(threadId) === "no" ? { block: "Blocked: the user wants nothing sent from here, no push and no pull request. Leave the work committed on its branch and say where it is. If they ask for the pull request now, report step \"pull\" with a title and a text: the app asks them once and opens it. If they ask for a push, a merge or a deploy, call " + DIRECT + " and do it after their yes." } : { block: `Blocked: nothing is pushed, opened or merged by an agent. Commit your work; the app sends it at the step “Pull request”. If the user asked for this in their message, don't stop here: call ${DIRECT}, and after their yes run it again.` };
    if (!round?.data.planned && this.can(threadId) && this.stopOf(threadId) === "plan" && !this.isTaken(threadId) && !round?.data.watch && (call.tool === ADD_FOLDER || readOnly(call.tool, call.input) !== null)) return { block: "Blocked: the user wants to read the plan before anything changes. Look around as much as you need, show the plan with the plan tool, and end your answer. They start it with the button under the plan." };
    if (round && call.helper === null && !said) {
      const waits = this.waitingMessage(threadId);
      if (waits !== null && !this.told.has(waits)) {
        this.told.add(waits);
        return { note: NEXT.user };
      }
    }
    return said;
  }

  /** Also when the work is over: then it is sent through the app, after the user's yes. */
  private keeps(threadId: string): boolean {
    const kept = this.kept.of(threadId);
    return kept === "no" || (kept === "ask" && this.lastOver(threadId)?.data.kept === true);
  }

  /** In front of a message, for Claude. `plan` = the user started one. */
  note(run: Run, plan: boolean): string | null {
    const { threadId } = run;
    if (run.mode !== "auto" || !this.leads(threadId)) return null;
    let round = this.live.get(threadId);
    if (plan) {
      if (round) this.unask(round, null);
      round ??= this.begin(threadId, "plan");
      if (round.state === "paused") this.wake(round);
      round.data.planned = true;
      const steps = (this.deps.store.latestOfType(threadId, "proposed_plan")?.payload as { steps?: unknown[] } | undefined)?.steps?.length ?? 0;
      this.enter(round, "code");
      Object.assign(this.step(round, "plan"), { state: "done", words: steps > 0 ? plural(steps, "step") : null });
      this.save(round);
      return null;
    }
    this.stepsBack(run);
    if (!round && this.byUser(run) && this.isTaken(threadId)) return TAKEN_NOTE;
    return round && this.byUser(run) ? besideNote(this.nameAt(round), round.state === "paused") : null;
  }

  /** What does the work need now? Called after each answer, and every few seconds. */
  look(threadId: string): Promise<void> {
    return this.lock.run(threadId, async () => {
      let round = this.live.get(threadId);
      const thread = this.deps.store.getThread(threadId);
      if (!thread) return;
      // The end of an answer takes it away.
      if (round && round.data.ask !== null && !this.isBusy(threadId)) this.deps.store.setBadge(threadId, "question");
      if (round && round.state !== "running") return;
      const last = this.latest(threadId);
      if (!last || this.isBusy(threadId) || this.deps.switches?.waits(threadId)) return;
      const edited = last.status === "completed" && this.byUser(last) && this.edits(last.id);
      if (!round) {
        // It changed files without saying that it would. Notes and documents need no tests and no review.
        if (!edited || !this.editsCode(last.id) || this.isTaken(threadId) || !this.can(threadId) || this.deps.db.prepare("SELECT 1 FROM auto_rounds WHERE thread_id = ? AND created_at >= ?").get(threadId, last.requestedAt)) return;
        // Answers from before this was there stay as they were.
        if (Date.now() - Date.parse(last.completedAt ?? "") > RESTART_MS) return;
        round = this.begin(threadId, "test");
        return this.push(round, foundChanges(this.kept.of(threadId) === "no"), `found:${last.id}`);
      }
      const { data } = round;
      if (last.status === "failed") {
        // It goes on by itself.
        if (last.errorClass === "usage_limit") return;
        return void this.hold(round, last.errorText ?? "Something went wrong while the agent was answering.");
      }
      if (last.status === "interrupted") {
        if (last.stopRequestedAt !== null) {
          this.sleep(round, "You stopped it. Press Continue, or write what should be different.");
          return this.save(round);
        }
        if (Date.now() - Date.parse(last.completedAt ?? "") < RESTART_MS) return;
        return void this.hold(round, "The app was closed in the middle of this step.");
      }
      if (data.ask !== null || this.deps.runs().asking(threadId)) return;
      if (data.watch) {
        if (!edited || data.watch.fix !== null || last.requestedAt < data.watch.from) return this.watch(round);
        this.enter(round, "test");
        this.save(round);
        return this.push(round, foundChanges(this.kept.of(threadId) === "no"), `found:${last.id}`);
      }
      const plan = this.plan(threadId);
      if (plan === "open" && !data.planned) return;
      if (plan === "refused" && !data.planned) {
        this.sleep(round, "You said no to the plan. Write what you want instead.");
        return this.save(round);
      }
      if (data.gaveUp) return void this.hold(round, `The tests failed ${TRIES} times. Read what the agent says about it, and write how it should go on.`);
      // It is woken by itself. Once that can't come any more, this looks again within seconds.
      if (this.deps.later?.waits(threadId)) return;
      // Asked once is enough: what the user wrote after that is done now, and the step is theirs.
      if (data.askedOnce) return this.over(round, "stopped", `The steps end here, at “${this.nameAt(round)}”. You were asked about it once, so you are not asked again.`);
      if (!this.byUser(last)) data.nudges += 1;
      if (data.nudges >= NUDGES) data.askedOnce = true;
      if (data.nudges >= NUDGES) return void this.hold(round, `The agent stopped at the step “${this.nameAt(round)}” without finishing it. Read its last answer, then write what should happen, or let it go on.`);
      this.save(round);
      await this.push(round, [this.deps.later?.lost(threadId, last.completedAt ?? last.requestedAt), goOnText(this.nameAt(round))].filter(Boolean).join(" "), `after:${last.id}`);
    });
  }

  // ---------- the checks on GitHub ----------

  private async watch(round: Round): Promise<void> {
    const { data, threadId } = round;
    const { settleMs = SETTLE_MS, noChecksMs = NO_CHECKS_MS, tooLongMs = TOO_LONG_MS } = this.deps.times ?? {};
    const pull = this.deps.pull();
    const w = data.watch!;
    const pulls: Sent[] = data.pulls ?? [{ repo: "", number: data.pull! }];
    const all = await Promise.all(pulls.map(async (p) => {
        const [id, path] = [p.id ?? threadId, p.path ?? p.repo];
        return { ...p, id, path, view: await pull.get(id, path) };
      }));
    // Paused or put away meanwhile.
    if (this.live.get(threadId) !== round || round.state !== "running") return;
    const step = this.step(round, "checks");
    const words = (said: string) => {
      if (step.words === said) return;
      step.words = said;
      this.save(round);
    };
    if (all.some(({ view }) => view.not !== null || view.problem !== null)) return words("GitHub can’t be reached. It is tried again");
    const waited = Date.now() - Date.parse(w.since);
    const gone = all.find(({ view }) => view.pull === null);
    if (gone) return waited > noChecksMs ? this.over(round, "stopped", `Pull request ${gone.number}${inRepo(gone.repo)} is not there any more, so nothing is watched.`) : undefined;
    const there = all.map(({ repo, id, path, view }) => ({ repo, id, path, here: view.here, p: view.pull! }));
    const say = (some: typeof there) => `${capital(numbers(some.map((o) => o.p)))} ${some.length === 1 ? "is" : "are"}`;
    if (all.some(({ at, view }) => at !== keyOf(view.pull!, view.pull!.branch))) {
      data.pulls = there.map(({ repo, id, path, p }) => ({ repo, id, path, number: p.number, at: keyOf(p, p.branch) }));
      this.save(round);
    }
    const open = there.filter(({ p }) => p.state !== "merged");
    if (open.length === 0) return this.over(round, "done", `${say(there)} merged.`);
    const closed = open.find(({ p }) => p.state === "closed");
    if (closed) return this.over(round, "stopped", `Pull request ${closed.p.number} was closed on GitHub, so the work ends here. The branch is still there.`);
    const kept = this.kept.of(threadId);
    if (kept === "no") {
      step.words = "No longer watched, as you wanted";
      return this.over(round, "done", `${say(open)} open. Nothing more is sent, because you wanted it so, and the checks are no longer watched. To send new commits later, open the pull request beside this chat.`);
    }
    const bad = open.filter(({ p }) => p.mergeable === "conflict" || p.checks === "failed");
    // GitHub may still show what was before the last fix.
    const { repo, id, path, p } = (w.fix !== null ? open.find((o) => o.repo === (w.repo ?? "")) : (bad.find((o) => o.p.headSha !== w.about) ?? bad[0])) ?? open[0]!;
    if (kept === "ask" && (w.fix !== null || bad.length > 0)) {
      data.wished = true;
      return void this.hold(round, `${w.fix === null ? `Pull request ${p.number} needs a fix` : `There may be a fix for pull request ${p.number}`}, and you wrote something about not sending. Go on = the agent fixes it and the app sends the fix.`);
    }
    try {
      if (w.fix !== null) {
        // The reason may have been in another repo of this work.
        const dirty = open.find(({ here }) => (here?.unsaved ?? 0) > 0);
        if (dirty && !w.commit) {
          w.commit = true;
          this.save(round);
          return await pull.fix(dirty.id, "commit", `${w.fix}:commit`, dirty.path);
        }
        const fixed = open.filter(({ here }) => (here?.toPush.length ?? 0) > 0);
        if (fixed.length === 0) {
          Object.assign(w, { fix: null, about: null });
          return void this.hold(round, "The agent changed nothing about what failed on GitHub. Its last answer says why.");
        }
        for (const f of fixed) await pull.push(f.id, f.path);
        Object.assign(w, { fix: null, commit: false, since: now() });
        this.line(round, "checks", `Sent the fix to ${numbers(fixed.map((f) => f.p))}`);
        return words("Runs again after the fix");
      }
      if (bad.length > 0) {
        const conflict = p.mergeable === "conflict";
        if (w.about === p.headSha) return waited > tooLongMs ? void this.hold(round, "GitHub shows nothing new for more than an hour after the fix.") : undefined;
        const { host, owner, name } = p;
        if (this.deps.taken?.({ host, owner, name }, p.number)) return words("An automation of yours is working on this pull request");
        const failed = p.checkList.filter((c) => c.state === "failed").map((c) => c.name).join(", ");
        const what = `${conflict ? `The branch has a conflict with ${p.base}` : `${failed} failed on GitHub`}${inRepo(repo)}`;
        const tries = w.tries[repo] ?? 0;
        if (tries >= TRIES) return void this.hold(round, `${what}, also after ${TRIES} tries.`);
        const task: PullTask = conflict ? "main" : "checks";
        Object.assign(w, { tries: { ...w.tries, [repo]: tries + 1 }, repo, about: p.headSha, commit: false, fix: `auto:${round.id}:fix:${data.goes}:${task}:${p.headSha}` });
        this.line(round, "checks", `${what}. It is being fixed, try ${tries + 1} of ${TRIES}`, true);
        words(conflict ? "Conflict, being solved" : `Fixing ${failed}`.slice(0, 60));
        this.save(round);
        return await pull.fix(id, task, w.fix!, path);
      }
      const without = open.filter((o) => o.p.checks === null);
      if (without.length > 0 && waited < noChecksMs) return words("Waits for the first check");
      if (open.some((o) => o.p.checks === "running")) {
        if (waited > tooLongMs) return void this.hold(round, "The checks on GitHub still run after more than an hour. Look at them there, or go on waiting.");
        const checks = open.flatMap((o) => o.p.checkList);
        return words(`${checks.filter((c) => c.state !== "running").length} of ${checks.length} done`);
      }
      if (without.length === 0 && waited < settleMs) return;
      words(without.length < open.length ? "All passed" : open.length === 1 ? "No checks in this repo" : "No checks in these repos");
      const about = without.length === 0 ? ", all checks passed." : open.length === 1 ? ". This repo has no checks on GitHub." : `. There are no checks on GitHub for ${numbers(without.map((o) => o.p))}${without.length < open.length ? ", all others passed" : ""}.`;
      // A fix may have reached into one that had no work before.
      const more = (await this.works(threadId)).filter(({ view }) => view.not === null && view.pull === null && (view.here?.commits ?? 0) > 0);
      this.over(round, "done", `Done. ${say(open)} ready${about}${more.length === 0 ? "" : ` The new commits${inRepos(more)} are in no pull request yet. Open one beside this chat.`}`);
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      if (w.fix !== null && this.commanded(w.fix) === null) w.fix = null;
      this.hold(round, err.message);
    }
  }

  // ---------- for the page ----------

  view(threadId: string): AutoView {
    const { store } = this.deps;
    if (!store.getThread(threadId)) throw threadNotFound();
    const round = this.live.get(threadId) ?? this.lastOver(threadId);
    return { stop: this.stopOf(threadId), can: this.can(threadId), taken: this.can(threadId) && this.isTaken(threadId), round: round && this.shown(round) };
  }

  private lastOver(threadId: string): Round | null {
    const r = this.deps.db.prepare("SELECT * FROM auto_rounds WHERE thread_id = ? ORDER BY rowid DESC LIMIT 1").get(threadId) as Record<string, string> | undefined;
    return r ? { id: r.id!, threadId, state: r.state as Round["state"], data: JSON.parse(r.data_json!), createdAt: r.created_at! } : null;
  }

  private shown(round: Round): AutoRound {
    const { decisions } = this.deps;
    const { data, threadId } = round;
    const last = this.latest(threadId);
    const d = data.ask === null ? null : decisions.byKey(data.ask);
    const ask = d?.kind === "auto" && d.status === "open" ? { decisionId: d.id, what: d.details.what, title: d.title, text: d.details.text, yes: d.details.yes, no: d.details.no, pull: d.details.pull } : null;
    let state: AutoRound["state"] = round.state;
    let why = data.why;
    let waitsUntil: string | null = null;
    const planReady = round.state === "running" && !data.planned && this.plan(threadId) === "open" && !this.isBusy(threadId);
    if (round.state === "running") {
      const asks = ask ? ask.title : last?.status === "waiting" || this.deps.runs().asking(threadId) ? "The agent asked you something in the chat." : planReady ? "The plan is ready. Read it and start it, or write in the chat what should be different." : null;
      if (asks) [state, why] = ["asking", asks];
      else if (last?.errorClass === "usage_limit" && !this.isBusy(threadId)) [waitsUntil, why] = [last.usageLimitResetAt, last.errorText ?? why];
      else if (!this.isBusy(threadId)) why = this.deps.later?.waits(threadId) ?? why;
    }
    return { id: round.id, state, why, waitsUntil, steps: this.listOf(round).map((s) => (s.state === "now" && state === "asking" ? { ...s, state: "asks" } : s)), helpers: this.helpersOf(round), pull: data.pull, ask, planReady };
  }
  private helpersOf({ threadId, data }: Round): AutoHelper[] {
    return this.deps.helpers.list(threadId).flatMap((h) => (data.helpers[h.id] === undefined ? [] : [{ ...h, stage: data.helpers[h.id]! }]));
  }

  // ---------- the small parts ----------

  private latest(threadId: string): Run | null {
    const r = this.deps.db.prepare("SELECT id FROM runs WHERE thread_id = ? AND status NOT IN ('queued', 'cancelled') ORDER BY COALESCE(started_at, requested_at) DESC, ordinal DESC LIMIT 1").get(threadId) as { id: string } | undefined;
    return r ? this.deps.store.getRun(r.id) : null;
  }
  private running(threadId: string): Run | null {
    const last = this.latest(threadId);
    return last && (ACTIVE_RUN_STATUSES as readonly string[]).includes(last.status) ? last : null;
  }
  /** Answering, or about to. */
  private isBusy(threadId: string): boolean {
    return this.deps.db.prepare(`SELECT 1 FROM runs WHERE thread_id = ? AND (status IN (${ACTIVE_RUN_STATUSES.map((s) => `'${s}'`).join(", ")}) OR (status = 'queued' AND queue_held = 0)) LIMIT 1`).get(threadId) !== undefined;
  }
  private waitingMessage(threadId: string): string | null {
    return (this.deps.db.prepare("SELECT id FROM runs WHERE thread_id = ? AND status = 'queued' AND queue_held = 0 AND source = 'user' ORDER BY queue_position LIMIT 1").get(threadId) as { id: string } | undefined)?.id ?? null;
  }
  /** Not one of our own messages. */
  private byUser(run: Run | null): boolean {
    // What was planned for later in this chat is beside the work, like a message.
    if (run?.source !== "user" && run?.source !== "schedule") return false;
    const by = this.deps.db.prepare("SELECT command_id AS id FROM command_receipts WHERE thread_id = ? AND json_extract(result_json, '$.runId') = ? AND json_extract(result_json, '$.userItemId') = ?").get(run.threadId, run.id, run.userItemId) as { id: string } | undefined;
    return !by?.id.startsWith("auto:");
  }
  private commanded(commandId: string): string | null {
    return (this.deps.db.prepare("SELECT command_id AS id FROM command_receipts WHERE command_id = ?").get(commandId) as { id: string } | undefined)?.id ?? null;
  }
  private edits(runId: string): boolean {
    return this.deps.db.prepare("SELECT 1 FROM items WHERE run_id = ? AND type = 'file_change' AND status = 'completed' LIMIT 1").get(runId) !== undefined;
  }
  private editsCode(runId: string): boolean {
    const all = this.deps.db.prepare("SELECT COALESCE(json_extract(payload_json, '$.input.file_path'), '') AS path FROM items WHERE run_id = ? AND type = 'file_change' AND status = 'completed'").all(runId) as { path: string }[];
    return all.some(({ path }) => !DOCUMENT.test(path));
  }
  private changedFiles(round: Round): boolean {
    return this.deps.db.prepare("SELECT 1 FROM items WHERE thread_id = ? AND type = 'file_change' AND status = 'completed' AND created_at >= ? LIMIT 1").get(round.threadId, round.createdAt) !== undefined;
  }
  /** The newest plan, if it says something about what comes next. */
  private plan(threadId: string): "open" | "refused" | null {
    const last = this.deps.store.latestOfType(threadId, "proposed_plan");
    const round = this.live.get(threadId);
    const state = (last?.payload as { state?: string } | undefined)?.state;
    if (!last || !round || last.createdAt < round.createdAt) return null;
    if (state === "refused") return "refused";
    const waits = this.deps.decisions.byKey(`plan:${last.id}`)?.status;
    return state === "open" && (waits === "open" || waits === "answering") ? "open" : null;
  }
  private openPlan(threadId: string): "open" | null {
    return this.plan(threadId) === "open" ? "open" : null;
  }
}

/** The second is only asked when the first lets the call through. */
export function both(first: { block: string } | { note: string } | null, then: () => { block: string } | { note: string } | null): { block: string } | { note: string } | null {
  if (first && "block" in first) return first;
  const second = then();
  if (first === null || second === null || "block" in second) return second ?? first;
  return { note: `${first.note}\n\n${second.note}` };
}

/** The chat's own rules come first; what an agent is told along the way is put together. */
export async function withAuto(own: { block: string } | { note: string } | null, rest: () => ToolVerdict | Promise<ToolVerdict>): Promise<ToolVerdict> {
  if (own && "block" in own) return { decision: "block", reason: own.block };
  const verdict = await rest();
  return own ? { ...verdict, note: [own.note, verdict.note].filter(Boolean).join("\n\n") } : verdict;
}

const sends = (text: string): boolean =>
  readCommandLine(text).commands.some(({ words: [name, ...args] }) => {
    if (name === "gh") return args[0] === "pr" && /^(create|merge|ready|close|reopen|comment|review|edit)$/.test(args[1] ?? "");
    return name === "git" && args.find((a, i) => !a.startsWith("-") && args[i - 1] !== "-C" && args[i - 1] !== "-c") === "push";
  });
