import { randomUUID } from "node:crypto";
import { stopCommand } from "./commandStop.ts";
import { providerOf, whoAnswers } from "../../../shared/providers.ts";
import type { ContextSaid } from "../../../shared/context.ts";
import { openQuestion } from "../../../shared/openQuestion.ts";
import type { DatabaseSync } from "node:sqlite";
import { DEFAULT_THREAD_TITLE, type ChatStore } from "../chats/store.ts";
import type { StreamBuffer } from "../chats/streamBuffer.ts";
import type { RunEnd } from "../chats/itemsFromProvider.ts";
import type { ApprovalPayload, Item, QuestionPayload, Run } from "../chats/types.ts";
import { AppError } from "../lib/errors.ts";
import { KeyedLock } from "../lib/keyedLock.ts";
import type { Provider, ToolVerdict } from "../providers/types.ts";
import { answersInWords } from "../tools/questions.ts";
import type { AskAnswer, Asks } from "./asks.ts";
import { titleFrom } from "../chats/title.ts";
import { hasMessageBefore } from "../chats/flagged.ts";
import { executeRun, RunHandle, type ExecutorDeps } from "./runExecutor.ts";
import { RunStore } from "./runStore.ts";
import { switchedPrompt } from "../limits/switch.ts";
import { SessionPool } from "./sessionPool.ts";
import type { DispatchInput, DispatchResult } from "./types.ts";

/** A chat's Claude process is closed after this long without work; the next message resumes it. */
const IDLE_CLOSE_MS = 10 * 60_000;

const CLOSED_NOTICE = "Z7 Code was closed before Claude finished this. Send a message to go on.";
const GOES_ON_NOTICE = "Z7 Code was restarted. Claude goes on where it was cut off.";
const TOO_OFTEN_NOTICE = "Z7 Code was closed three times while Claude worked on this, so it no longer goes on by itself. Send a message to go on.";
const CLOSED_CARD = "Z7 Code was closed before you answered. If it is still needed, you are asked again.";

/** For Claude. */
const GO_ON_PROMPT =
  "Continue where you left off. Your last turn was cut short, so a command or other action it started may have finished or may still be running. Before you repeat one that changes state, confirm it did not take effect and is not still running.";
const GO_ON_AFTER_LIMIT = "Continue where you left off. Before you repeat a command that changes something, check that it did not take effect already.";
const MAX_GO_ON = 3;
const GO_ON_WINDOW_MS = 5 * 60_000;
/** After this long the user has likely moved on. */
const STALE_MS = 24 * 60 * 60_000;
/** The weekly limit can end while the computer sleeps for a few days. */
const LIMIT_STALE_MS = 7 * STALE_MS;
const ELSEWHERE_MS = 3_000;
const LIMIT_CHECK_MS = 20_000;
/** A chat that waits for the user takes no place, but its Claude stays open. More than this many are not kept beside the others. */
const MAX_WAITING = 8;
const PUT_AWAY = "This chat was put away, so it no longer needs an answer.";
const HELD_MESSAGE = "All agents are stopped, so it waits. Press “Go on anyway” to let this chat go on.";
/** For Claude. */
const NOT_NOW = "The app is stopping this chat because a limit was reached. Nothing is wrong with this call. Make it again when you are told to go on.";
const STARTED_MESSAGE = "This message is no longer waiting: it was sent already, or it was removed.";
const ANSWERED_MESSAGE = "This request was already answered, or the answer is no longer needed.";

export interface RunManagerDeps {
  db: DatabaseSync;
  store: ChatStore;
  stream: StreamBuffer;
  provider: Provider;
  idleMs?: number;
  retryMs?: number;
  stopGraceMs?: number;
  /** How many chats may be answered at the same time. One that waits for the user does not count. */
  atOnce?: () => number;
  skillsFor?: ExecutorDeps["skillsFor"];
  skillsNamed?: ExecutorDeps["skillsNamed"];
  decided?: ExecutorDeps["decided"];
  remembered?: ExecutorDeps["remembered"];
  rulesGiven?: ExecutorDeps["rulesGiven"];
  pageOf?: ExecutorDeps["pageOf"];
  folderFor?: ExecutorDeps["folderFor"];
  filesFor?: ExecutorDeps["filesFor"];
  keepPicture?: ExecutorDeps["keepPicture"];
  asks?: Asks;
  snapshots?: ExecutorDeps["snapshots"];
  plans?: ExecutorDeps["plans"];
  checklist?: ExecutorDeps["checklist"];
  autoNote?: ExecutorDeps["autoNote"];
  catchUp?: ExecutorDeps["catchUp"];
  flagged?: ExecutorDeps["flagged"];
  /** Whether another program has the Claude session of this chat open. */
  isOpenElsewhere?: (threadId: string) => Promise<boolean>;
  elsewhereMs?: number;
  /** What stops everything: Claude's own limits, this computer, the user. Left out = nothing does. */
  limits?: LimitGate;
  /** The user wrote a message, and the chat may need a better title. */
  wrote?: (threadId: string) => void;
  /** An answer ended; its program still runs. */
  answered?: (threadId: string) => void;
  /** Other programs than Claude make a chat shorter when it has more than `at` in view. */
  tooLong?: ExecutorDeps["tooLong"];
  /** Claude could not be reached for minutes. True = `limits` holds everything now, and it goes on when it can be. */
  unreachable?: () => Promise<boolean>;
  /** How long a step may still go on then. */
  stepMs?: number;
  /** Claude's own limit stopped this chat. Resolves to who it goes on with now, the chat switched already; null = it waits. */
  atLimit?: (threadId: string) => Promise<string | null>;
}

