import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { DoStep, DoView, FoundChat } from "../../../shared/doing.ts";
import type { MethodName, MethodParams, MethodResult } from "../../../shared/protocol.ts";
import { WITHOUT_REPO } from "../../../shared/withoutRepo.ts";
import type { ChatStore } from "../chats/store.ts";
import type { Run } from "../chats/types.ts";
import type { Decisions } from "../inbox/decisions.ts";
import type { Decision, DecisionKinds } from "../inbox/types.ts";
import { quoted } from "../jira/tools.ts";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import type { RunManager } from "../runs/RunManager.ts";
import { APP_SAYS } from "../runs/userWrites.ts";
import { fields, textOf } from "../skills/methods.ts";
import { OwnToolError } from "../tools/ownServer.ts";
import type { MethodRegistry } from "../ws/methods.ts";
import { type Before, CHANGED, type Ctx, type Do, type Done, type Given, many, type Ready, type RunCtx, sameAsShown, Stopped, wrong } from "./kinds.ts";
import { LIST, READS } from "./list.ts";

const MOST_STEPS = 10;
const WAITS_MS = 25_000;
const MOST_CHATS = 500;
const OTHER = "Claude asked for something else after this.";
const STOPPED = "You stopped it.";
const CUT = "The app was closed during this step. Look whether it was done before you ask for it again.";

export interface DoingDeps {
  db: DatabaseSync;
  store: ChatStore;
  decisions: Decisions;
  changes: Changes;
  runs: () => Pick<RunManager, "dispatch">;
  /** The user lets agents do everything, so nothing is asked. */
  free?: () => boolean;
  /** For tests. */
  list?: readonly (typeof LIST)[number][];
  waits?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/**
 * What Claude can look up in the app and ask the user to let happen. It never presses anything itself: a step that
 * counts becomes a card, made from what the app knows and not from what Claude says about it. The user's yes on the
 * page runs exactly that, through the methods of the page's own buttons. See "The lock" in docs/design.md.
 */
export class Doing {
  private readonly deps: DoingDeps;
  private readonly list: readonly (typeof LIST)[number][];
  private registry: MethodRegistry | null = null;
  private readonly running = new Map<string, AbortController>();
  private unlisten: (() => void) | null = null;

  constructor(deps: DoingDeps) {
    this.deps = deps;
    this.list = deps.list ?? LIST;
    deps.decisions.handle("do", (d, answer) => this.answered(d, answer));
  }

  register(registry: MethodRegistry): void {
    this.registry = registry;
    registry.register("chats.find", (p) => this.chats(textOf(fields(p).text, 500)));
    registry.register("doing.stop", (p) => {
      this.running.get(textOf(fields(p).id, 200))?.abort();
      return {};
    }, { pageOnly: true });
    // From a phone the same is refused as with the button itself. A "no" always goes through.
    registry.notFromDevice("decision.answer", (p) => {
      const { id, answer } = fields(p);
      const d = typeof id === "string" ? this.deps.decisions.get(id) : null;
      return d?.kind === "do" && fields(answer).choice === "yes" && d.details.runs.some((r) => this.list.some((e) => e.name === r.name && e.kind !== "look" && e.methods.some((m) => registry.isOnlyHere(m))));
    });
  }

  /** Call once at start-up, after the decisions. */
  start(): void {
    for (const view of this.views("'running'")) {
      // Closed between the yes and the first step: it must not be asked again.
      this.deps.decisions.close(view.id, CUT);
      this.put({ ...view, state: "failed", steps: view.steps.map((s) => (s.state === "now" ? { ...s, state: "failed" as const, said: CUT } : s.state === "next" ? { ...s, state: "skipped" as const } : s)), told: false });
    }
    this.unlisten = this.deps.changes.listen((what) => {
      if (what === "decisions") this.sweep();
    });
    this.sweep();
  }
  stop(): void {
    this.unlisten?.();
    for (const at of this.running.values()) at.abort();
  }

  // ---------- for Claude ----------

  async look(threadId: string, name: string, given: Given): Promise<string> {
    const entry = this.list.find((e) => e.name === name);
    if (!entry || entry.kind !== "look") throw wrong(`There is nothing to look at called "${name}". Call this without \`what\` for the list.`);
    const out = await this.told(() => entry.look(given, this.ctx(threadId)));
    return quoted(short(out));
  }

