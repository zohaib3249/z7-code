import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { AGREED, type SwitchAsk } from "../../../shared/auto.ts";
import { isMode, MODE_NAMES } from "../../../shared/modes.ts";
import { providerOf } from "../../../shared/providers.ts";
import { WITHOUT_REPO } from "../../../shared/withoutRepo.ts";
import type { ChatMode } from "../../../shared/work.ts";
import type { ChatBus } from "../chats/bus.ts";
import type { ChatStore } from "../chats/store.ts";
import type { ChatEvent, Thread } from "../chats/types.ts";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import type { RunManager } from "../runs/RunManager.ts";
import { NO_SWITCH } from "../runs/noQuestions.ts";
import { APP_SAYS } from "../runs/userWrites.ts";
import type { Agents } from "../skills/agents.ts";
import { LEAD } from "../skills/builtin.ts";
import type { AgentSnapshot } from "../skills/types.ts";
import { OwnToolError, type OwnTool } from "../tools/ownServer.ts";
import type { Chats } from "../workspace/chats.ts";

/** How long the user has to say yes. After that it goes on as it is. */
export const ASK_MS = 10_000;
/** For one message of the user, so that two never hand it to and fro. */
export const MOST_SWITCHES = 4;

/** `agent` and `mode` = what the chat has from then on, `was` = what it had when the user agreed. */
interface Next {
  agent: string | null;
  mode: ChatMode;
  was: { agent: string | null; mode: ChatMode | null };
  next: string;
}
interface Kept {
  /** Switches since the last message of the user. */
  used: number;
  /** They did not want one: they are not asked again before their next message. */
  no: boolean;
  next: Next | null;
}
interface Open {
  ask: Omit<SwitchAsk, "leftMs" | "late">;
  until: number;
  settle: (yes: boolean | null | "late") => void;
}
/** Not answered in time. It stands there until the user's next message. */
interface Late {
  ask: Open["ask"];
  next: Next;
}

/**
 * The chat's own agent can suggest that another agent, or another way of working, fits better now. The user has a few
 * seconds to say yes; without one it goes on as it is, and a yes after that still counts. With a yes the chat really switches as soon as the answer ends, as
 * if the user had picked it, and goes on by itself in the same conversation.
 */
export class Switches {
  private readonly deps: { db: DatabaseSync; store: ChatStore; bus: ChatBus; changes: Changes; agents: Pick<Agents, "list">; chats: () => Pick<Chats, "set">; runs: () => Pick<RunManager, "dispatch">; askMs?: number; /** The user switched questions off. */ quiet?: () => boolean };
  private readonly open = new Map<string, Open>();
  private readonly late = new Map<string, Late>();

  constructor(deps: Switches["deps"]) {
    this.deps = deps;
  }

  start(): void {
    this.deps.bus.on("event", (e) => this.heard(e));
    // Closed between the end of an answer and the next one.
    for (const { id } of this.deps.db.prepare("SELECT thread_id AS id FROM agent_switches WHERE next_json IS NOT NULL").all() as { id: string }[]) {
      const last = this.deps.db.prepare("SELECT status FROM runs WHERE thread_id = ? AND status <> 'cancelled' ORDER BY ordinal DESC LIMIT 1").get(id) as { status: string } | undefined;
      if (last?.status === "completed") this.over(id);
    }
  }

  /** The chat switches in a moment, so nobody has to say how it goes on. */
  waits(threadId: string): boolean {
    return this.read(threadId).next !== null;
  }

  /** What the user is asked right now. */
  view(threadId: string): SwitchAsk | null {
    const open = this.open.get(threadId);
    if (open) return { ...open.ask, leftMs: Math.max(0, open.until - Date.now()), late: false };
    const late = this.late.get(threadId);
    return late && this.fits(threadId, late.next) ? { ...late.ask, leftMs: 0, late: true } : null;
  }
  answer(threadId: string, id: string, yes: boolean): void {
    const open = this.open.get(threadId);
    const late = this.late.get(threadId);
    if (late?.ask.id === id) return this.afterwards(threadId, late.next, yes);
    if (open?.ask.id !== id) {
      if (yes) throw new AppError("conflict", "The time to switch was over, so it went on as before. You can still pick another agent or mode under the message box.");
      return;
    }
    open.settle(yes);
  }