/** Decides who may not go on; `Stops` in `limits/stops.ts`. */
export interface LimitGate {
  hold(threadId: string): { text: string; until: string | null } | null;
  /** Remember this answer: it goes on when the limit is over. */
  stopped(runId: string): void;
  /** An answer has cost something. */
  look(): void;
  /** What a limit stopped goes on without the user. */
  goesOn(): boolean;
}

/**
 * Owns every run and every Claude process. Runs belong to the server, not to a socket. Everything that
 * decides about a chat's runs happens under that chat's lock; the answer itself runs outside it.
 */
export class RunManager {
  private readonly deps: RunManagerDeps;
  private readonly runs: RunStore;
  private readonly sessions: SessionPool;
  private readonly lock = new KeyedLock();
  /** Chats with a run being executed by this process, and its end. */
  private readonly active = new Map<string, { handle: RunHandle; done: Promise<void> }>();
  private readonly idleTimers = new Map<string, NodeJS.Timeout>();
  private readonly stopping = new AbortController();
  /** Folders something else works in for a moment (undo). */
  private readonly held = new Set<string>();
  /** The user lets these work while another chat changes the same folder, until the app is closed. */
  private readonly together = new Set<string>();
  private limitTimer: NodeJS.Timeout | undefined;
  /** Chats whose next message waits until their Claude session is closed in the terminal. */
  private readonly elsewhere = new Set<string>();
  private elsewhereTimer: NodeJS.Timeout | undefined;

  constructor(deps: RunManagerDeps) {
    this.deps = deps;
    this.runs = new RunStore(deps.db);
    this.sessions = new SessionPool(deps.provider);
  }

  /**
   * Call once at start-up. Nothing runs yet, so whatever the database still calls unfinished was cut off when the
   * app closed. It goes on by itself; so do messages that wait.
   */
  recover(): void {
    const { store, asks } = this.deps;
    const now = Date.now();
    const goOn: Run[] = [];
    for (const { id, threadId, queued } of this.runs.unfinished()) {
      if (queued) continue;
      try {
        const thread = store.getThread(threadId);
        const run = store.getRun(id)!;
        if (!thread) {
          store.setRunStatus(id, "interrupted");
          continue;
        }
        const kept = run.stopRequestedAt === null && thread.archivedAt === null && thread.claudeSessionReady ? this.openQuestion(run) : null;
        this.endItems(run, kept?.id);
        if (kept) {
          // It waits for the user, not for Claude; the answer makes Claude go on.
          store.setRunStatus(id, "completed");
          store.holdQueued(threadId);
          store.setBadge(threadId, "question");
          continue;
        }
        const fresh = now - Date.parse(this.runs.lastSeen(id)) < STALE_MS && run.stopRequestedAt === null && thread.archivedAt === null;
        // Claude never got it, or has no memory of it: the message itself goes again.
        if (fresh && !thread.claudeSessionReady) {
          store.setRunStatus(id, "queued");
          continue;
        }
        const often = this.runs.continuedSince(threadId, new Date(now - GO_ON_WINDOW_MS).toISOString()) >= MAX_GO_ON;
        const goes = fresh && !often;
        store.upsertItem({ id: `${id}:closed`, threadId, runId: id, type: "notice", status: "completed", text: (goes ? GOES_ON_NOTICE : often && fresh ? TOO_OFTEN_NOTICE : CLOSED_NOTICE).replaceAll("Claude", whoAnswers(run.model ?? thread.model)), payload: {} });
        store.setRunStatus(id, "interrupted");
        if (goes) goOn.push(run);
        else store.holdQueued(threadId);
      } catch (err) {
        console.error(`could not clean up run ${id} after a restart`, err);
      }
    }
    void Promise.all(goOn.map((run) => this.goOn(run, "restart_continue", GO_ON_PROMPT).catch((err: unknown) => console.error(`run ${run.id} could not go on after the restart`, err)))).then(() => this.startWaiting());
    this.watchLimits();
  }

