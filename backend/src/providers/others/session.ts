import { EventEmitter } from "node:events";
import { fenceReads, fenceWrites, type Fence } from "../../lib/lock.ts";
import { pathsOf } from "../../guardrails/rules.ts";
import { readCommandLine } from "../../guardrails/shell.ts";
import { type ContextSaid, isShorten, windowIn } from "../../../../shared/context.ts";
import { partsOf } from "../../chats/instructionParts.ts";
import { shortenedText } from "../shortened.ts";
import { readOnly } from "../../runs/readOnly.ts";
import type { AgentProcess } from "../claude/spawn.ts";
import type { ProviderEvent, ProviderSession, SessionOptions, ToolCheck, TurnFailure, TurnInput } from "../types.ts";
import { type Step, Unclear } from "./steps.ts";

/** How often it is told why something was refused and goes on, in one answer. */
const MOST_AGAIN = 5;
/** Between saying that it begins and asking for it. */
const ASKS_WITHIN_MS = 1_500;
const KILL_AFTER_MS = 3_000;
const NO = "The user said no to this. Don't try the same in another way: go on without it, or say what you need it for.";

export interface GateDeps {
  /** What the user calls it. */
  name: string;
  check: ToolCheck;
  /** Where the chat may read and write. Without the program's own folders: those are for itself, not for its tools. */
  reach: Fence;
  /** It waits for an answer before each tool. Of others nobody knows, so "ask me first" is a no there. */
  asks: boolean;
  /** Told with the first message to this process. */
  instructions: string;
  notices?: string[];
  asksWithinMs?: number;
}

interface Turn {
  id: string;
  /** Why something was refused, not told yet. */
  reasons: string[];
  again: number;
  stopping: boolean;
  /** Something it did without asking: how the answer ends. */
  failure: TurnFailure | null;
  /** Calls the user or the checks said yes to. */
  allowed: Set<string>;
  refused: Set<string>;
  /** Being asked for now. */
  asking: Set<string>;
  shown: Map<string, number>;
  over: Set<string>;
  timers: Set<NodeJS.Timeout>;
  /** What it did is still being looked at. The answer doesn't end before that. */
  looking: Set<Promise<void>>;
  /** What it writes just now. */
  writing: { kind: "text" | "thinking"; id: string; text: string } | null;
  parts: number;
}

/**
 * One process of another agent program, in one chat. Here is what all of them have in common: each tool call goes through
 * the same checks and the same cards as Claude's, and one that was not asked for ends the answer.
 */
export abstract class OtherSession extends EventEmitter<{ event: [ProviderEvent]; exit: [] }> implements ProviderSession {
  readonly threadId: string;
  readonly key: string;
  protected readonly opts: SessionOptions;
  protected readonly deps: GateDeps;
  protected readonly proc: AgentProcess;
  protected turn: Turn | null = null;
  private told = false;
  private closing: Promise<void> | undefined;
  private ended = false;
  private readonly cards = new Map<string, (yes: boolean, text?: string) => void>();
  /** What it said about how much it has in view. */
  protected seen: { used: number | null; size: number | null } = { used: null, size: null };
  /** It makes the talk shorter: what it writes then is not for the user. */
  private quiet = false;
  /** What a refused answer left to say, for the next message. */
  private left: string[] = [];

  constructor(opts: SessionOptions, key: string, proc: AgentProcess, deps: GateDeps) {
    super();
    this.opts = opts;
    this.threadId = opts.threadId;
    this.key = key;
    this.deps = deps;
    this.proc = proc;
    void proc.exited.then(() => this.gone());
  }

  /** Hands the text over. Resolves when the program is done with it: "cancelled" = it stopped before that. */
  protected abstract prompt(text: string, images: NonNullable<TurnInput["images"]>): Promise<"done" | "cancelled">;
  protected abstract cancel(): void;
  /** What went wrong, for the user. */
  protected abstract failureOf(err: unknown): TurnFailure;
  /** The program's own name for this conversation, once there is something in it. */
  protected abstract get nativeId(): string;

  /** Makes the talk shorter in its own way. */
  protected abstract shorten(): Promise<unknown>;
  abstract canShorten(): boolean;