  private afterwards(threadId: string, next: Next, yes: boolean): void {
    this.drop(threadId);
    if (!yes) return;
    if (!this.fits(threadId, next)) throw new AppError("conflict", "This chat was changed in the meantime, so it did not switch. Pick the agent or mode under the message box.");
    this.write(threadId, { ...this.read(threadId), no: false, next });
    const last = this.deps.db.prepare("SELECT status FROM runs WHERE thread_id = ? AND status <> 'cancelled' ORDER BY ordinal DESC LIMIT 1").get(threadId) as { status: string } | undefined;
    // While it still answers, it switches when that ends.
    if (last === undefined || ["completed", "failed", "interrupted"].includes(last.status)) this.over(threadId);
  }
  private drop(threadId: string): void {
    if (this.late.delete(threadId)) this.deps.changes.tell("auto");
  }
  /** The user changed nothing about the chat since it was suggested. */
  private fits(threadId: string, { was }: Next): boolean {
    const thread = this.deps.store.getThread(threadId);
    return thread !== null && thread !== undefined && thread.mode === was.mode && thread.agentType === was.agent && thread.archivedAt === null;
  }

  tool(threadId: string): OwnTool {
    const thread = this.deps.store.getThread(threadId);
    const all = thread ? this.others(thread) : [];
    const modes = Object.entries(MODE_NAMES).filter(([m]) => m !== thread?.mode);
    return {
      name: "suggest_switch",
      about: `Suggest to the user that another agent takes over this chat, or that it goes on in another mode, or both. They have ${Math.round(this.askMs / 1000)} seconds to say yes; without a yes you go on as you are. With one the chat switches when your answer ends and goes on by itself. Use it when what comes next is that agent's or mode's whole job. For a part whose result you need yourself, start a helper instead; small things just do. Agents: ${all.map((a) => `${a.name} (${a.description})`).join("; ")}. Modes: ${modes.map(([m, name]) => `${m} (${name})`).join(", ")}`,
      always: true,
      takes: {},
      shape: {
        type: "object",
        required: ["why", "next"],
        properties: {
          agent: { type: "string", enum: all.map((a) => a.name), description: "Who takes over. Leave it out when the agent stays" },
          mode: { type: "string", enum: modes.map(([m]) => m), description: "The mode it goes on in. Leave it out when the mode stays" },
          why: { type: "string", description: "One short sentence for the user, in plain words: what is better then" },
          next: { type: "string", description: "What is done after the switch: the goal, what is done, what is known and where, what is open" },
        },
      },
      run: async ({ agent, mode, why = "", next = "" }, _callId, signal) => this.suggest(threadId, { agent, mode, why, next }, signal),
    };
  }

  private get askMs(): number {
    return this.deps.askMs ?? ASK_MS;
  }
  private others(thread: Thread) {
    const now = thread.agentType ?? LEAD;
    return this.deps.agents.list(placeOf(thread)).agents.filter((a) => a.used && a.pick && a.name !== now && (a.model === null || providerOf(a.model) === "claude"));
  }

  private async suggest(threadId: string, given: { agent: string | undefined; mode: string | undefined; why: string; next: string }, signal?: AbortSignal): Promise<string> {
    const thread = this.deps.store.getThread(threadId);
    if (!thread) throw new OwnToolError("This chat is not there any more.");
    const all = this.others(thread);
    const agent = all.find((a) => a.name === given.agent);
    if (given.agent !== undefined && given.agent !== (thread.agentType ?? LEAD) && !agent) throw new OwnToolError(`Pick an agent from: ${all.map((a) => a.name).join(", ")}.`);
    if (given.mode !== undefined && !isMode(given.mode)) throw new OwnToolError(`Pick a mode from: ${Object.keys(MODE_NAMES).join(", ")}.`);
    const mode = given.mode === undefined || given.mode === thread.mode ? null : given.mode;
    if (!agent && mode === null) throw new OwnToolError("That is how it is already. Name another agent or another mode, or go on.");
    if (given.next.trim() === "") throw new OwnToolError("Say in `next` what is done after the switch.");
    const kept = this.read(threadId);
    if (kept.no) throw new OwnToolError("The user was asked and it stays as it is. Go on with the work, and don't suggest it again before their next message.");
    if (kept.used >= MOST_SWITCHES) throw new OwnToolError("This chat switched often enough for one message. Finish it yourself, or say what is open and end your answer.");
    if (kept.next !== null || this.open.has(threadId)) throw new OwnToolError("One switch at a time. End your answer now if the user agreed to one.");

    if (this.deps.quiet?.() === true) return NO_SWITCH;

    const now = titleOf(thread);
    const ask = { id: randomUUID(), agent: agent?.title ?? null, mode, now, why: given.why.trim().slice(0, 300) };
    const after: Next = { agent: agent?.name ?? thread.agentType, mode: mode ?? thread.mode ?? "auto", was: { agent: thread.agentType, mode: thread.mode }, next: given.next.trim() };
    const yes = await this.asks(threadId, ask, signal);
    if (yes === true) {
      this.write(threadId, { ...kept, next: after });
      return `${AGREED}. It switches as soon as your answer ends. End it now: no more steps, and at most one sentence to the user.`;
    }
    this.write(threadId, { ...kept, no: true });
    if (yes === "late") {
      this.late.set(threadId, { ask, next: after });
      this.deps.changes.tell("auto");
      return `The user didn't say yes in time, so it stays as it is. The card stays in the chat, and when they press Switch it goes on by itself with what you wrote. Go on with the work now as ${now}, as far as you may here, and don't suggest it again. If nothing is left to do here, end your answer and point to the card in one sentence; don't ask them to switch by hand.`;
    }
    return `${yes === null ? "The user didn't say yes in time" : "The user said no"}, so it stays as it is. Go on with the work now as ${now}, as far as you may here, and don't suggest it again.`;
  }