  /** What Claude itself asks. A helper is gone with its process, so it asks again. */
  private openQuestion(run: Run): Item<QuestionPayload> | null {
    return (this.deps.store.unfinishedItems(run.id).find((i) => i.type === "user_input_request" && (i.payload as QuestionPayload).helper === null) as Item<QuestionPayload> | undefined) ?? null;
  }

  private endItems(run: Run, but?: string): void {
    const { store, asks } = this.deps;
    for (const item of store.unfinishedItems(run.id)) {
      if (item.id === but) continue;
      asks?.closed(item.id, CLOSED_CARD);
      store.upsertItem({ id: item.id, threadId: run.threadId, runId: run.id, type: item.type, status: "cancelled", payload: item.payload });
    }
  }

  /** Once per run, however often it is asked. */
  private goOn(run: Run, source: "restart_continue" | "limit_resume", prompt: string): Promise<DispatchResult> {
    const { store } = this.deps;
    const message = store.getItem(run.userItemId);
    // Without a conversation to go on with, the message goes again as it was.
    const again = store.getThread(run.threadId)?.claudeSessionReady === false;
    const { attachments, comments, plan } = (message?.payload ?? {}) as Pick<DispatchInput, "attachments" | "comments" | "plan">;
    return this.dispatch({ commandId: `go-on:${run.id}`, threadId: run.threadId, text: again ? (message?.text ?? prompt) : prompt, ...(again ? { ...(attachments ? { attachments } : {}), ...(comments ? { comments } : {}), ...(plan ? { plan } : {}) } : {}), source, continuationOfRunId: run.id, first: true });
  }

  /** Chats that wait for Claude's usage limit go on when it ends. */
  private watchLimits(): void {
    this.limitTimer = setInterval(() => this.checkLimits(), LIMIT_CHECK_MS);
    this.limitTimer.unref();
    this.checkLimits();
  }

  /** `now` for tests. `asked` = the user wants it, also when they switched off that it happens by itself. */
  checkLimits(now = Date.now(), asked = false): void {
    const all = asked || this.deps.limits?.goesOn() !== false;
    const goes: string[] = [];
    for (const threadId of this.runs.limited()) {
      if (this.deps.limits?.hold(threadId)) continue;
      const last = this.runs.latest(threadId);
      if (!last || last.errorClass !== "usage_limit" || last.stopped || last.resetAt === null || last.endedAt === null || !(all || last.goesOn)) continue;
      const [ends, failed] = [Date.parse(last.resetAt), Date.parse(last.endedAt)];
      // A limit that was over before it was hit says nothing about when to try again.
      if (ends <= failed || ends > now || now - ends > LIMIT_STALE_MS) continue;
      goes.push(threadId);
    }
    // What the user wrote meanwhile comes after that, or alone where nothing goes on by itself.
    void this.goOnInOrder(goes).then(() => this.startWaiting());
  }

  /** The user wants this chat to go on when the limit is over, also after they said no or where that is switched off for all. */
  resumeAfterLimit(threadId: string): Promise<void> {
    return this.lock.run(threadId, () => {
      const last = this.runs.latest(threadId);
      if (last?.errorClass !== "usage_limit" || this.active.has(threadId)) throw new AppError("conflict", "This chat no longer waits for a limit. Send a message to go on.");
      this.deps.store.setGoesOn(threadId, last.id);
    });
  }

  /** One line for all who ask, one chat after the other, so they keep their order; how many work at once is up to the line. Never rejects. */
  goOnInOrder(threadIds: readonly string[]): Promise<void> {
    for (const id of threadIds) this.goingOn = this.goingOn.then(() => this.goOnAfterLimit(id)).catch((err: unknown) => console.error(`chat ${id} could not go on after the limit`, err));
    return this.goingOn;
  }
  private goingOn: Promise<void> = Promise.resolve();

  /** What a limit stopped goes on where it was. Not when the user stopped it meanwhile or put it away; twice is once. */
  async goOnAfterLimit(threadId: string): Promise<void> {
    await this.putAway();
    const last = this.runs.latest(threadId);
    const thread = this.deps.store.getThread(threadId);
    if (!last || last.errorClass !== "usage_limit" || last.stopped || !thread || thread.archivedAt !== null || thread.deletedAt !== null || this.active.has(threadId)) return;
    await this.goOn(this.deps.store.getRun(last.id)!, "limit_resume", GO_ON_AFTER_LIMIT);
  }

  /** An answer that has just ended still takes a place for a moment: its chat would be passed over, or a later one be first. */
  private async putAway(): Promise<void> {
    for (const [threadId, { handle, done }] of [...this.active]) {
      if (this.deps.store.getRun(handle.runId)?.status !== "failed") continue;
      await done.catch(() => {});
      await this.lock.run(threadId, () => {});
    }
  }