  /** The user is asked, or small things are done at once. What comes back is for Claude. */
  async ask(threadId: string, asked: readonly { do: string; with: Given }[], why: string, then: string | null): Promise<string> {
    if (asked.length === 0) throw wrong("Give at least one step.");
    if (asked.length > MOST_STEPS) throw wrong(`At most ${MOST_STEPS} steps on one card.`);
    // Such a chat doesn't have the tool; this holds whatever way it is called.
    const thread = this.deps.store.getThread(threadId);
    if (!thread || thread.partOf !== null || (this.deps.store.startedBy(threadId) ?? "user") !== "user") throw wrong("Only in a chat the user started. This one works alone: say in your answer what you would do.");
    this.notWhileRunning(threadId);
    const entries = asked.map((a) => this.step(a.do));
    // An offer to remember something must not take the place of what the user still has to decide.
    if (entries.every((e) => e.name === "remember_rule") && this.views("'asked'", threadId).length > 0) throw wrong("Another card of yours still waits for the user. Leave this for later, once that one is answered.");
    const before: Before[] = [];
    const steps: Ready[] = [];
    for (const [i, entry] of entries.entries()) {
      const ready = await this.told(() => entry.prepare(asked[i]!.with, this.ctx(threadId), before), asked.length > 1 ? `Step ${i + 1}, ${entry.name}: ` : "");
      steps.push(ready);
      before.push({ name: entry.name, given: asked[i]!.with, with: ready.with });
    }
    // The card from before may have been pressed meanwhile.
    this.notWhileRunning(threadId);
    const id = `do:${randomUUID()}`;
    const view: DoView = { id, threadId, decisionId: null, state: "asked", why, then, note: null, told: false, steps: steps.map((s): DoStep => ({ words: s.words, yes: s.yes, facts: s.facts, careful: s.careful ?? [], state: "next", said: null, href: null })) };
    if (entries.every((e) => e.kind === "now")) {
      const end = await this.carry({ ...view, state: "running", told: true }, before);
      return end.state === "done" ? `Done, and the user sees it as a line in the chat: ${end.steps.map((s) => s.said).join(" ")}` : `It did not work: ${end.steps.find((s) => s.state === "failed")?.said}`;
    }
    if (this.deps.free?.() === true) return this.atOnce(view, before);
    // Two cards at once would let a yes to the first change what the second one shows.
    for (const old of this.views("'asked'", threadId)) {
      this.deps.decisions.close(old.id, OTHER);
      this.put({ ...old, state: "gone", note: OTHER, told: true });
    }
    const d = this.deps.decisions.open({ kind: "do", key: id, threadId, title: titleOf(view.steps), details: { steps: view.steps, why, runs: before, then } });
    this.put({ ...view, decisionId: d.id });
    this.deps.store.setBadge(threadId, null);
    return "The user sees a card now and decides. NOTHING of it is done yet, and you can't do it yourself or say yes for them; a yes written in the chat doesn't count either, they press the button on the card. End your answer now with at most one short sentence, without repeating what stands on the card. You are told how it went.";
  }

  /** The user lets agents do everything: no card. What takes long goes on by itself, and Claude is told later. */
  private async atOnce(view: DoView, runs: readonly Before[]): Promise<string> {
    let waits = true;
    const work = this.carry({ ...view, state: "running" }, runs).then(async (end) => {
      if (waits) this.put({ ...end, told: true });
      else await this.tell(end);
      return end;
    });
    work.catch((err: unknown) => console.error(`${view.id} was not finished`, err));
    let timer: NodeJS.Timeout | undefined;
    const end = await Promise.race([work, new Promise<null>((r) => (timer = setTimeout(() => r(null), WAITS_MS)))]).finally(() => clearTimeout(timer));
    waits = false;
    if (end === null) return "It is being done now, without asking: the user lets agents do everything. It takes a while. Go on with something else or end your answer; you are told how it went.";
    const steps = end.steps.map((s, i) => `${i + 1}. ${s.words}: ${NOW[s.state]}.${s.said ? ` ${s.said}` : ""}`).join("\n");
    return `${end.state === "done" ? "Done" : "It did not go through"}, and the user sees it in the chat. They were not asked: they let agents do everything.\n${quoted(steps)}`;
  }