  /** Null = it was stopped, "late" = no answer in time. */
  private asks(threadId: string, ask: Open["ask"], signal?: AbortSignal): Promise<boolean | null | "late"> {
    return new Promise((resolve) => {
      const settle = (yes: boolean | null | "late") => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", gone);
        this.open.delete(threadId);
        this.deps.changes.tell("auto");
        resolve(yes);
      };
      const gone = () => settle(null);
      const timer = setTimeout(() => settle("late"), this.askMs);
      this.open.set(threadId, { ask, until: Date.now() + this.askMs, settle });
      signal?.addEventListener("abort", gone, { once: true });
      this.deps.changes.tell("auto");
    });
  }

  private heard(e: ChatEvent): void {
    if (e.type !== "run.upserted") return;
    const { status, source, errorClass } = e.payload;
    const ended = status === "completed" || status === "failed" || status === "interrupted" || status === "cancelled";
    if (ended && status !== "cancelled") this.open.get(e.threadId)?.settle(null);
    // Their next message says how it goes on.
    if (status === "starting" && source === "user") this.drop(e.threadId);
    const kept = this.read(e.threadId);
    if (status === "completed") return void (kept.next && this.over(e.threadId));
    // Stopped or broken off: then nothing switches. What was cut off by a restart or a limit goes on, and so does this.
    if (kept.next && ended && status !== "cancelled" && errorClass !== "usage_limit") return this.write(e.threadId, { ...kept, next: null });
    if (status === "starting" && source === "user" && (kept.used > 0 || kept.no)) this.write(e.threadId, { ...kept, used: 0, no: false });
  }

  private over(threadId: string): void {
    const thread = this.deps.store.getThread(threadId);
    const kept = this.read(threadId);
    if (!thread || !kept.next) return;
    const { agent, mode, was, next } = kept.next;
    // The user changed something in the meantime: theirs counts.
    if (!this.fits(threadId, kept.next)) return this.write(threadId, { ...kept, next: null });
    try {
      this.deps.chats().set(threadId, mode, agent);
      // In the same mode the user is asked for the same things as before.
      const now = this.deps.store.getThread(threadId)!;
      if (mode === was.mode && now.runtimeMode !== thread.runtimeMode) this.deps.store.setWay(threadId, { ...now, runtimeMode: thread.runtimeMode });
    } catch (err) {
      this.write(threadId, { ...kept, next: null });
      return console.error(`chat ${threadId} could not switch to ${agent}, ${mode}`, err);
    }
    this.write(threadId, { ...kept, used: kept.used + 1 });
    const who = titleOf(this.deps.store.getThread(threadId)!);
    const text = `${APP_SAYS} the user agreed that this chat goes on with ${who}${mode === was.mode ? "" : ` in the mode ${MODE_NAMES[mode]}`}. Go on with this:\n\n${next}`;
    this.deps
      .runs()
      .dispatch({ commandId: `switch:${randomUUID()}`, threadId, text, source: "auto", first: true })
      .catch((err: unknown) => (err instanceof AppError ? null : console.error(`chat ${threadId} did not go on after it switched`, err)))
      .finally(() => this.write(threadId, { ...this.read(threadId), next: null }));
  }

  private read(threadId: string): Kept {
    const row = this.deps.db.prepare("SELECT used, no, next_json AS next FROM agent_switches WHERE thread_id = ?").get(threadId) as { used: number; no: number; next: string | null } | undefined;
    return { used: row?.used ?? 0, no: row?.no === 1, next: row?.next ? (JSON.parse(row.next) as Next) : null };
  }
  private write(threadId: string, k: Kept): void {
    if (!this.deps.store.getThread(threadId)) return;
    this.deps.db
      .prepare("INSERT INTO agent_switches (thread_id, used, no, next_json) VALUES (?, ?, ?, ?) ON CONFLICT (thread_id) DO UPDATE SET used = excluded.used, no = excluded.no, next_json = excluded.next_json")
      .run(threadId, k.used, k.no ? 1 : 0, k.next === null ? null : JSON.stringify(k.next));
  }
}

const placeOf = (thread: Thread) => (thread.projectId === WITHOUT_REPO && thread.partOf === null ? null : thread.projectId);
const titleOf = (thread: Thread) => (thread.agentSnapshot as AgentSnapshot | null)?.title ?? "Team";