  /** A limit was reached or is over: what is being answered stops after its step, or goes on after all. */
  followLimits(): void {
    const { limits } = this.deps;
    if (!limits) return;
    for (const [threadId, { handle }] of this.active) {
      const hold = limits.hold(threadId);
      if (hold) limits.stopped(handle.runId);
      if (hold || handle.paused) handle.pause(hold && limitEnd(hold));
    }
  }

  /** How many agents use Claude right now. */
  working(): number {
    return [...this.active.values()].filter((a) => !a.handle.waits).length;
  }
  /** It stops as soon as its step is over. */
  isStopping(threadId: string): boolean {
    return this.active.get(threadId)?.handle.paused != null;
  }

  /** Before each call: nothing new begins when the chat is about to stop. Null = go ahead. */
  async before(threadId: string, callId: string | undefined): Promise<ToolVerdict | null> {
    const handle = this.active.get(threadId)?.handle;
    if (!handle?.paused) return null;
    return callId !== undefined && (await handle.hold(callId)) ? null : { decision: "block", reason: NOT_NOW };
  }

  /** It waits for the end of Claude's usage limit, so nothing else is tried until then. */
  private isLimited(threadId: string): boolean {
    const last = this.runs.latest(threadId);
    const model = this.deps.store.getThread(threadId)?.model;
    // The limit of Claude is none of another program.
    if (last && model !== undefined && providerOf(model) !== "claude") return false;
    return last !== null && last.status === "failed" && last.errorClass === "usage_limit" && !last.stopped && last.resetAt !== null && Date.parse(last.resetAt) > Date.now();
  }

  /**
   * Stop the answer, and don't let the chat go on by itself. Messages that wait stay in the chat until the user sends
   * or removes them. Resolves at once; the end shows in the chat.
   */
  stop(threadId: string): Promise<void> {
    const { store } = this.deps;
    return this.lock.run(threadId, () => {
      store.holdQueued(threadId);
      const running = this.active.get(threadId)?.handle;
      const last = this.runs.latest(threadId);
      if (running) store.setStopRequested(running.runId);
      else if (last?.errorClass === "usage_limit" && !last.stopped) store.setStopRequested(last.id);
      running?.stop();
    });
  }

  /** Change a message that waits, or take it out (`text` null). */
  changeWaiting(threadId: string, runId: string, text: string | null): Promise<void> {
    return this.lock.run(threadId, () => {
      if (text !== null && text.trim() === "") throw new AppError("bad_request", "Write something, or remove the message.");
      if (!this.deps.store.changeQueued(threadId, runId, { text })) throw new AppError("conflict", STARTED_MESSAGE);
    });
  }

  /** The last message never got to Claude (no folder, no clone, Claude did not start): try it once more. Twice is once. */
  tryAgain(threadId: string): Promise<void> {
    return this.lock.run(threadId, () => {
      const last = this.runs.latest(threadId);
      if (last && !this.isBusy(threadId) && this.deps.store.tryAgain(last.id)) this.startNext(threadId, true);
    });
  }

  /** Don't wait: into the answer in progress when its agents work, else that is stopped for this one. */
  sendWaitingNow(threadId: string, runId: string): Promise<void> {
    return this.lock.run(threadId, () => {
      if (this.deps.limits?.hold(threadId)) throw new AppError("conflict", HELD_MESSAGE);
      if (this.joinsQueued(threadId, runId)) return;
      if (!this.deps.store.changeQueued(threadId, runId, { first: true })) throw new AppError("conflict", STARTED_MESSAGE);
      const running = this.active.get(threadId)?.handle;
      if (running) return running.stop();
      if (this.sharedWith(threadId) !== null) this.together.add(threadId);
      this.startNext(threadId, true, true);
    });
  }

  /** What a message in line waits for: the chat that works in the same folder, else that so many work already. */
  waitsFor(threadId: string): { chat: { id: string; title: string } | null; most: number | null } {
    const other = this.sharedWith(threadId);
    const chat = other === null ? null : this.deps.store.getThread(other);
    const most = this.deps.atOnce?.() ?? Infinity;
    return { chat: chat && { id: chat.id, title: chat.title }, most: this.atWork() >= most ? most : null };
  }

  /** `work` gets the folder for itself; no chat changes it meanwhile. */
  async alone<T>(folder: string, work: () => Promise<T>): Promise<T> {
    if (this.held.has(folder) || this.isTaken(folder)) throw new AppError("busy", "A chat is changing these files right now. Wait until it is done, or press Stop.");
    this.held.add(folder);
    try {
      return await work();
    } finally {
      this.held.delete(folder);
      this.startWaiting();
    }
  }

  /** The folder goes away: no process may stay in it. A new one starts with the next message. */
  async closeIn(folder: string): Promise<void> {
    const chats = this.deps.store.listThreads({ includeArchived: true }).filter((t) => t.worktreePath === folder && this.sessions.has(t.id));
    await Promise.all(chats.map(({ id }) => this.lock.run(id, () => (this.active.has(id) ? undefined : this.sessions.close(id)))));
  }