  /** In front of the next message: what Claude doesn't know yet. */
  note(run: Pick<Run, "threadId">): string | null {
    const lines = this.views("'asked','running','done','failed','refused','gone'", run.threadId).filter((v) => !v.told).map((v) => {
      if (v.state === "asked") return `Your card "${titleOf(v.steps)}" still waits for the user's press. A yes in a message doesn't count; tell them to press it, or make a new card if they want it differently.`;
      if (v.state === "running") return `The user said yes to your card "${titleOf(v.steps)}", and it is still being done.`;
      this.put({ ...v, told: true });
      return report(v);
    });
    return lines.length === 0 ? null : `${APP_SAYS} ${lines.join("\n\n")}`;
  }

  // ---------- the user's answer ----------

  private async answered(d: Decision<"do">, answer: DecisionKinds["do"]["answer"]): Promise<void> {
    const view = this.view(d.key);
    if (!view || view.state !== "asked") throw new AppError("conflict", "This was already answered, here or in another tab.");
    if (answer.choice === "no") {
      this.put({ ...view, state: "refused", note: null });
      try {
        // With words it is a message like any other; without, Claude hears of the no with the next one.
        if (answer.text) await this.deps.runs().dispatch({ commandId: `${d.key}:no`, threadId: view.threadId, text: answer.text, source: "user" });
      } catch (err) {
        this.put(view);
        throw err;
      }
      return;
    }
    // What runs is what was kept with the question, never something newer from Claude.
    const running: DoView = { ...view, state: "running", steps: d.details.steps };
    this.put(running);
    void this.carry(running, d.details.runs).then((end) => this.tell(end)).catch((err: unknown) => console.error(`the card ${d.key} was not finished`, err));
  }

  /** One step after the other, up to the first that fails. */
  private async carry(view: DoView, runs: readonly Before[]): Promise<DoView> {
    const pressed = view.decisionId !== null;
    const stop = new AbortController();
    this.running.set(view.id, stop);
    let now = view;
    const set = (at: number, patch: Partial<DoStep>) => {
      now = { ...now, steps: now.steps.map((s, i) => (i === at ? { ...s, ...patch } : s)) };
      this.put(now);
    };
    const done: Done[] = [];
    const readyOf = (i: number): Ready => ({ ...now.steps[i]!, with: runs[i]!.with });
    let at = 0;
    try {
      const ctx = this.ctx(view.threadId);
      // Before the first one, so a card that is out of date does nothing at all.
      const look = async (from: number) => {
        for (at = from; at < runs.length; at++) {
          await this.isSame(runs, at, readyOf(at), ctx);
          if (stop.signal.aborted) throw new Stopped(STOPPED);
        }
      };
      if (pressed) await look(0);
      for (at = 0; at < runs.length; at++) {
        if (stop.signal.aborted) throw new Stopped(STOPPED);
        set(at, { state: "now", said: null });
        const entry = this.step(runs[at]!.name);
        let waited = false;
        const came = await entry.run(readyOf(at), this.runCtx(view, entry, at, stop.signal, (said) => set(at, { said }), () => (waited = true)), done);
        done.push({ ...runs[at]!, out: came.out ?? {} });
        set(at, { state: "done", said: came.said, href: came.href ?? null });
        // It may have waited for hours: what comes after is looked at anew.
        if (waited) {
          const next = at;
          await look(at + 1);
          at = next;
        }
      }
      now = { ...now, state: "done" };
    } catch (err) {
      if (!(err instanceof Stopped) && !(err instanceof AppError)) console.error(`step ${runs[at]?.name} failed`, err);
      const said = err instanceof Stopped || err instanceof AppError ? err.message : "Something went wrong in the app. Try it with the button on the page.";
      now = { ...now, state: "failed", steps: now.steps.map((s, i) => (i === at ? { ...s, state: "failed" as const, said } : i > at || s.state === "next" ? { ...s, state: "skipped" as const } : s)) };
    } finally {
      this.running.delete(view.id);
    }
    this.put(now);
    return now;
  }