  async context(): Promise<ContextSaid | null> {
    return { used: this.seen.used, size: this.seen.size ?? windowIn(this.opts.model.model), shortensAt: null, parts: partsOf(this.deps.instructions), whole: false };
  }

  // ---------- the answer ----------

  send({ turnId, text, images = [], shortenFirst }: TurnInput): void {
    if (this.ended || this.closing) throw new Error(`${this.deps.name} has ended`);
    if (this.turn !== null) throw new Error(`${this.deps.name} is answering already`);
    const turn: Turn = { id: turnId, reasons: [], again: 0, stopping: false, failure: null, allowed: new Set(), refused: new Set(), asking: new Set(), shown: new Map(), over: new Set(), timers: new Set(), looking: new Set(), writing: null, parts: 0 };
    this.turn = turn;
    const only = isShorten(text);
    // What it was told goes with the rest, so it is told again.
    if (only || shortenFirst) this.told = false;
    const before = [this.told || this.deps.instructions === "" ? "" : `<instructions>\n${this.deps.instructions}\n</instructions>`, noteOf(this.left)].filter(Boolean);
    const notices = this.told ? [] : (this.deps.notices ?? []);
    if (!only) {
      this.left = [];
      this.told = true;
    }
    // After the caller has everything in place.
    queueMicrotask(() => {
      notices.forEach((n, i) => this.tell({ type: "notice", id: `program-${i}`, text: n }));
      this.tell({ type: "session.ready", nativeSessionId: this.nativeId, model: this.opts.model.model, permissionMode: this.opts.mode });
      void this.run(turn, only ? null : [...before, text].join("\n\n"), images, only || shortenFirst === true);
    });
  }

  /** `text` null = it only makes the talk shorter. */
  private async run(turn: Turn, text: string | null, images: NonNullable<TurnInput["images"]>, shortens: boolean): Promise<void> {
    try {
      if (shortens) await this.makeShorter(text === null);
      if (text === null || turn.stopping) return this.finish(turn, { status: turn.stopping ? "interrupted" : "completed" });
      let how = await this.prompt(text, images);
      // Some end their answer at the first no. They get the reason, and go on.
      while (how === "cancelled" && !turn.stopping && turn.reasons.length > 0 && turn.again < MOST_AGAIN && this.turn === turn) {
        turn.again += 1;
        how = await this.prompt(`${noteOf(turn.reasons.splice(0))}\n\nGo on with what the user asked for.`, []);
      }
      await Promise.allSettled(turn.looking);
      this.finish(turn, turn.failure ? { status: "failed", failure: turn.failure } : how === "done" ? { status: "completed" } : { status: "interrupted" });
    } catch (err) {
      if (this.turn !== turn || this.ended) return; // its end says it
      if (turn.stopping) return this.finish(turn, { status: "interrupted" });
      console.error(`${this.deps.name} failed in chat ${this.threadId}`, err, this.proc.stderrTail());
      this.finish(turn, { status: "failed", failure: turn.failure ?? this.failureOf(err) });
    }
  }

  private async makeShorter(asked: boolean): Promise<void> {
    const before = this.seen.used;
    this.quiet = true;
    try {
      await this.shorten();
      const after = this.seen.used !== null && this.seen.used !== before ? this.seen.used : null;
      this.seen.used = after;
      this.tell({ type: "notice", id: "shortened", text: shortenedText(this.deps.name, asked, before, after) });
    } finally {
      this.quiet = false;
    }
  }

  private finish(turn: Turn, how: { status: "completed" | "interrupted" | "failed"; failure?: TurnFailure }): void {
    if (this.turn !== turn) return;
    this.noCards();
    this.endText();
    for (const t of turn.timers) clearTimeout(t);
    this.left.push(...turn.reasons);
    this.turn = null;
    this.tell({ type: "turn.done", turnId: turn.id, ...how });
  }

  /** Messages wait in line: none of these programs takes one while it answers. */
  add(): boolean {
    return false;
  }