  /** Stop what runs and end its process; then `then`. A message that arrives meanwhile waits for the result. */
  private async settle(threadId: string, then: () => void): Promise<void> {
    const { store } = this.deps;
    await this.lock.run(threadId, async () => {
      for (const id of this.runs.queued(threadId)) store.setRunStatus(id, "cancelled");
      const running = this.active.get(threadId);
      running?.handle.stop();
      await running?.done;
      clearTimeout(this.idleTimers.get(threadId));
      this.idleTimers.delete(threadId);
      await this.sessions.close(threadId);
      const late = this.lateQuestion(threadId);
      if (late) this.dropQuestion(late, PUT_AWAY);
      this.deps.asks?.closedAll(threadId, PUT_AWAY);
      store.setBadge(threadId, null);
      then();
    });
  }

  /** Put a chat away, or bring it back. */
  async archive(threadId: string, archived: boolean): Promise<void> {
    const { store } = this.deps;
    if (archived)
      await this.settle(threadId, () => {
        // Brought back later, it doesn't go on by itself.
        const last = this.runs.latest(threadId);
        if (last?.errorClass === "usage_limit" && !last.stopped) store.setStopRequested(last.id);
        store.setThreadArchived(threadId, true);
      });
    else store.setThreadArchived(threadId, false);
  }

  /** Twice is fine: the chat is gone either way. */
  async remove(threadId: string): Promise<void> {
    const { store } = this.deps;
    await this.settle(threadId, () => {
      if (store.getThread(threadId)) store.deleteThread(threadId);
    });
  }

  /** Claude was not reached. Null = nothing waits for that, so the answer failed. */
  private async unreachable({ id, threadId }: Run): Promise<RunEnd | null> {
    const { limits } = this.deps;
    const hold = (await this.deps.unreachable?.()) ? limits?.hold(threadId) : null;
    if (!hold) return null;
    limits!.stopped(id);
    return limitEnd(hold);
  }

  /** A question from before a restart. The answer goes to Claude as a message. */
  private lateQuestion(threadId: string): Item<QuestionPayload> | null {
    const last = this.runs.latest(threadId);
    return last === null || this.active.has(threadId) ? null : this.openQuestion(this.deps.store.getRun(last.id)!);
  }

  private dropQuestion(item: Item, reason: string): void {
    this.deps.asks?.closed(item.id, reason);
    this.deps.store.upsertItem({ id: item.id, threadId: item.threadId, runId: item.runId!, type: item.type, status: "cancelled", payload: item.payload });
  }

  /** What the user writes while something is asked is the answer. */
  asking(threadId: string): Item<QuestionPayload> | null {
    const running = this.active.get(threadId)?.handle;
    return running ? (openQuestion(this.deps.store.unfinishedItems(running.runId)) as Item<QuestionPayload> | null) : this.lateQuestion(threadId);
  }

  /** The user's answer to an `approval_request` item. */
  async answerApproval(threadId: string, itemId: string, answer: AskAnswer): Promise<void> {
    const item = this.deps.store.getItem(itemId) as Item<ApprovalPayload> | null;
    const handle = this.active.get(threadId)?.handle;
    if (item?.status === "pending" && item.id === this.lateQuestion(threadId)?.id) {
      const { store } = this.deps;
      const { questions } = item.payload as unknown as QuestionPayload;
      const { answers = {}, text } = answer;
      store.upsertItem({ id: item.id, threadId, runId: item.runId!, type: item.type, status: "resolved", payload: { ...item.payload, answers, text: text ?? null } });
      const words = answersInWords(questions, answers, text);
      await this.dispatch({ commandId: `answer:${item.id}`, threadId, text: `The user answered what you asked:\n${questions.map((q, i) => `- ${q.question}\n  ${words[i]}`).join("\n")}\nGo on from there.`, source: "restart_continue", continuationOfRunId: item.runId!, first: true });
      return;
    }
    if (!item || item.nativeId === null || !handle || item.runId !== handle.runId || !handle.answer?.(item, answer)) throw new AppError("conflict", ANSWERED_MESSAGE);
  }

