import { DECIDE, DECIDED_TEXT, NO_QUESTIONS, NOT_ASKED } from "./noQuestions.ts";
import { DIRECT } from "../tools/direct.ts";
import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { cardId, ProviderItems, runEnd, type ItemOp, type RunEnd } from "../chats/itemsFromProvider.ts";
import { historySummary, missedSummary, withHistory, withMissed } from "../chats/historySummary.ts";
import { POSITION_STRIDE, type ChatStore } from "../chats/store.ts";
import type { StreamBuffer } from "../chats/streamBuffer.ts";
import { commentsForClaude } from "../chats/comments.ts";
import type { HelperPayload, ApprovalChoice, ApprovalPayload, Item, QuestionPayload, Run, Thread, TodoListPayload } from "../chats/types.ts";
import type { Attachment, LineComment, Question } from "../../../shared/work.ts";
import { jobText } from "../../../shared/commands.ts";
import { isShorten, SHORTEN } from "../../../shared/context.ts";
import { WITHOUT_REPO } from "../../../shared/withoutRepo.ts";
import type { Snapshots } from "../git/snapshots.ts";
import { AppError } from "../lib/errors.ts";
import { isPlainFolder } from "../lib/folders.ts";
import { dropItems, droppedIn, dropTurn } from "../chats/flagged.ts";
import { ProviderStartError } from "../providers/errors.ts";
import type { Addition, ProviderEvent, ProviderSession, SessionOptions, SessionSkills, ToolPicture, TurnFailure, TurnInput } from "../providers/types.ts";
import { answeredInput, questionsOf } from "../tools/questions.ts";
import { mayUseRepoSettings } from "../tools/repoSettings.ts";
import type { RulesGiven } from "../rules/notes.ts";
import { titleOf, type AskAbout, type AskAnswer, type AskEvent, type Asks } from "./asks.ts";
import { providerOf, whoAnswers } from "../../../shared/providers.ts";
import { MODE_NAMES } from "../../../shared/modes.ts";
import { pickedText } from "../skills/picked.ts";
import { modeStart, WAY } from "../tools/chatTools.ts";
import { PLAN } from "../tools/planTool.ts";
import type { PlanBook } from "../workspace/plans.ts";
import type { Checklist } from "../checklist/checklist.ts";
import type { SessionPool } from "./sessionPool.ts";
import { StepLines } from "./stepLines.ts";
import type { DispatchInput } from "./types.ts";
import { APP_SAYS } from "./userWrites.ts";

const NO_FOLDER_MESSAGE = "This chat has no folder to work in. Start a new chat and pick a folder for it.";
const folderGoneMessage = (path: string) => `The folder of this chat is missing: ${path}. Put it back and send your message again, or start a new chat.`;
const unexpected = (name: string) => `Something went wrong while ${name} was answering. Send your message again; if it keeps happening, restart Z7 Code.`;

const historyGone = (name: string) => `${name} no longer remembers the messages above. It gets a short summary of them with your next message.`;
const goesOnHere = (name: string) => `${name} goes on from here. It was not there before, so it got a short summary of the messages above.`;
const comesBack = (name: string) => `${name} goes on in its own earlier conversation, with a short summary of what was said and done here since.`;
/** What the program of a model is called. */

const PART_FLAGGED = "Claude’s safety check stopped a part of this answer. Claude went on without it.";
const PART_NOT_KEPT = "Claude’s safety check stopped a part of this answer. That part is not kept in this chat.";
const otherModel = (model: string) => ` From there on ${model} answered.`;

const RETRY_MAX_MS = 10_000;
/** After Stop, Claude gets this long to end its answer by itself; then its process is ended. */
const STOP_GRACE_MS = 5_000;
/** A limit was reached: what Claude does right now gets this long to end by itself. */
const STEP_MS = 2 * 60_000;
/** It works as long as its helper does, or waits for the main agent, so nobody waits for that one. */
const HELPER = /^(Agent|Task|mcp__user__ask_main)$/;
/** In front of what the user writes while helpers work. */
const MEANWHILE = `<note>The user wrote this while agents work for you. Answer it now. What it changes for one of them, write to that one. Then go on, or end your turn: you are told when they are done.</note>\n\n`;

/** The user's hand on a run while it is being answered. */
export class RunHandle {
  readonly runId: string;
  private readonly stopper = new AbortController();
  /** Set while Claude is answering. False = the request is no longer open. */
  answer: ((card: Item, answer: AskAnswer) => boolean) | null = null;
  /** Hands something to the main agent while its helpers work. False = it can't have it now. Set while Claude is answering. */
  add: ((what: Addition) => boolean) | null = null;
  /** The same for a message of the user. */
  join: ((message: Pick<DispatchInput, "text" | "attachments" | "comments">, id: string) => boolean) | null = null;
  /** Something was done, so its helpers may work by now and it may be free for what waits. */
  onStep: (() => void) | null = null;
  /** The one it answers with; the model stands with the run. */
  effort: string | null = null;
  agent: string | null = null;
  /** Claude does nothing until the user answers. */
  waits = false;
  /** Set when a limit stops everything: how it ends, as soon as nothing is left half done. */
  paused: RunEnd | null = null;
  /** It did end because of that. */
  ended = false;
  /** Looks whether it can end now. Set while Claude is answering. */
  onPause: (() => void) | null = null;
  /** Calls that wait for that, so nothing new begins. True = it goes on after all. */
  private readonly calls = new Map<string, (goesOn: boolean) => void>();
  private readonly onWaits: () => void;

  constructor(runId: string, onWaits: () => void = () => {}) {
    this.runId = runId;
    this.onWaits = onWaits;
  }

  waitsNow(waits: boolean): void {
    this.waits = waits;
    if (waits) this.onWaits();
    this.onPause?.();
  }