  protected write(kind: "text" | "thinking", text: string): void {
    const { turn } = this;
    if (!turn || text === "" || this.quiet) return;
    if (turn.writing?.kind !== kind) {
      this.endText();
      turn.writing = { kind, id: `p${++turn.parts}`, text: "" };
    }
    turn.writing.text += text;
    this.tell({ type: kind === "text" ? "text.delta" : "thinking.delta", itemId: turn.writing.id, text });
  }
  protected endText(): void {
    const writing = this.turn?.writing;
    if (!writing) return;
    this.turn!.writing = null;
    this.tell({ type: writing.kind === "text" ? "message.done" : "thinking.done", itemId: writing.id, text: writing.text });
  }

  protected steps(plan: readonly { text: string; status: "pending" | "in_progress" | "completed" }[]): void {
    if (!this.turn || plan.length === 0) return;
    this.tell({ type: "tool.started", toolUseId: "plan", name: "TodoWrite", input: { todos: plan.map((p) => ({ content: p.text, activeForm: p.text, status: p.status })) } });
    // The checklist takes what is done, not what was begun.
    this.tell({ type: "tool.done", toolUseId: "plan", output: "", isError: false });
  }

  // ---------- what it wants to do ----------

  /** The program asks. True only when every part of it may be done; whatever goes wrong here is a no. */
  protected async mayDo(callId: string, read: () => Step[]): Promise<boolean> {
    const { turn } = this;
    if (!turn || turn.stopping || turn.failure || this.closing) return false;
    turn.asking.add(callId);
    let steps: Step[] = [];
    try {
      steps = read();
      if (steps.length === 0) throw new Unclear("It didn't say what it wants to do.");
      this.show(callId, steps);
      const asked: { step: Step; reason?: string }[] = [];
      for (const step of steps) {
        const { decision, reason } = await this.verdict(callId, step);
        if (decision === "block") return this.refuse(turn, callId, reason ?? "Blocked.");
        if (decision === "ask" || !this.isFree) asked.push({ step, ...(reason === undefined ? {} : { reason }) });
      }
      for (const { step } of asked) {
        if (this.turn !== turn || turn.stopping) return false;
        const { yes, text } = await this.card(callId, step);
        if (!yes) return this.refuse(turn, callId, text ? `${NO} They said: ${text}` : NO);
      }
      if (this.turn !== turn || turn.stopping) return false;
      turn.allowed.add(callId);
      return true;
    } catch (err) {
      if (!(err instanceof Unclear)) console.error(`the check of a tool call of ${this.deps.name} failed`, err);
      return this.refuse(turn, callId, err instanceof Unclear ? `Blocked: ${err.message} Say exactly what you want to do, or do it in another way.` : "Blocked: it could not be checked, so it was not done.");
    } finally {
      turn.asking.delete(callId);
    }
  }

  /** Nobody is asked about what the checks let through. */
  private get isFree(): boolean {
    return this.opts.mode === "full-access" || this.opts.skills?.free === "all";
  }

  private async verdict(callId: string, step: Step, unasked = false): Promise<{ decision: "allow" | "ask" | "block"; reason?: string }> {
    // The guardrails first: what they stop is written down.
    const checked = await this.deps.check(this.opts, { ...step, helper: null, callId });
    if (checked.decision === "block") return checked;
    const looks = this.opts.interactionMode === "plan" ? readOnly(step.tool, step.input) : null;
    if (looks !== null) return { decision: "block", reason: looks.reason };
    const outside = this.outside(step);
    if (outside !== null) return { decision: "block", reason: outside };
    if (checked.decision === "ask" && !checked.limit && !this.deps.asks && !unasked) return { decision: "block", reason: `Blocked: the user wants to be asked before this, and that is not certain with ${this.deps.name}. ${checked.reason ?? ""} Say what the user should do by hand.` };
    return checked;
  }