  /** Store a message and start answering it, or queue it behind the current answer. Returns before the answer. */
  dispatch(given: DispatchInput): Promise<DispatchResult> {
    const { store } = this.deps;
    const threadId = store.agentOf(given.threadId);
    const at = threadId === given.threadId ? null : store.getThread(given.threadId)!;
    const input = at === null ? given : { ...given, threadId, text: `This is about ${at.title}, in ${at.worktreePath}, a folder on this chat's list. Paths begin there.\n\n${given.text}` };
    return this.lock.run(threadId, () => {
      if (this.stopping.signal.aborted) throw new AppError("busy", "Z7 Code is closing. Start it again, then send your message.");
      if (!this.runs.hasReceipt(input.commandId) && store.getThread(threadId)?.archivedAt) {
        throw new AppError("conflict", "This chat is archived. Bring it back from the archive, then send your message.");
      }
      // What was written before goes in before it.
      this.joinWaiting(threadId);
      if (this.joins(input)) return { kind: "started", runId: this.active.get(threadId)!.handle.runId };
      // Waiting messages go first, even when nothing is running.
      // While the limit lasts it would only fail the same way. The user can still send it now.
      const limited = !input.first && this.isLimited(threadId);
      const wait = this.isBusy(threadId) || limited || (!input.first && this.runs.nextQueued(threadId) !== null) || !this.hasRoom(threadId);
      const late = this.lateQuestion(threadId);
      const { run, duplicate } = store.sendMessage({ ...input, status: wait ? "queued" : "starting" });
      if (duplicate) return { kind: "replayed", runId: run.id };
      if (wait && input.first) store.changeQueued(threadId, run.id, { first: true });
      if (!wait && late) this.dropQuestion(late, "You went on in the chat.");
      if ((run.ordinal === 1 || !hasMessageBefore(store, run)) && store.getThread(threadId)?.title === DEFAULT_THREAD_TITLE) store.renameThread(threadId, titleFrom(input.text, input.attachments?.[0]?.name));
      if (run.source === "user") this.deps.wrote?.(threadId);
      if (!wait) {
        this.launch(run);
        return { kind: "started", runId: run.id };
      }
      this.startNext(threadId, !limited);
      return { kind: "queued", runId: run.id, position: this.runs.queuedCount(threadId) };
    });
  }

  /** While helpers work the main agent is free, so what the user writes goes to it now, into the same answer. */
  private joins({ commandId, threadId, text, source = "user", ...input }: DispatchInput): boolean {
    const { store } = this.deps;
    const handle = this.active.get(threadId)?.handle;
    if (!handle?.join || source !== "user" || input.plan || input.later || input.first || text.trim() === "" || this.runs.hasReceipt(commandId) || this.runs.nextQueued(threadId) !== null) return false;
    const run = this.sameWay(handle);
    if (!run) return false;
    // With it a message that was read back from Claude's own history is known as this one.
    const id = randomUUID();
    if (!handle.join({ text, ...input }, id)) return false;
    store.joinRun({ commandId, threadId, text, ...input }, run.id, id);
    return true;
  }

  /** Switched since: that counts from the next answer on, so then nothing more goes into this one. */
  private sameWay(handle: RunHandle): Run | null {
    const run = this.deps.store.getRun(handle.runId);
    const thread = run && this.deps.store.getThread(run.threadId);
    return !run || !thread || run.mode !== thread.mode || run.model !== thread.model || handle.effort !== thread.effort || handle.agent !== thread.agentType ? null : run;
  }

  /** Helpers may have begun: what waits goes to the main agent now, not only when all of them are done. */
  private letIn(threadId: string): void {
    if (this.stopping.signal.aborted || this.runs.nextQueued(threadId) === null) return;
    this.lock.run(threadId, () => this.joinWaiting(threadId)).catch((err: unknown) => console.error(`could not give chat ${threadId} what waits`, err));
  }

  /** Under the lock. In order: one that can't go in holds up those after it. */
  private joinWaiting(threadId: string): void {
    for (let next = this.runs.nextQueued(threadId); next !== null && this.joinsQueued(threadId, next); ) next = this.runs.nextQueued(threadId);
  }

  /** Under the lock. The same as `joins`, for a message that waits. False = it waits on. */
  private joinsQueued(threadId: string, runId: string): boolean {
    const { store } = this.deps;
    const handle = this.active.get(threadId)?.handle;
    const waits = store.getRun(runId);
    if (!handle?.join || waits?.status !== "queued" || waits.threadId !== threadId || waits.source !== "user") return false;
    const run = this.sameWay(handle);
    const item = store.getItem(waits.userItemId);
    const { attachments, comments, plan, later } = (item?.payload ?? {}) as Pick<DispatchInput, "attachments" | "comments" | "plan" | "later">;
    const text = item?.text ?? "";
    if (!run || plan || later || text.trim() === "") return false;
    const id = randomUUID();
    if (!handle.join({ text, ...(attachments ? { attachments } : {}), ...(comments ? { comments } : {}) }, id)) return false;
    store.joinQueued(runId, run.id, id);
    return true;
  }

  /** Something the app has to tell the main agent now. False = it can't have it: no answer is going on, or no helper works. */
  tellMain(threadId: string, text: string): boolean {
    return this.active.get(threadId)?.handle.add?.({ text, from: "app" }) ?? false;
  }

  /** Stop all Claude processes. Unfinished runs keep their status: start-up recovery decides about them. */
  async shutdown(): Promise<void> {
    this.stopping.abort();
    clearInterval(this.limitTimer);
    clearInterval(this.elsewhereTimer);
    for (const timer of this.idleTimers.values()) clearTimeout(timer);
    this.idleTimers.clear();
    await this.sessions.closeAll();
    await Promise.all([...this.active.values()].map((a) => a.done));
    // A process that came up while the others were closing.
    await this.sessions.closeAll();
    this.deps.stream.flush();
  }