  /** Null = the limit was lifted before it came to an end. */
  pause(end: RunEnd | null): void {
    this.paused = end;
    if (end === null) this.letCallsGo(true);
    else this.onPause?.();
  }
  /** Before a call, while it is paused. */
  hold(callId: string): Promise<boolean> {
    return new Promise((resolve) => {
      this.calls.set(callId, resolve);
      this.onPause?.();
    });
  }
  holds(callId: string): boolean {
    return this.calls.has(callId);
  }
  letCallsGo(goesOn: boolean): void {
    for (const go of this.calls.values()) go(goesOn);
    this.calls.clear();
  }

  /** Aborts when the user presses Stop. */
  get stopped(): AbortSignal {
    return this.stopper.signal;
  }

  stop(): void {
    this.stopper.abort();
  }
}

const STOPPED: RunEnd = { status: "interrupted", errorClass: null, errorText: null, usageLimitResetAt: null };

export interface ExecutorDeps {
  store: ChatStore;
  stream: StreamBuffer;
  sessions: SessionPool;
  /** Aborts when the server shuts down. Runs are then left as they are, for start-up recovery. */
  signal: AbortSignal;
  /** First wait before a failed final save is tried again; doubles up to 10 s. */
  retryMs?: number;
  stopGraceMs?: number;
  stepMs?: number;
  /** What the agent, the rules and the settings add. Asked before every message. */
  skillsFor?: ((thread: Thread) => SessionSkills) | undefined;
  /** What a rule or page of the team is called, when Claude opens it. */
  pageOf?: ((thread: Thread, path: string) => string | null) | undefined;
  /** What the chat decided about the same thing. */
  decided?: ((threadId: string, text: string) => string) | undefined;
  /** What is remembered about the same thing, for every program. "" = nothing. */
  remembered?: ((threadId: string, text: string) => string) | undefined;
  /** The skills a message seems to be about, for Claude. Empty = none. */
  skillsNamed?: ((threadId: string, text: string, open: SessionSkills["openSkill"]) => string) | undefined;
  /** What the app put in front of an agent with a call. */
  rulesGiven?: ((callId: string) => RulesGiven | null) | undefined;
  /** Makes sure the chat's folder is there. `notes` = for the user. An AppError says why it can't be. */
  folderFor?: ((thread: Thread, text: string, signal: AbortSignal) => Promise<{ path: string; notes: string[] }>) | undefined;
  /** Keeps how the files were before and after. */
  snapshots?: Snapshots | undefined;
  /** The versions of the plan, and what Claude has to know about them. */
  plans?: Pick<PlanBook, "began" | "note" | "proposed"> | undefined;
  /** The list of the chat: what the user changed there goes along, and what Claude does with it is kept. */
  checklist?: Pick<Checklist, "note" | "heard" | "lines"> | undefined;
  /** What Claude has to know about work that goes on by itself. `plan` = the message starts one. */
  autoNote?: ((run: Run, plan: boolean) => string | null) | undefined;
  /** Decides what the user is asked. Left out = everything Claude asks. */
  asks?: Asks | undefined;
  /** What was said to Claude outside of the app, before it gets the message. False = its session is open elsewhere, so the message waits. */
  catchUp?: ((threadId: string) => Promise<{ free: boolean; news: boolean }>) | undefined;
  /** Claude could not be reached: how the answer ends when it goes on by itself later. Null = it failed. */
  unreachable?: ((run: Run) => Promise<RunEnd | null>) | undefined;
  /** The chat has so much in view that it is made shorter before the next message. Claude does that by itself. */
  tooLong?: ((threadId: string) => boolean) | undefined;
  /** What Claude's safety check flagged. Left out = it stays in the chat. */
  flagged?: FlaggedDeps | undefined;
  /** What Claude gets of the files added to a message. */
  /** A picture a tool gave the agent, for the page. */
  keepPicture?: ((threadId: string, name: string, bytes: Buffer) => Attachment | null) | undefined;
  filesFor?: ((files: Attachment[]) => { text: string; images: NonNullable<TurnInput["images"]> }) | undefined;
}

export interface FlaggedDeps {
  /** The user wants none of it kept. */
  drops: () => boolean;
  /** Where Claude's own history has to go on so that these messages are not in it any more (`providers/claude/resume.ts`). */
  cut: (sessionId: string, turnIds: readonly string[]) => Promise<{ at: string } | "start" | null>;
  dropFiles: (ids: readonly string[], threadId: string) => void;
}