  /** macOS would refuse it too. Here it gets to know why. */
  private outside({ tool, input, cwd }: Step): string | null {
    if (this.opts.skills?.free === "all" && this.opts.interactionMode !== "plan") return null;
    const { reach } = this.deps;
    const where = "In this chat you only work in the chat's own folder and in $TMPDIR.";
    if (!fenceReads(reach, cwd)) return `Blocked: ${cwd} is outside of this chat's folder. ${where}`;
    if (tool === "Bash" ? typeof input.command !== "string" : false) return "Blocked: there is no command in it.";
    const line = typeof input.command === "string" ? readCommandLine(input.command) : null;
    for (const { path, changes } of pathsOf({ tool, input, cwd, line })) {
      if (/^\/dev\/(null|stdout|stderr|tty)$/.test(path)) continue;
      if (changes && !fenceWrites(reach, path)) return `Blocked: ${path} can't be changed from this chat. ${where}`;
      if (!fenceReads(reach, path)) return `Blocked: ${path} is private or outside of this chat's folder. ${where}`;
    }
    return null;
  }

  private show(callId: string, steps: readonly Step[]): void {
    const { turn } = this;
    if (!turn || turn.shown.has(callId)) return;
    this.endText();
    turn.shown.set(callId, steps.length);
    steps.forEach(({ tool, input }, i) => this.tell({ type: "tool.started", toolUseId: idOf(callId, i), name: tool, input }));
  }

  private refuse(turn: Turn, callId: string, reason: string): false {
    if (this.turn !== turn) return false;
    turn.reasons.push(reason);
    turn.allowed.delete(callId);
    turn.refused.add(callId);
    this.done(callId, reason, true);
    return false;
  }

  /** The call is over. */
  protected done(callId: string, output: string, isError: boolean): void {
    const { turn } = this;
    if (!turn || turn.over.has(callId) || !turn.shown.has(callId)) return;
    turn.over.add(callId);
    for (let i = 0; i < turn.shown.get(callId)!; i++) this.tell({ type: "tool.done", toolUseId: idOf(callId, i), output: i === 0 ? output : "", isError });
  }

  /** It began something. When it doesn't ask for it soon, it is looked at like something that was done without asking. */
  protected began(callId: string, read: () => Step[]): void {
    const { turn } = this;
    if (!turn || turn.allowed.has(callId) || turn.over.has(callId)) return;
    const timer = setTimeout(() => {
      turn.timers.delete(timer);
      if (this.turn === turn && !turn.asking.has(callId) && !turn.over.has(callId)) void this.unasked(turn, callId, read);
    }, this.deps.asksWithinMs ?? ASKS_WITHIN_MS);
    turn.timers.add(timer);
  }

  /** It did something. When it was never asked for, or refused, that ends the answer. */
  protected did(callId: string, read: () => Step[], output: string): void {
    const { turn } = this;
    if (!turn || (turn.over.has(callId) && !turn.refused.has(callId))) return;
    const look = async () => {
      if (turn.allowed.has(callId) || (await this.unasked(turn, callId, read))) this.done(callId, output, false);
    };
    const looked = look().finally(() => turn.looking.delete(looked));
    turn.looking.add(looked);
  }

  /** Fine without a question is only what would have been allowed without one. */
  private async unasked(turn: Turn, callId: string, read: () => Step[]): Promise<boolean> {
    if (turn.allowed.has(callId)) return true;
    let what = "something it didn't name";
    try {
      const steps = read();
      const [first] = steps;
      if (first) what = first.tool === "Bash" ? `run \`${String(first.input.command).slice(0, 200)}\`` : typeof first.input.file_path === "string" ? `${first.tool === "Read" ? "read" : "change"} ${first.input.file_path}` : `use ${first.tool}`;
      this.show(callId, steps);
      let fine = steps.length > 0 && !turn.refused.has(callId);
      for (const step of steps) {
        const { decision } = await this.verdict(callId, step, true);
        const mayChange = this.isFree || (this.opts.mode === "auto-accept-edits" && ["Edit", "Write"].includes(step.tool));
        fine &&= decision === "allow" && (readOnly(step.tool, step.input) === null || mayChange);
      }
      if (this.turn !== turn) return false;
      if (fine) {
        turn.allowed.add(callId);
        return true;
      }
    } catch (err) {
      if (!(err instanceof Unclear)) console.error(`the check of a tool call of ${this.deps.name} failed`, err);
    }
    if (this.turn !== turn || turn.failure || turn.stopping) return false;
    turn.failure = { kind: "provider_error", message: `${this.deps.name} did something without asking for it (${what}), so it was stopped. Look at Changes, then send a message to go on.` };
    this.done(callId, "It didn't ask for this, so it was stopped.", true);
    this.finish(turn, { status: "failed", failure: turn.failure });
    void this.close();
    return false;
  }