  /** Start what is in line, as far as there is room. Call it when there may be more room than before. */
  startWaiting(): void {
    if (this.stopping.signal.aborted) return;
    for (const threadId of this.runs.chatsInLine()) {
      if (this.active.has(threadId) || !this.hasRoom(threadId)) continue;
      this.lock.run(threadId, () => this.startNext(threadId)).catch((err: unknown) => console.error(`could not start the next message of chat ${threadId}`, err));
    }
  }

  /** The session is open elsewhere. Nobody tells when it is closed there, so look again and again. */
  private waitForSession(threadId: string): void {
    this.elsewhere.add(threadId);
    this.elsewhereTimer ??= setInterval(() => void this.lookElsewhere(), this.deps.elsewhereMs ?? ELSEWHERE_MS).unref();
  }
  private async lookElsewhere(): Promise<void> {
    for (const threadId of this.elsewhere) {
      const open = await this.deps.isOpenElsewhere?.(threadId).catch(() => true);
      if (!open) this.sessionIsFree(threadId);
    }
  }
  /** Its session is closed elsewhere, or the chat goes on in a copy. */
  sessionIsFree(threadId: string): void {
    if (!this.elsewhere.delete(threadId)) return;
    if (this.elsewhere.size === 0) {
      clearInterval(this.elsewhereTimer);
      this.elsewhereTimer = undefined;
    }
    this.startWaiting();
  }

  /** Something was said in the session that our process does not know: the next message starts a new one. */
  forget(threadId: string): Promise<void> {
    return this.lock.run(threadId, () => (this.active.has(threadId) ? undefined : this.sessions.close(threadId)));
  }
  isAnswering(threadId: string): boolean {
    return this.active.has(threadId);
  }

  private atWork(): number {
    return [...this.active.values()].filter((a) => !a.handle.waits).length;
  }
  /** The chat this one has to wait for, as it works in the same folder and the user did not let them work together. */
  private sharedWith(threadId: string): string | null {
    if (this.together.has(threadId)) return null;
    const folders = this.deps.store.foldersOf(threadId);
    return [...this.active.keys()].find((id) => id !== threadId && !this.together.has(id) && this.deps.store.foldersOf(id).some((f) => folders.includes(f))) ?? null;
  }

  /** Two chats change the same folder at the same time only when the user says so. `now` = more than usual may work, the user asked for this one. */
  private hasRoom(threadId: string, now = false): boolean {
    if (this.elsewhere.has(threadId) || this.deps.limits?.hold(threadId)) return false;
    const most = this.deps.atOnce?.() ?? Infinity;
    if (most === 0 || this.active.size >= most + MAX_WAITING || (!now && this.atWork() >= most)) return false;
    // Asked anew each time: a new chat only gets its folder while its first message is being answered.
    return this.sharedWith(threadId) === null && !this.deps.store.foldersOf(threadId).some((folder) => this.held.has(folder));
  }

  /** Another chat is working in this folder. */
  isTaken(folder: string, but: string | null = null): boolean {
    return [...this.active.keys()].some((id) => id !== but && this.deps.store.foldersOf(id).includes(folder));
  }

  /** What the chat's program says about how much it has in view. Null = none runs, or it doesn't say. */
  async contextOf(threadId: string): Promise<ContextSaid | null> {
    return (await this.sessions.peek(threadId)?.context?.()) ?? null;
  }

  /** End one background command of a chat by the call id of its item. False = the chat is not open, the program doesn't know it, or it is already over. */
  async stopBackground(threadId: string, itemId: string): Promise<boolean> {
    return stopCommand(this.deps.store, this.sessions.peek(threadId), threadId, itemId);
  }

  /** Background commands that are still running, across every chat. For the panel that shows them. */
  backgroundCommands(): { threadId: string; threadTitle: string; itemId: string; command: string; description: string; canStop: boolean; startedAt: string; runId: string | null }[] {
    const running = this.deps.store.runningBackgroundCommands();
    return running.map(({ item, threadId, threadTitle }) => {
      const input = ((item.payload as { input?: Record<string, unknown> } | null)?.input ?? {}) as Record<string, unknown>;
      const command = typeof input.command === "string" ? input.command : "";
      const description = typeof input.description === "string" ? input.description : "";
      return { threadId, threadTitle, itemId: item.id, command, description, canStop: this.sessions.peek(threadId)?.stopBackground !== undefined, startedAt: item.createdAt, runId: item.runId };
    });
  }

  private isBusy(threadId: string): boolean {
    return this.active.has(threadId) || this.runs.hasActiveRun(threadId);
  }