/** Take one `starting` run to its end, or back in line (false) when Claude can't have it yet. Never rejects. */
export async function executeRun(run: Run, handle: RunHandle, deps: ExecutorDeps): Promise<boolean> {
  const { store, sessions, signal } = deps;
  const timeline = new Timeline(run, deps);
  let end: RunEnd | null;
  try {
    const may = deps.catchUp === undefined || (await mayStart(run, deps.catchUp, sessions));
    if (signal.aborted) return true;
    if (!may && !handle.stopped.aborted) {
      await untilSaved(deps, `that run ${run.id} waits`, () => void store.setRunStatus(run.id, "queued"));
      return false;
    }
    const over = may ? await answer(run, handle, timeline, deps) : STOPPED;
    if (over === "again") {
      // Claude never got it. The same message goes when the limit is over.
      await untilSaved(deps, `that run ${run.id} waits`, () => void store.setRunStatus(run.id, "queued"));
      return true;
    }
    end = over;
  } catch (err) {
    if (signal.aborted) return true;
    if (handle.stopped.aborted) end = STOPPED;
    else {
      if (!(err instanceof ProviderStartError)) console.error(`run ${run.id} failed`, err);
      end = failed(err instanceof ProviderStartError ? err.failure : { kind: "startup", message: unexpected(whoAnswers(store.getThread(run.threadId)?.model ?? "")) });
    }
  } finally {
    handle.answer = null;
    handle.add = null;
    handle.join = null;
    handle.waits = false;
    handle.onPause = null;
    handle.letCallsGo(false);
  }
  if (end === null) return true;
  if (end.errorClass === "unreachable") {
    const waits = await deps.unreachable?.(run).catch((err: unknown) => void console.error(`run ${run.id} can't wait for the connection`, err));
    if (signal.aborted) return true;
    if (handle.stopped.aborted) end = STOPPED;
    else if (waits) {
      const { totalCostUsd, totalUsage } = end;
      end = { ...waits, ...(totalCostUsd === undefined ? {} : { totalCostUsd }), ...(totalUsage === undefined ? {} : { totalUsage }) };
      handle.ended = true;
    }
  }
  await timeline.filesDone();

  const { status, ...error } = end;
  await untilSaved(deps, `the end of run ${run.id}`, () => {
    // Not a failure: what was said until then stays.
    timeline.close(handle.ended ? "interrupted" : status);
    if (error.errorClass !== "flagged") timeline.tellFlagged();
    if (error.errorClass === "conversation_not_found") forgetConversation(run, store);
    store.setRunStatus(run.id, status, error);
    if (error.errorClass === "flagged" && deps.flagged?.drops()) forgetFlagged(run, deps, deps.flagged);
  });
  // A fresh process next time: a failed one may hold a stale login or a broken conversation.
  if (status === "failed") await sessions.close(run.threadId).catch((err: unknown) => console.error(`could not close claude of chat ${run.threadId}`, err));
  return true;
}

/** The message is taken out of the chat. Claude's own history follows when the next one goes, see `openSession`. */
function forgetFlagged(run: Run, { store, asks }: ExecutorDeps, { dropFiles }: FlaggedDeps): void {
  const { itemIds, files } = dropTurn(store, run.id);
  for (const id of itemIds) asks?.closed(id, "");
  dropFiles(files, run.threadId);
}

/** Claude's session can be used in the terminal too: what was said there comes first, and two never write at once. */
async function mayStart({ threadId }: Run, catchUp: NonNullable<ExecutorDeps["catchUp"]>, sessions: SessionPool): Promise<boolean> {
  const { free, news } = await catchUp(threadId);
  // Our process does not know what was said elsewhere; a new one reads it.
  if (news) await sessions.close(threadId);
  return free;
}

/** Claude's history is gone from this computer. The next message starts a new conversation, with a summary of this chat. */
function forgetConversation(run: Run, store: ChatStore): void {
  if (!store.getThread(run.threadId)) return;
  store.setClaudeSession(run.threadId, null, false);
  store.setCopyOf(run.threadId, null);
  store.upsertItem({ id: `${run.id}:history-gone`, threadId: run.threadId, runId: run.id, type: "notice", status: "completed", text: historyGone(whoAnswers(store.getRun(run.id)?.model ?? "")), payload: {} });
}