  /** Right away when something is left to do, else with the user's next message: an answer costs some of the limit. */
  private async tell(view: DoView): Promise<void> {
    if (view.told || (view.state === "done" && view.then === null)) return;
    // Pressed by the user themselves: they say how it goes on.
    if (view.steps.some((s) => s.said === STOPPED)) return;
    this.put({ ...view, told: true });
    try {
      await this.deps.runs().dispatch({ commandId: `${view.id}:told`, threadId: view.threadId, text: `${APP_SAYS} ${report(view)}`, source: "auto" });
    } catch (err) {
      this.put({ ...view, told: false });
      if (!(err instanceof AppError)) throw err;
    }
  }

  /** Cards whose question went away elsewhere, for example with the archive. */
  private sweep(): void {
    for (const view of this.views("'asked'")) {
      const d = this.deps.decisions.byKey(view.id);
      if (d?.status === "gone") this.put({ ...view, state: "gone", note: d.goneReason, told: true });
    }
  }

  // ---------- parts ----------

  private notWhileRunning(threadId: string): void {
    if (this.views("'running'", threadId).length > 0) throw wrong("What the user said yes to is still being done in this chat. End your answer; you are told how it went.");
  }

  private async isSame(runs: readonly Before[], at: number, shown: Ready, ctx: Ctx): Promise<void> {
    const { name, given } = runs[at]!;
    const entry = this.step(name);
    if (entry.check) return entry.check(shown, ctx, runs.slice(0, at));
    let now: Ready;
    try {
      now = await entry.prepare(given, ctx, runs.slice(0, at));
    } catch (err) {
      // Its words are for Claude, who gave a name that fits nothing or something else by now.
      if (err instanceof OwnToolError) throw new Stopped(CHANGED);
      throw err;
    }
    sameAsShown(shown, now);
  }

  private step(name: string): Do {
    const entry = this.list.find((e) => e.name === name);
    if (!entry || entry.kind === "look") throw wrong(`There is nothing to do called "${name}". The look tool without \`what\` gives the list.`);
    return entry;
  }

  /** What the app says no to is told to Claude as it is told to the user. */
  private async told<T>(work: () => Promise<T>, where = ""): Promise<T> {
    try {
      return await work();
    } catch (err) {
      if (err instanceof OwnToolError || err instanceof AppError) throw new OwnToolError(where + err.message);
      throw err;
    }
  }

  private async call<M extends MethodName>(method: M, params: MethodParams<M>): Promise<MethodResult<M>> {
    if (!this.registry) throw new Error("the methods are not there yet");
    // As from the page: only what the user pressed gets here, and what only looks.
    const reply = await this.registry.call(method, params, true, false);
    if (!reply.ok) throw new AppError(reply.error.code === "disconnected" ? "internal" : reply.error.code, reply.error.message);
    return reply.result as MethodResult<M>;
  }

  private ctx(threadId: string): Ctx {
    const { store } = this.deps;
    const projectId = store.getThread(threadId)?.projectId ?? null;
    return {
      threadId,
      projectId: projectId === WITHOUT_REPO ? null : projectId,
      repoName: (id) => store.getProject(id)?.title ?? id,
      read: (method, params) => {
        if (!READS.has(method)) throw new Error(`${method} is not only a look`);
        return this.call(method, params);
      },
    };
  }

  private runCtx(view: DoView, entry: Do, at: number, signal: AbortSignal, say: (words: string) => void, waits: () => void): RunCtx {
    return {
      ...this.ctx(view.threadId),
      commandId: `${view.id}:${at}`.replaceAll(":", "-"),
      say,
      call: (method, params) => {
        if (!entry.methods.includes(method)) throw new Error(`${entry.name} doesn't name ${method}`);
        if (signal.aborted) throw new Stopped(STOPPED);
        return this.call(method, params);
      },
      wait: async (ms) => {
        waits();
        await (this.deps.waits ?? pause)(ms, signal);
        if (signal.aborted) throw new Stopped(STOPPED);
      },
    };
  }