  /** Under the lock. The run is `starting` in the database. */
  private launch(run: Run): void {
    clearTimeout(this.idleTimers.get(run.threadId));
    this.idleTimers.delete(run.threadId);
    const { store, stream, retryMs, stopGraceMs, skillsFor, pageOf, skillsNamed, decided, remembered, rulesGiven, folderFor, filesFor, keepPicture, asks, snapshots, plans, checklist, autoNote, catchUp, flagged, tooLong } = this.deps;
    const handle = new RunHandle(run.id, () => this.startWaiting());
    handle.onStep = () => this.letIn(run.threadId);
    const ended = executeRun(run, handle, { store, stream, sessions: this.sessions, signal: this.stopping.signal, skillsFor, pageOf, skillsNamed, decided, remembered, rulesGiven, folderFor, filesFor, keepPicture, asks, snapshots, plans, checklist, autoNote, catchUp, flagged, tooLong, unreachable: (r) => this.unreachable(r), ...(retryMs === undefined ? {} : { retryMs }), ...(stopGraceMs === undefined ? {} : { stopGraceMs }), ...(this.deps.stepMs === undefined ? {} : { stepMs: this.deps.stepMs }) });
    const done = ended.then((over) => {
      if (!over && !this.stopping.signal.aborted) this.waitForSession(run.threadId);
    });
    this.active.set(run.threadId, { handle, done });
    void done.then(() => this.settled(run, handle)).catch((err: unknown) => console.error(`could not start the next message of chat ${run.threadId}`, err));
  }

  private async settled({ id, threadId }: Run, handle: RunHandle): Promise<void> {
    await this.lock.run(threadId, () => {
      this.active.delete(threadId);
      if (!this.stopping.signal.aborted) this.deps.limits?.look();
      if (!this.stopping.signal.aborted) this.closeWhenIdle(threadId);
      if (!this.stopping.signal.aborted && this.sessions.has(threadId)) this.deps.answered?.(threadId);
    });
    if (!this.stopping.signal.aborted && (await this.switchedAtLimit(threadId))) return this.startWaiting();
    if (handle.ended && !this.stopping.signal.aborted) {
      const hold = this.deps.limits?.hold(threadId);
      // Lifted, or for another time, while Claude was just stopping.
      if (hold) this.deps.store.setLimitReset(id, hold.until);
      else await this.goOnInOrder([threadId]);
    }
    this.startWaiting();
  }

  /** Claude's limit stopped it, and the user wants it to go on with another program at once. True = it does. */
  private async switchedAtLimit(threadId: string): Promise<boolean> {
    const last = this.runs.latest(threadId);
    const model = this.deps.store.getThread(threadId)?.model;
    if (!this.deps.atLimit || last?.errorClass !== "usage_limit" || last.stopped || model === undefined || providerOf(model) !== "claude") return false;
    const who = await this.deps.atLimit(threadId);
    if (who === null) return false;
    await this.goOn(this.deps.store.getRun(last.id)!, "limit_resume", switchedPrompt(who)).catch((err: unknown) => console.error(`chat ${threadId} could not go on with ${who}`, err));
    return true;
  }

  /** The user switched a chat that a limit stopped to another program: it goes on there now. */
  async goOnSwitched(threadId: string, who: string): Promise<void> {
    await this.putAway();
    const last = this.runs.latest(threadId);
    if (!last || last.errorClass !== "usage_limit" || last.stopped || this.active.has(threadId)) return;
    await this.goOn(this.deps.store.getRun(last.id)!, "limit_resume", switchedPrompt(who));
  }

  /** Under the lock. Start the oldest waiting message, if the chat is free. `asked` = the user wants it now, usage limit or not. */
  private startNext(threadId: string, asked = false, now = false): void {
    if (this.isBusy(threadId) || !this.hasRoom(threadId, now) || (!asked && this.isLimited(threadId))) return;
    const thread = this.deps.store.getThread(threadId);
    if (!thread || thread.archivedAt) return;
    const next = this.runs.nextQueued(threadId);
    if (next !== null) this.launch(this.deps.store.setRunStatus(next, "starting"));
  }

  private closeWhenIdle(threadId: string): void {
    if (!this.sessions.has(threadId)) return;
    const timer = setTimeout(() => {
      this.idleTimers.delete(threadId);
      // Under the lock: a message that arrives meanwhile waits for the old process to be gone.
      this.lock
        .run(threadId, () => (this.active.has(threadId) ? undefined : this.sessions.close(threadId)))
        .catch((err: unknown) => console.error(`could not close claude of chat ${threadId}`, err));
    }, this.deps.idleMs ?? IDLE_CLOSE_MS);
    timer.unref();
    this.idleTimers.set(threadId, timer);
  }
}

const limitEnd = ({ text, until }: { text: string; until: string | null }): RunEnd => ({ status: "failed", errorClass: "usage_limit", errorText: text, usageLimitResetAt: until });