/** Null = the server is shutting down, "again" = a limit came before Claude got it. */
async function answer(begun: Run, handle: RunHandle, timeline: Timeline, { store, sessions, signal, skillsFor, pageOf, skillsNamed, decided, remembered, rulesGiven, folderFor, filesFor, asks, snapshots, plans, checklist, autoNote, flagged, tooLong, stopGraceMs = STOP_GRACE_MS, stepMs = STEP_MS }: ExecutorDeps): Promise<RunEnd | "again" | null> {
  const thread = store.getThread(begun.threadId);
  const message = store.getItem(begun.userItemId);
  if (!thread || !message || message.text === null) throw new Error("the chat or its message is gone");
  const { text } = message;
  // The user may have switched since it began; what holds is what Claude is started with.
  const run = { ...begun, mode: thread.mode, model: thread.model };
  handle.effort = thread.effort;
  handle.agent = thread.agentType;
  const ended = AbortSignal.any([signal, handle.stopped]);
  let folder = thread.worktreePath;
  if (folderFor) {
    try {
      const made = await folderFor(thread, text, ended);
      folder = made.path;
      made.notes.forEach((note, i) => store.upsertItem({ id: `${run.id}:folder-${i}`, threadId: run.threadId, runId: run.id, type: "notice", status: "completed", text: note, payload: {} }));
    } catch (err) {
      if (err instanceof AppError && !ended.aborted) return failed({ kind: "startup", message: err.message });
      throw err;
    }
    if (signal.aborted) return null;
    if (handle.stopped.aborted) return STOPPED;
  }
  if (folder === null) return failed({ kind: "startup", message: NO_FOLDER_MESSAGE });
  if (!isFolder(folder)) return failed({ kind: "startup", message: folderGoneMessage(folder) });
  const { attachments = [], comments = [], plan: started } = (message.payload ?? {}) as { attachments?: Attachment[]; comments?: LineComment[]; plan?: { itemId: string } };
  const files = filesFor?.(attachments) ?? { text: "", images: [] };

  const alone = (store.startedBy(thread.id) ?? "user") !== "user";
  const skills = inMode(skillsFor?.(thread), thread, alone);
  timeline.names(skills, thread.model, (path) => pageOf?.(thread, path) ?? null, rulesGiven);
  // Before Claude can change anything, and while its process starts.
  const kept = thread.projectId === WITHOUT_REPO ? null : timeline.filesFrom(folder);
  let opened = await openSession(run, thread, folder, sessions, store, ended, skills, flagged);
  await kept;
  if (signal.aborted) return null;
  if (handle.stopped.aborted) return STOPPED;
  const name = whoAnswers(run.model);
  const shorten = isShorten(text);
  const byItself = !shorten && opened.resume && providerOf(run.model) !== "claude" && tooLong?.(run.threadId) === true;
  const own = providerOf(run.model) === "claude" || opened.session.canShorten?.() === true;
  const say = (id: string, said: string) => void store.upsertItem({ id: `${run.id}:${id}`, threadId: run.threadId, runId: run.id, type: "notice", status: "completed", text: said, payload: {} });
  if (shorten && !opened.resume) {
    say("nothing-to-shorten", `There is nothing to make shorter yet: ${name} has not answered in this conversation.`);
    return { status: "completed", errorClass: null, errorText: null, usageLimitResetAt: null };
  }
  if ((shorten || byItself) && !own) {
    // It has no way of its own: it starts anew, with a short summary from the app.
    await sessions.close(run.threadId);
    store.setClaudeSession(run.threadId, null, false);
    store.setCopyOf(run.threadId, null);
    say("shortened", `${shorten ? "This chat is shorter now" : `The chat got long, so it was made shorter`}. ${name} goes on with a short summary of the messages above; what it read in files, it reads again when it needs it.`);
    if (shorten) return { status: "completed", errorClass: null, errorText: null, usageLimitResetAt: null };
    opened = await openSession(run, store.getThread(run.threadId)!, folder, sessions, store, ended, skills, flagged);
    if (signal.aborted) return null;
    if (handle.stopped.aborted) return STOPPED;
  }
  const { session, sessionId, resume } = opened;
  store.setRunStatus(run.id, "running", { claudeSessionId: sessionId, mode: run.mode, model: run.model });
  store.db.prepare("UPDATE runs SET agent = ? WHERE id = ?").run(skills?.agent?.title ?? null, run.id);
  if (!started) plans?.began(run);
  const notes = [cutOffNote(run, store), snapshots?.undoneNote(run), await snapshots?.changedNote(run, folder), await plans?.note(run, started, folder), autoNote?.(run, started !== undefined), asks?.quiet() && !shorten ? NO_QUESTIONS : null, shorten ? null : skillsNamed?.(run.threadId, text, skills?.openSkill), shorten ? null : decided?.(run.threadId, text), shorten ? null : remembered?.(run.threadId, text)].flatMap((n) => (n ? [`${n}\n\n`] : [])).join("");
  if (signal.aborted) return null;
  if (handle.stopped.aborted) return STOPPED;
  if (handle.paused) return "again";
  // Last, because it is told only once: from here on nothing keeps the message from Claude.
  const listed = shorten ? null : checklist?.note(run, started !== undefined);
  const prompt = shorten ? SHORTEN : pickedNote(run, skills?.agent?.title ?? null, resume ? sessionId : null, store, skills) + files.text + notes + (listed ? `${listed}\n\n` : "") + commentsForClaude(comments) + jobText(text, skills?.openSkill) + pickedText(text, skills?.openSkill) + (resume ? withMissedTurns(text, run, sessionId, store) : withEarlierMessages(text, run, store));
  return new Promise((resolve, reject) => {
    /** Requests waiting for the user. */
    const asking = new Map<string, AskEvent>();
    const status = (now: "running" | "waiting") => {
      timeline.status(now);
      handle.waitsNow(now === "waiting");
    };
    const answered = (requestId: string) => {
      if (asking.delete(requestId) && asking.size === 0) status("running");
    };
    let grace: NodeJS.Timeout | undefined;
    /** Calls that have begun and not ended. */
    const open = new Map<string, string>();
    let step: NodeJS.Timeout | undefined;
    /** Kept, because the limit may be lifted while Claude is just stopping. */
    let pausing: RunEnd | null = null;
    /** A limit was reached: end between two steps, so no file is left half written. */
    const pauseNow = (late = false) => {
      if (handle.paused === null) {
        clearTimeout(step);
        step = undefined;
        return;
      }
      // Its question stays open. It ends after the answer.
      if (pausing || handle.waits || handle.stopped.aborted) return;
      if (!late && [...open].some(([id, name]) => !HELPER.test(name) && !handle.holds(id))) {
        step ??= setTimeout(() => {
          step = undefined;
          pauseNow(true);
        }, stepMs);
        return;
      }
      pausing = handle.paused;
      onStop();
    };
    const onStop = () => {
      clearTimeout(grace);
      // First the timer: the answer can end during `interrupt`, and a timer set after that would end the process under the next message.
      // The end of the process arrives as `exit`.
      grace = setTimeout(() => void sessions.close(run.threadId).catch((err: unknown) => console.error(`could not close claude of chat ${run.threadId}`, err)), stopGraceMs);
      session.interrupt().catch((err: unknown) => console.error(`claude did not take the stop of run ${run.id}`, err));
    };
    const ask = (e: AskEvent, again = 0) => {
      const questions = questionsOf(e.tool, e.input);
      if (questions !== null && asks) {
        if (questions.length === 0) return void session.answer(e.requestId, false, "There was no question in it.");
        // Their own wish is made sure of, so that one is shown.
        if (asks.quiet() && e.tool !== DIRECT) {
          timeline.notAsked(e, questions, e.helper === null ? null : (skills?.agent?.helpers.find((h) => h.name === e.helper)?.title ?? e.helper));
          return void session.answer(e.requestId, true, undefined, answeredInput(e.tool, e.input, questions, {}, DECIDE));
        }
        timeline.question(e, questions, e.helper === null ? null : (skills?.agent?.helpers.find((h) => h.name === e.helper)?.title ?? e.helper), asks);
        asking.set(e.requestId, e);
        return status("waiting");
      }
      const about = asks?.look(run.threadId, e, skills?.agent ?? null);
      if (about === null) return void session.answer(e.requestId, true);
      if (about && "refuse" in about) return void session.answer(e.requestId, false, about.refuse);
      // A limit is the user's own stop, so that is still asked.
      if (about && !about.limit && asks?.quiet()) return void session.answer(e.requestId, false, NOT_ASKED);
      timeline.asked(e, again, about, asks);
      asking.set(e.requestId, e);
      status("waiting");
    };
    handle.answer = (card, { choice, text, answers = {} }) => {
      const requestId = card.nativeId!;
      const e = asking.get(requestId);
      if (!e || timeline.card(requestId) !== card.id) return false;
      if (choice === "answer") {
        const { questions } = card.payload as unknown as QuestionPayload;
        if (!session.answer(requestId, true, undefined, answeredInput(e.tool, e.input, questions, answers, text))) return false;
        timeline.questionAnswered(requestId, answers, text ?? null);
        answered(requestId);
        return true;
      }
      asks?.remember(card as Item<ApprovalPayload>, { choice });
      if (choice === "more") {
        // The limit is out of the way; what is left to ask is asked now.
        timeline.approvalAnswered(requestId, true, choice);
        asking.delete(requestId);
        ask(e, (Number(/:(\d+)$/.exec(card.id)?.[1]) || 0) + 1);
        if (asking.size === 0) status("running");
        return true;
      }
      const allow = choice === "once" || choice === "chat";
      if (!session.answer(requestId, allow, choice === "stop" ? undefined : text)) return false;
      timeline.approvalAnswered(requestId, allow, choice);
      answered(requestId);
      if (choice === "stop") {
        store.setStopRequested(run.id);
        handle.stop();
      }
      return true;
    };
    handle.add = (what) => !handle.stopped.aborted && handle.paused === null && session.add(what);
    handle.join = ({ text, attachments = [], comments = [] }, id) => {
      const files = filesFor?.(attachments) ?? { text: "", images: [] };
      return handle.add!({ from: "user", id, text: MEANWHILE + files.text + commentsForClaude(comments) + jobText(text, skills?.openSkill) + pickedText(text, skills?.openSkill) + text, ...(files.images.length === 0 ? {} : { images: files.images }) });
    };
    const detach = () => {
      clearTimeout(grace);
      clearTimeout(step);
      handle.onPause = null;
      handle.stopped.removeEventListener("abort", onStop);
      session.off("event", onEvent);
      session.off("exit", onExit);
    };
    const stop = (end: RunEnd | null) => {
      detach();
      resolve(end);
    };
    /** The user's Stop counts more than a limit. */
    const cutOff = () => {
      if (handle.stopped.aborted || pausing === null) return STOPPED;
      handle.ended = true;
      return pausing;
    };
    /** Calls that show a plan, until Claude is told that it is shown. */
    const planning = new Map<string, Record<string, unknown>>();
    const onEvent = (e: ProviderEvent) => {
      if (e.type === "reply.flagged") for (const id of e.itemIds) open.delete(id);
      if (e.type === "tool.done") queueMicrotask(() => handle.onStep?.());
      if (e.type === "tool.started") open.set(e.toolUseId, e.name);
      else if (e.type === "tool.done" && open.delete(e.toolUseId) && handle.paused) queueMicrotask(() => pauseNow());
      if (e.type === "tool.started" && e.name === WAY && !e.parent && (e.input.way === "code" || e.input.way === "ui")) plans?.began(run, true);
      if (e.type === "tool.started" && e.name === PLAN && !e.parent) return void planning.set(e.toolUseId, e.input);
      if (e.type === "tool.done" && planning.has(e.toolUseId)) {
        const input = planning.get(e.toolUseId);
        planning.delete(e.toolUseId);
        if (e.isError) return;
        try {
          plans?.proposed(run, e.toolUseId, input, folder);
        } catch (err) {
          console.error(`could not keep the plan of run ${run.id}`, err);
        }
        return;
      }
      if (e.type === "session.ready") timeline.sessionReady(e.nativeSessionId);
      else if (e.type === "approval.requested") ask(e);
      else if (e.type === "approval.closed") {
        // We are closing Claude, so this says nothing about the card. The next start decides about it.
        if (signal.aborted) return;
        const card = timeline.card(e.requestId);
        timeline.apply(e);
        if (card !== null) asks?.closed(card, `${whoAnswers(run.model)} no longer needs this answer.`);
        answered(e.requestId);
      } else if (e.type !== "turn.done") timeline.apply(e);
      else if (e.turnId === run.id) stop((handle.stopped.aborted || pausing) && e.status !== "completed" ? { ...cutOff(), ...(e.totalCostUsd === undefined ? {} : { totalCostUsd: e.totalCostUsd }), ...(e.totalUsage === undefined ? {} : { totalUsage: e.totalUsage }) } : runEnd(e));
    };
    // The process went away without ending the turn; nothing more will come.
    const onExit = () => stop(signal.aborted ? null : handle.stopped.aborted || pausing ? cutOff() : failed({ kind: "provider_error", message: unexpected(whoAnswers(run.model)) }));
    session.on("event", onEvent);
    session.on("exit", onExit);
    handle.stopped.addEventListener("abort", onStop, { once: true });
    handle.onPause = pauseNow;
    try {
      session.send({ turnId: run.id, text: prompt, ...(byItself && own ? { shortenFirst: true } : {}), ...(files.images.length === 0 ? {} : { images: files.images }) });
    } catch (err) {
      detach();
      reject(err);
    }
  });
}