  // ---------- the user ----------

  private card(callId: string, { tool, input, cwd }: Step): Promise<{ yes: boolean; text?: string }> {
    let requestId = callId;
    for (let n = 2; this.cards.has(requestId) || this.used.has(requestId); n++) requestId = `${callId}:${n}`;
    this.used.add(requestId);
    return new Promise((resolve) => {
      this.cards.set(requestId, (yes, text) => resolve({ yes, ...(text === undefined || text.trim() === "" ? {} : { text }) }));
      this.tell({ type: "approval.requested", requestId, tool, input, blockedPath: null, cwd, helper: null });
    });
  }
  private readonly used = new Set<string>();

  answer(requestId: string, allow: boolean, text?: string): boolean {
    const settle = this.cards.get(requestId);
    if (!settle) return false;
    this.cards.delete(requestId);
    settle(allow, text);
    return true;
  }

  private noCards(): void {
    for (const [id, settle] of [...this.cards]) {
      this.cards.delete(id);
      this.tell({ type: "approval.closed", requestId: id });
      settle(false);
    }
  }

  async interrupt(): Promise<void> {
    if (!this.turn || this.ended || this.closing) return;
    this.turn.stopping = true;
    this.noCards();
    this.cancel();
  }

  close(): Promise<void> {
    this.closing ??= (async () => {
      this.noCards();
      this.proc.rememberChildren();
      this.proc.child.stdin?.end();
      const kill = setTimeout(() => this.proc.kill(), KILL_AFTER_MS);
      await this.proc.exited;
      clearTimeout(kill);
      // What it left behind, too.
      this.proc.kill();
    })();
    return this.closing;
  }

  private gone(): void {
    this.ended = true;
    const { turn } = this;
    if (turn && !this.closing) {
      console.error(`${this.deps.name} ended in the middle of an answer in chat ${this.threadId}: ${this.proc.stderrTail()}`);
      this.finish(turn, turn.stopping ? { status: "interrupted" } : { status: "failed", failure: turn.failure ?? { kind: "provider_error", message: `${this.deps.name} stopped before it was done. Send a message to go on.` } });
    }
    this.noCards();
    for (const t of turn?.timers ?? []) clearTimeout(t);
    this.turn = null;
    this.emit("exit");
  }

  /** A listener's bug must not look like the program failing. */
  private tell(event: ProviderEvent): void {
    for (const listener of this.rawListeners("event") as ((e: ProviderEvent) => void)[]) {
      try {
        listener(event);
      } catch (err) {
        console.error("a listener of an agent program failed", err);
      }
    }
  }
}

const idOf = (callId: string, i: number) => (i === 0 ? callId : `${callId}/${i + 1}`);
const noteOf = (reasons: readonly string[]) => (reasons.length === 0 ? "" : `<note>\nFrom the app, not from the user. This was not done:\n${[...new Set(reasons)].map((r) => `- ${r}`).join("\n")}\n</note>`);

/** What a program said when it failed, in words for the user. `signIn` = the command for it. */
export function plainFailure(name: string, signIn: string, said: string, code = 0): TurnFailure {
  const words = (message: string): TurnFailure => ({ kind: "provider_error", message });
  if (code === -32000 || /\b(401|unauthori[sz]ed|unauthenticated|not (logged|signed) in|no browser is available|authentication|invalid api key)\b/i.test(said)) return words(`${name} is not signed in. Run ${signIn} in a terminal, then send your message again.`);
  if (/\b(429|rate.?limit|usage.?limit|quota|too many requests|insufficient (credits|balance)|resource.?exhausted)/i.test(said)) return words(`${name} says that its limit is used up. Wait until it is free again, or pick another model for this chat.`);
  if (/\b(ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|fetch failed|network|offline)\b/i.test(said)) return words(`${name} could not reach its service. Look at your internet connection, then send your message again.`);
  return words(`${name} could not answer. Send your message again; if it keeps happening, pick another model for this chat.`);
}
