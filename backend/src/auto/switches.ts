import type { DatabaseSync } from "node:sqlite";
import { providerOf } from "../../../shared/providers.ts";
import { WITHOUT_REPO } from "../../../shared/withoutRepo.ts";
import type { ChatBus } from "../chats/bus.ts";
import type { ChatStore } from "../chats/store.ts";
import type { ChatEvent, Thread } from "../chats/types.ts";
import { AppError } from "../lib/errors.ts";
import type { RunManager } from "../runs/RunManager.ts";
import { APP_SAYS } from "../runs/userWrites.ts";
import type { Agents } from "../skills/agents.ts";
import { LEAD } from "../skills/builtin.ts";
import type { AgentSnapshot } from "../skills/types.ts";
import { OwnToolError, type OwnTool } from "../tools/ownServer.ts";
import type { Chats } from "../workspace/chats.ts";

/** For one message of the user, so that two never hand it to and fro. */
export const MOST_SWITCHES = 4;

interface Next {
  to: string;
  title: string;
  next: string;
}
/** `base` = the agent the user picked, whose limits hold; `agent` = who the chat was given last. */
interface Kept {
  base: AgentSnapshot;
  agent: string | null;
  used: number;
  next: Next | null;
}

/**
 * On Auto the chat's own agent can hand the chat to another one: that one really takes over, with its own words, tools
 * and limits, as soon as the answer ends, and goes on by itself in the same conversation.
 */
export class Switches {
  private readonly deps: { db: DatabaseSync; store: ChatStore; bus: ChatBus; agents: Pick<Agents, "list" | "snapshot">; chats: () => Pick<Chats, "set">; runs: () => Pick<RunManager, "dispatch"> };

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

  /** One takes over in a moment, so nobody else has to say how it goes on. */
  waits(threadId: string): boolean {
    return this.read(threadId)?.next != null;
  }

  tool(threadId: string): OwnTool {
    const thread = this.deps.store.getThread(threadId);
    const all = thread ? this.others(thread) : [];
    return {
      name: "switch_agent",
      about: `Hand this chat to another agent, which takes over from you in the same conversation, with its own way of working, tools and limits. Use it when what comes next is that agent's whole job and the user should go on with it: planning it out with them, building, reviewing, finding a cause. For a part whose result you need yourself, start a helper instead; for a small thing just do it. The agents: ${all.map((a) => `${a.name} (${a.description})`).join("; ")}`,
      always: true,
      takes: {},
      shape: {
        type: "object",
        required: ["agent", "why", "next"],
        properties: {
          agent: { type: "string", enum: all.map((a) => a.name) },
          why: { type: "string", description: "One short sentence for the user, in plain words: who takes over and why" },
          next: { type: "string", description: "What the next agent does now: the goal, what is done, what is known and where, what is open" },
        },
      },
      run: async ({ agent = "", next = "" }) => this.ask(threadId, agent, next),
    };
  }

  private others(thread: Thread) {
    const now = thread.agentType ?? LEAD;
    return this.deps.agents.list(placeOf(thread)).agents.filter((a) => a.used && a.pick && a.name !== now && (a.model === null || providerOf(a.model) === "claude"));
  }

  private ask(threadId: string, to: string, next: string): string {
    const thread = this.deps.store.getThread(threadId);
    if (!thread || thread.mode !== "auto") throw new OwnToolError("Only on Auto an agent hands the chat to another one. Say in your answer which agent the user could pick.");
    const there = this.others(thread).find((a) => a.name === to);
    if (!there) throw new OwnToolError(`Pick one of: ${this.others(thread).map((a) => a.name).join(", ")}.`);
    if (next.trim() === "") throw new OwnToolError("Say in `next` what that agent does now.");
    const kept = this.kept(thread);
    if (kept.used >= MOST_SWITCHES) throw new OwnToolError("The agent of this chat changed often enough for one message. Finish it yourself, or say what is open and end your answer.");
    const more = beyond(kept.base, this.deps.agents.snapshot(placeOf(thread), to));
    if (more !== null) throw new OwnToolError(`The user picked ${kept.base.title} for this chat, and ${there.title} ${more}. That is the user's to decide: say in one line that they can pick ${there.title} under the message box, and end your answer.`);
    this.write(threadId, { ...kept, next: { to, title: there.title, next: next.trim() } });
    return `${there.title} takes over as soon as your answer ends. End it now: no more steps, and at most one sentence to the user.`;
  }