/** Told once: that another agent has the chat now, and how the mode goes unless this Claude was told with an earlier message. */
function pickedNote(run: Run, agent: string | null, sessionId: string | null, store: ChatStore, skills: SessionSkills | undefined): string {
  const last = sessionId === null ? null : store.lastAnswerIn(sessionId, run);
  const was = last && (store.db.prepare("SELECT agent FROM runs WHERE id = ?").get(last.id) as { agent: string | null }).agent;
  const other = !was || agent === null || was === agent ? "" : `${APP_SAYS} this chat went from the agent ${was} to ${agent}. You are ${agent} now, as your instructions say; what you were told about being ${was} is over. What was found out and decided stays.\n\n`;
  if (last && last.mode === run.mode) return other;
  if (providerOf(run.model) === "claude") return other + modeStart(run.mode, last?.mode ?? null, skills?.alone, skills?.noRepo === true && !skills.opens);
  return other + (last?.mode && run.mode ? `${APP_SAYS} the user switched this chat from the mode ${MODE_NAMES[last.mode]} to ${MODE_NAMES[run.mode]}. What you were told about ${MODE_NAMES[last.mode]} is over; your instructions say how ${MODE_NAMES[run.mode]} goes.\n\n` : "");
}

/**
 * The user's message ended the answer before this one ("Send now"). In Claude's view its last steps then look as if the
 * user had refused them.
 */