  private views(states: string, threadId?: string): DoView[] {
    const rows = this.deps.db
      .prepare(`SELECT payload_json AS p FROM items WHERE type = 'notice' AND json_extract(payload_json, '$.doing.state') IN (${states})${threadId === undefined ? "" : " AND thread_id = ?"} ORDER BY created_at, rowid`)
      .all(...(threadId === undefined ? [] : [threadId])) as { p: string }[];
    // The items of a chat that goes on from another one come along, and are only shown there.
    return rows.map((r) => (JSON.parse(r.p) as { doing: DoView }).doing).filter((v) => threadId === undefined || v.threadId === threadId);
  }
  private view(id: string): DoView | null {
    return (this.deps.store.getItem(id)?.payload as { doing?: DoView } | null)?.doing ?? null;
  }
  private put(view: DoView): void {
    const { db, store } = this.deps;
    if (!store.getThread(view.threadId)) return;
    const runId = store.getItem(view.id)?.runId ?? (db.prepare("SELECT id FROM runs WHERE thread_id = ? AND status NOT IN ('queued', 'cancelled') ORDER BY ordinal DESC LIMIT 1").get(view.threadId) as { id: string } | undefined)?.id;
    if (runId) store.upsertItem({ id: view.id, threadId: view.threadId, runId, type: "notice", status: "completed", text: titleOf(view.steps), payload: { doing: view, beside: true } });
    if (view.decisionId !== null && view.state !== "asked") store.setBadge(view.threadId, null);
  }

  private chats(text: string): { chats: FoundChat[]; more: number } {
    const { store } = this.deps;
    const names = new Map(store.listProjects().map((p) => [p.id, p.title]));
    const words = text.toLowerCase().split(/\s+/).filter(Boolean);
    const all = store
      .listThreads({ includeArchived: true })
      .filter((t) => t.partOf === null)
      .map((t): FoundChat => ({ id: t.id, title: t.title, repo: names.get(t.projectId) ?? null, branch: t.branch, state: t.runState, updatedAt: t.updatedAt, done: t.settledAt !== null, archived: t.archivedAt !== null }))
      .filter((c) => c.id === text || words.every((w) => `${c.title} ${c.repo ?? ""} ${c.branch ?? ""}`.toLowerCase().includes(w)))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return { chats: all.slice(0, MOST_CHATS), more: Math.max(0, all.length - MOST_CHATS) };
  }
}

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((done) => {
    const over = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", over);
      done();
    };
    const timer = setTimeout(over, ms);
    signal.addEventListener("abort", over);
  });

/** "Accept 3 changed files, then commit 3 files on main" */
export const titleOf = (steps: readonly Pick<DoStep, "words">[]) => steps.map((s, i) => (i === 0 ? s.words : s.words.charAt(0).toLowerCase() + s.words.slice(1))).join(", then ");

const NOW: Record<DoStep["state"], string> = { next: "not done", now: "not known", done: "done", failed: "FAILED", skipped: "not done" };
function report(v: DoView): string {
  if (v.state === "refused") return `The user said no to your card "${titleOf(v.steps)}". Nothing of it was done. Don't ask for the same again.`;
  if (v.state === "gone") return `Your card "${titleOf(v.steps)}" is gone and nothing of it was done. ${v.note ?? ""}`;
  const steps = v.steps.map((s, i) => `${i + 1}. ${s.words}: ${NOW[s.state]}.${s.said ? ` ${s.said}` : ""}`).join("\n");
  if (v.state === "failed") return `The user said yes to your card, but it did not go through. ${many(v.steps.filter((s) => s.state === "done").length, "step")} done, the rest not.\n${quoted(steps)}\nTell the user in one or two sentences where it stands and what would help. If you make a new card, look at how things are first.`;
  return `The user said yes to your card, and it is done.\n${quoted(steps)}${v.then === null ? "" : `\nYou wanted to go on with: ${v.then}`}`;
}

const LONGEST = 24_000;
const LONG_TEXT = 3_000;
/** Said when something was left out, so Claude doesn't take it for all. */
function short(value: unknown): string {
  const text = JSON.stringify(value, (_, v: unknown) => (typeof v === "string" && v.length > LONG_TEXT ? `${v.slice(0, LONG_TEXT)} [cut, ${v.length - LONG_TEXT} more letters]` : v), 1).replace(/\n\s*/g, "\n");
  return text.length <= LONGEST ? text : `${text.slice(0, LONGEST)}\n[cut: ${text.length - LONGEST} more letters. Look for something narrower]`;
}