  /** From the user's last pick on. When they picked another one since, that one counts. */
  private kept(thread: Thread): Kept {
    const kept = this.read(thread.id);
    if (kept && kept.agent === thread.agentType) return kept;
    return { base: (thread.agentSnapshot as AgentSnapshot | null) ?? this.deps.agents.snapshot(placeOf(thread), LEAD), agent: thread.agentType, used: kept?.used ?? 0, next: null };
  }

  private heard(e: ChatEvent): void {
    if (e.type !== "run.upserted") return;
    const { status, source, errorClass } = e.payload;
    const kept = this.read(e.threadId);
    if (!kept) return;
    if (status === "completed") return void (kept.next && this.over(e.threadId));
    // Stopped or broken off: then nobody takes over. What was cut off by a restart or a limit goes on, and so does this.
    if (kept.next && errorClass !== "usage_limit" && (status === "failed" || status === "interrupted" || status === "cancelled")) return this.write(e.threadId, { ...kept, next: null });
    if (status === "starting" && source === "user" && kept.used > 0) this.write(e.threadId, { ...kept, used: 0 });
  }

  private over(threadId: string): void {
    const thread = this.deps.store.getThread(threadId);
    const kept = this.read(threadId);
    if (!thread || !kept?.next) return;
    const { to, title, next } = kept.next;
    // The user changed something in the meantime: theirs counts.
    if (thread.mode !== "auto" || thread.agentType !== kept.agent || thread.archivedAt !== null) return this.write(threadId, { ...kept, next: null });
    const from = (thread.agentSnapshot as AgentSnapshot | null)?.title ?? "Team";
    try {
      this.deps.chats().set(threadId, "auto", to);
      // What the user has to be asked stays as it was.
      const now = this.deps.store.getThread(threadId)!;
      if (now.runtimeMode !== thread.runtimeMode || now.interactionMode !== thread.interactionMode) this.deps.store.setWay(threadId, { ...now, runtimeMode: thread.runtimeMode, interactionMode: thread.interactionMode });
    } catch (err) {
      this.write(threadId, { ...kept, next: null });
      return console.error(`${to} could not take over chat ${threadId}`, err);
    }
    const used = kept.used + 1;
    this.write(threadId, { ...kept, agent: to, used });
    const text = `${APP_SAYS} ${from} handed this chat to you, ${title}. Go on with this:\n\n${next}`;
    this.deps
      .runs()
      .dispatch({ commandId: `switch:${threadId}:${Date.now()}`, threadId, text, source: "auto", first: true })
      .catch((err: unknown) => (err instanceof AppError ? null : console.error(`chat ${threadId} did not go on with ${to}`, err)))
      .finally(() => {
        const now = this.read(threadId);
        if (now?.agent === to && now.used === used) this.write(threadId, { ...now, next: null });
      });
  }

  private read(threadId: string): Kept | null {
    const row = this.deps.db.prepare("SELECT base_json AS base, agent, used, next_json AS next FROM agent_switches WHERE thread_id = ?").get(threadId) as { base: string; agent: string | null; used: number; next: string | null } | undefined;
    return row ? { base: JSON.parse(row.base) as AgentSnapshot, agent: row.agent, used: row.used, next: row.next === null ? null : (JSON.parse(row.next) as Next) } : null;
  }
  private write(threadId: string, k: Kept): void {
    this.deps.db
      .prepare("INSERT INTO agent_switches (thread_id, base_json, agent, used, next_json) VALUES (?, ?, ?, ?, ?) ON CONFLICT (thread_id) DO UPDATE SET base_json = excluded.base_json, agent = excluded.agent, used = excluded.used, next_json = excluded.next_json")
      .run(threadId, JSON.stringify(k.base), k.agent, k.used, k.next === null ? null : JSON.stringify(k.next));
  }
}

const placeOf = (thread: Thread) => (thread.projectId === WITHOUT_REPO && thread.partOf === null ? null : thread.projectId);

/** What another agent may that the picked one may not, in words. Null = nothing. */
function beyond(base: AgentSnapshot, to: AgentSnapshot): string | null {
  if (to.uses.includes("change") && !base.uses.includes("change")) return "changes files, which that one may not";
  if (to.uses.includes("commands") && !base.uses.includes("commands")) return "runs commands, which that one may not";
  const has = (own: readonly unknown[], all: readonly unknown[]) => own.every((r) => all.some((o) => JSON.stringify(o) === JSON.stringify(r)));
  if (!has(base.never, to.never) || !has(base.ask, [...to.ask, ...to.never]) || (base.stopForOk !== null && base.stopForOk !== to.stopForOk)) return "doesn't have the limits that were set for that one";
  return null;
}