function cutOffNote(run: Run, store: ChatStore): string | null {
  if (run.source !== "user") return null;
  const last = store.db.prepare("SELECT status, stop_requested_at AS stopped, source FROM runs WHERE thread_id = ? AND ordinal < ? AND status NOT IN ('queued', 'cancelled') ORDER BY ordinal DESC LIMIT 1").get(run.threadId, run.ordinal) as { status: string; stopped: string | null } | undefined;
  return last?.status === "interrupted" && last.stopped === null ? `${APP_SAYS} your last answer was cut off because this message came. The user refused nothing: a step that says they didn't want it was only cut off. What came from GitHub by then is kept, so call the same tool again if you still need it. Go on with what was open, with what the user says now.` : null;
}

/** Which of our tools it gets hangs on the mode; what it is told of it stands in the instructions. */
function inMode(skills: SessionSkills | undefined, thread: Thread, alone: boolean): SessionSkills | undefined {
  return skills && { ...skills, mode: thread.mode, alone };
}

async function openSession(run: Run, at: Thread, cwd: string, sessions: SessionPool, store: ChatStore, signal: AbortSignal, skills: SessionSkills | undefined, flagged: FlaggedDeps | undefined): Promise<{ session: ProviderSession; sessionId: string; resume: boolean }> {
  let thread = at;
  const program = providerOf(run.model);
  // Another program does not have this conversation, and one that comes back has missed a part of it.
  let switched = program !== (thread.claudeSessionId === null ? "claude" : store.programOf(thread.claudeSessionId));
  // One that had a conversation of its own here goes back to it; what it missed comes in front of the message. Not when the
  // chat has none now: it was made shorter, or lost, and starts anew.
  const back = switched && thread.claudeSessionId !== null ? store.sessionOfProgram(thread.id, program, run.ordinal) : null;
  if (back !== null) {
    store.setCopyOf(thread.id, null);
    thread = store.setClaudeSession(thread.id, back, true);
    switched = false;
  }
  const ready = thread.claudeSessionReady && thread.claudeSessionId !== null && !switched;
  // What was flagged and taken out of the chat goes out of Claude's history too: it goes on from before that, or anew.
  const source = ready ? thread.claudeSessionId : switched ? null : store.copyOf(thread.id);
  const dropped = source === null ? [] : droppedIn(store, source);
  const cut = source === null || dropped.length === 0 ? null : flagged ? await flagged.cut(source, dropped) : null;
  if (cut !== null) await sessions.close(thread.id);
  if (cut === "start") store.setCopyOf(thread.id, null);
  const resume = ready && cut !== "start";
  // An id Claude never confirmed may be half used; a new one can't clash.
  const sessionId = resume ? thread.claudeSessionId! : randomUUID();
  if (!resume) store.setClaudeSession(thread.id, sessionId, false);
  if (switched) {
    store.setCopyOf(thread.id, null);
    if (earlier(run, store) !== null && !wasHere(run, store)) store.upsertItem({ id: `${run.id}:program`, threadId: thread.id, runId: run.id, type: "notice", status: "completed", text: goesOnHere(whoAnswers(run.model)), payload: {} });
  }
  const copyOf = resume ? null : store.copyOf(thread.id);
  const project = store.getProject(thread.projectId);
  const opts = {
    threadId: thread.id,
    nativeSessionId: sessionId,
    resume,
    ...(copyOf === null ? {} : { copyOf }),
    ...(cut === null || cut === "start" ? {} : { resumeAt: cut.at }),
    cwd,
    title: thread.title,
    model: { model: run.model, effort: thread.effort },
    mode: thread.runtimeMode,
    interactionMode: skills?.opens ? "default" : thread.interactionMode,
    repoSettings: project !== null && mayUseRepoSettings(project, cwd),
    ...(skills === undefined ? {} : { skills }),
  } satisfies SessionOptions;
  try {
    const session = await sessions.get(opts, signal);
    if (back !== null && resume && missedTurns(run, sessionId, store) !== null) store.upsertItem({ id: `${run.id}:program`, threadId: thread.id, runId: run.id, type: "notice", status: "completed", text: comesBack(whoAnswers(run.model)), payload: {} });
    return { session, sessionId, resume: resume || copyOf !== null };
  } catch (err) {
    // Its old conversation is gone: it starts anew, with the summary of the whole chat.
    if (back === null || !(err instanceof ProviderStartError) || err.failure.kind !== "conversation_not_found" || signal.aborted) throw err;
    const fresh = randomUUID();
    store.setClaudeSession(thread.id, fresh, false);
    if (earlier(run, store) !== null) store.upsertItem({ id: `${run.id}:program`, threadId: thread.id, runId: run.id, type: "notice", status: "completed", text: goesOnHere(whoAnswers(run.model)), payload: {} });
    return { session: await sessions.get({ ...opts, nativeSessionId: fresh, resume: false }, signal), sessionId: fresh, resume: false };
  }
}

/** The same program gave the last answer: it only lost its memory, and that was said. */
function wasHere(run: Run, store: ChatStore): boolean {
  const last = store.db.prepare("SELECT model FROM runs WHERE thread_id = ? AND ordinal < ? AND started_at IS NOT NULL ORDER BY ordinal DESC LIMIT 1").get(run.threadId, run.ordinal) as { model: string | null } | undefined;
  return last?.model != null && providerOf(last.model) === providerOf(run.model);
}

function earlier(run: Run, store: ChatStore): string | null {
  const items = store.getSnapshot(run.threadId, { window: false })?.items ?? [];
  return historySummary(items.filter((i) => i.position < run.ordinal * POSITION_STRIDE && i.parentItemId === null), { steps: true, who: whoOf(store, run) });
}

/** Claude starts from nothing here; if the chat doesn't, tell it what was said. */
function withEarlierMessages(text: string, run: Run, store: ChatStore): string {
  const summary = earlier(run, store);
  return summary === null ? text : withHistory(summary, text);
}

/**
 * What was said and done in this chat since the last answer in this conversation of its own, by another program: it went
 * back to its conversation and missed that part. Null = nothing.
 */
function missedTurns(run: Run, sessionId: string, store: ChatStore): string | null {
  const last = store.lastAnswerIn(sessionId, run);
  if (last === null) return null;
  const program = providerOf(run.model);
  const missed = new Set((store.db.prepare("SELECT id, model FROM runs WHERE thread_id = ? AND ordinal > ? AND ordinal < ? AND started_at IS NOT NULL").all(run.threadId, last.ordinal, run.ordinal) as { id: string; model: string | null }[]).filter((r) => providerOf(r.model ?? "") !== program).map((r) => r.id));
  if (missed.size === 0) return null;
  const items = (store.getSnapshot(run.threadId, { window: false })?.items ?? []).filter((i) => i.runId !== null && missed.has(i.runId) && i.parentItemId === null);
  return missedSummary(items, { who: whoOf(store, run) });
}
function withMissedTurns(text: string, run: Run, sessionId: string, store: ChatStore): string {
  const summary = missedTurns(run, sessionId, store);
  return summary === null ? text : withMissed(summary, text);
}

/** Answers are named by the program that gave them, when it was another one. */
const whoOf = (store: ChatStore, run: Run) => (item: Item): string => {
  const model = item.runId === null ? null : (store.getRun(item.runId)?.model ?? null);
  return model === null ? "Answer" : providerOf(model) === providerOf(run.model) ? "You" : whoAnswers(model);
};

/** One run's writes. A write that fails is kept and tried again at the end; later events still get through. */
class Timeline {
  private items: ProviderItems;
  private readonly snapshots: Snapshots | undefined;
  private readonly checklist: ExecutorDeps["checklist"];
  private folder: string | null = null;
  private lines: StepLines | null = null;
  private readonly unsaved = new Map<string, ItemOp>();
  private readonly drops: () => boolean;
  /** Claude went on after a part of its answer was flagged; told at the end. */
  private flagged: { drops: boolean; model: string | undefined } | null = null;
  private readonly run: Run;
  private readonly store: ChatStore;
  private readonly stream: StreamBuffer;

  private readonly keepPicture: ((picture: ToolPicture, name: string) => Attachment | null) | null;

  constructor(run: Run, { store, stream, snapshots, checklist, flagged, keepPicture }: ExecutorDeps) {
    this.keepPicture = keepPicture ? ({ data }, name) => keepPicture(run.threadId, name, Buffer.from(data, "base64")) : null;
    this.drops = flagged?.drops ?? (() => false);
    this.checklist = checklist;
    this.run = run;
    this.store = store;
    this.stream = stream;
    this.snapshots = snapshots;
    this.items = new ProviderItems(run);
  }

  /** Before the first event: what helpers and pages are called, and the steps the chat had. */
  names(skills: SessionSkills | undefined, model: string, pageOf: (path: string) => string | null, givenWith: (callId: string) => RulesGiven | null = () => null): void {
    const titles = new Map(skills?.agent?.helpers.map((h) => [h.name, h.title]) ?? []);
    const steps = (this.store.latestOfType(this.run.threadId, "todo_list")?.payload as TodoListPayload | undefined)?.todos ?? [];
    this.items = new ProviderItems(this.run, { ...(this.keepPicture ? { keepPicture: this.keepPicture } : {}), titleOf: (name) => titles.get(name) ?? name, pageOf, givenWith, modelOf: (name) => skills?.agent?.helpers.find((h) => h.name === name)?.model ?? model, steps, people: this.store.allOfType(this.run.threadId, "subagent").map((i) => i.payload as HelperPayload) });
  }

  apply(e: ProviderEvent): void {
    this.writeAll(this.items.apply(e));
    this.waits(this.items.waitsFor());
    if (e.type === "reply.flagged") this.partFlagged(e);
    try {
      this.checklist?.heard(this.run, e);
    } catch (err) {
      console.error(`could not keep the checklist of chat ${this.run.threadId}`, err);
    }
    if (e.type === "tool.started" || e.type === "tool.done") this.lines?.look(this.items.currentStep(), e.type === "tool.done");
  }

  private waited: string | null = null;
  private waits(names: readonly string[]): void {
    const now = names.join("\n");
    if (now === this.waited) return;
    this.waited = now;
    this.store.setWaits(this.run.threadId, names);
  }

  private partFlagged({ itemIds, model }: Extract<ProviderEvent, { type: "reply.flagged" }>): void {
    const drops = this.drops();
    // It can be told twice, and only one of them names the model.
    this.flagged = { drops, model: model ?? this.flagged?.model };
    if (!drops) return;
    const ids = itemIds.map((id) => `${this.run.id}:${id}`);
    for (const id of ids) this.unsaved.delete(id);
    dropItems(this.store, this.run.id, ids);
  }
  /** Not when all of it was flagged in the end: then that is said. */
  tellFlagged(): void {
    if (this.flagged === null) return;
    const { drops, model } = this.flagged;
    const text = (drops ? PART_NOT_KEPT : PART_FLAGGED) + (model === undefined ? "" : otherModel(model));
    this.store.upsertItem({ id: `${this.run.id}:part-flagged`, threadId: this.run.threadId, runId: this.run.id, type: "notice", status: "completed", text, payload: { progress: true } });
  }

  /** Keep how the folder is now, and count from here. */
  async filesFrom(folder: string): Promise<void> {
    if (!this.snapshots) return;
    this.folder = folder;
    if (isPlainFolder(folder)) return;
    await this.snapshots.capture(this.run, folder, "before");
    this.lines = new StepLines(this.snapshots, folder, (step, lines) => {
      this.writeAll(this.items.stepLines(step, lines));
      this.checklist?.lines(this.run, step, lines);
    });
  }

  /** The answer is over: keep how the folder is now. */
  async filesDone(): Promise<void> {
    await this.lines?.done();
    this.lines = null;
    if (this.folder !== null && this.store.getRun(this.run.id)?.checkpointBefore != null) await this.snapshots?.capture(this.run, this.folder, "after");
  }

  approvalAnswered(requestId: string, allow: boolean, choice: ApprovalChoice): void {
    this.writeAll(this.items.approvalAnswered(requestId, allow, choice));
  }

  question(e: AskEvent, questions: Question[], helper: string | null, asks: Asks): void {
    const decisionId = asks.asked({ id: cardId(this.run.id, e.requestId, 0), threadId: this.run.threadId }, questions, helper);
    this.writeAll(this.items.question(e.requestId, { questions, helper, decisionId, answers: null, text: null }));
    try {
      this.store.setBadge(this.run.threadId, "question");
    } catch (err) {
      console.error(`could not store that run ${this.run.id} asks something`, err);
    }
  }

  /** It only stands in the chat, and waits for nobody. */
  notAsked({ requestId }: AskEvent, questions: Question[], helper: string | null): void {
    this.writeAll([...this.items.question(requestId, { questions, helper, decisionId: "", answers: null, text: null, notAsked: true }), ...this.items.questionAnswered(requestId, {}, DECIDED_TEXT)]);
  }

  questionAnswered(requestId: string, answers: Record<string, string[]>, text: string | null): void {
    this.writeAll(this.items.questionAnswered(requestId, answers, text));
  }

  card(requestId: string): string | null {
    return this.items.card(requestId);
  }

  asked(e: AskEvent, again: number, about: Partial<ApprovalPayload> | undefined, asks: Asks | undefined): void {
    let decisionId: string | undefined;
    if (about && asks) {
      try {
        decisionId = asks.opened({ id: cardId(this.run.id, e.requestId, again), threadId: this.run.threadId }, e, about as AskAbout);
      } catch (err) {
        console.error(`could not put the question of run ${this.run.id} in the inbox`, err); // it is still in the chat
      }
    }
    this.writeAll(this.items.apply(e, { ...about, ...(about ? { title: titleOf(about as AskAbout) } : {}), ...(decisionId === undefined ? {} : { decisionId }) }, again));
  }

  /** Answering, or waiting for the user. */
  status(status: "running" | "waiting"): void {
    try {
      this.store.setRunStatus(this.run.id, status);
    } catch (err) {
      console.error(`could not store that run ${this.run.id} is ${status}`, err);
    }
  }

  private writeAll(ops: ItemOp[]): void {
    for (const op of ops) {
      const id = op.op === "save" ? op.item.id : op.target.id;
      try {
        this.write(op);
        this.unsaved.delete(id);
      } catch (err) {
        console.error(`could not save item ${id}; trying again when the answer ends`, err);
        // A lost chunk needs no retry: the item's end carries the full text.
        if (op.op !== "append") this.unsaved.set(id, op);
      }
    }
  }

  /** Claude started the conversation: from now on it has to be resumed. */
  sessionReady(sessionId: string): void {
    try {
      const thread = this.store.getThread(this.run.threadId);
      if (!thread || (thread.claudeSessionReady && thread.claudeSessionId === sessionId)) return;
      this.store.setClaudeSession(thread.id, sessionId, true);
      this.store.setRunStatus(this.run.id, "running", { claudeSessionId: sessionId });
    } catch (err) {
      console.error(`could not store claude's session of chat ${this.run.threadId}`, err);
    }
  }

  /** End what the turn left open. Throws when a save fails; call again. */
  close(status: RunEnd["status"]): void {
    for (const op of this.items.closeOpen(status === "interrupted" ? "cancelled" : status)) this.unsaved.set(op.op === "save" ? op.item.id : op.target.id, op);
    for (const [id, op] of this.unsaved) {
      try {
        this.write(op);
      } catch (err) {
        // The chat was deleted meanwhile: there is no timeline to finish.
        if (!(err instanceof AppError && err.code === "not_found")) throw err;
      }
      this.unsaved.delete(id);
    }
  }

  private write(op: ItemOp): void {
    if (op.op === "append") this.stream.append(op.target, op.text);
    else if (op.op === "finish") this.stream.finish(op.target, op.status, op.text);
    else this.store.upsertItem(op.item);
  }
}

/** A run that can't store its end would block the chat for good, so only shutdown ends the retries. */
async function untilSaved({ signal, retryMs = 100 }: ExecutorDeps, what: string, save: () => void): Promise<void> {
  for (let wait = retryMs; ; wait = Math.min(wait * 2, RETRY_MAX_MS)) {
    try {
      return save();
    } catch (err) {
      if (signal.aborted) return console.error(`could not save ${what} before closing`, err);
      console.error(`could not save ${what}; trying again in ${wait} ms`, err);
      await sleep(wait, undefined, { signal }).catch(() => {});
    }
  }
}

function failed(failure: TurnFailure): RunEnd {
  return { status: "failed", errorClass: failure.kind, errorText: failure.message, usageLimitResetAt: failure.resetAt ?? null };
}

function isFolder(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;
}
