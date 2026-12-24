import { type ContextPart, type ContextSaid, type ContextView, guessTokens, windowIn } from "../../../shared/context.ts";
import { providerOf, whoAnswers } from "../../../shared/providers.ts";
import { AppError } from "../lib/errors.ts";
import { CLAUDE_MODELS } from "../providers/claude/models.ts";
import type { MethodRegistry } from "../ws/methods.ts";
import type { ChatStore } from "./store.ts";

interface Kept {
  sessionId: string;
  model: string;
  said: ContextSaid;
  at: string;
}

const NEARLY_FULL = 0.9;
const TALK = { user_message: "Your messages", assistant_message: "Answers" } as Record<string, string>;
const STEPS = "Steps and what they showed";

/** How much each chat has in view, and what it is made of. */
export class ChatContexts {
  private readonly store: ChatStore;
  private readonly live: (threadId: string) => Promise<ContextSaid | null>;
  /** From when on a chat of another program than Claude is made shorter by itself. Null = when it is nearly full. */
  private readonly shortenAt: () => number | null;

  constructor(store: ChatStore, live: (threadId: string) => Promise<ContextSaid | null>, shortenAt: () => number | null = () => null) {
    this.store = store;
    this.live = live;
    this.shortenAt = shortenAt;
  }

  async of(threadId: string): Promise<ContextView | null> {
    const thread = this.store.getThread(threadId);
    if (!thread) throw new AppError("not_found", "This chat is gone. Reload the page.");
    return (await this.keep(threadId)) ?? this.last(threadId);
  }

  /** Asks the running program and writes it down. Null = none runs, or it doesn't say. */
  async keep(threadId: string): Promise<ContextView | null> {
    const said = await this.live(threadId).catch(() => null);
    const thread = this.store.getThread(threadId);
    if (said === null || !thread?.claudeSessionId || !thread.claudeSessionReady) return null;
    const kept: Kept = { sessionId: thread.claudeSessionId, model: thread.model, said, at: new Date().toISOString() };
    this.store.db.prepare("UPDATE threads SET context = ? WHERE id = ?").run(JSON.stringify(kept), threadId);
    return this.view(threadId, kept);
  }

  /** What was said last in the conversation the chat has now. */
  last(threadId: string): ContextView | null {
    const thread = this.store.getThread(threadId);
    const row = this.store.db.prepare("SELECT context FROM threads WHERE id = ?").get(threadId) as { context: string | null } | undefined;
    if (!thread?.claudeSessionId || !thread.claudeSessionReady) return null;
    const kept = row?.context ? (JSON.parse(row.context) as Kept) : null;
    if (kept?.sessionId === thread.claudeSessionId && providerOf(kept.model) === providerOf(thread.model)) return this.view(threadId, kept);
    // It never said: a chat from before the app asked.
    if (this.store.programOf(thread.claudeSessionId) !== providerOf(thread.model)) return null;
    const size = CLAUDE_MODELS.find((m) => m.id === thread.model)?.context ?? null;
    return this.view(threadId, { sessionId: thread.claudeSessionId, model: thread.model, said: { used: null, size, shortensAt: null, parts: [], whole: false }, at: new Date().toISOString() });
  }

  /** Of another program than Claude: it is made shorter before the next message. */
  isTooLong(threadId: string): boolean {
    const now = this.last(threadId);
    return now?.shortensAt != null && now.used >= now.shortensAt;
  }

  private view(threadId: string, { sessionId, model, said, at }: Kept): ContextView | null {
    const parts = said.whole ? said.parts : [...said.parts, ...this.talk(threadId, sessionId)];
    const sum = parts.reduce((n, p) => n + p.tokens, 0);
    const used = said.used ?? sum;
    if (used === 0) return null;
    // The app's own count is a guess; the program's total holds.
    const fitted = sum > used ? parts.map((p) => ({ ...p, tokens: Math.round((p.tokens * used) / sum) })) : [...parts, { name: `${whoAnswers(model)}’s own instructions, tools and the rest`, tokens: used - sum }];
    const size = said.size ?? windowIn(model);
    // Most do it by themselves shortly before it is full. Where one doesn't, the app does.
    const at_ = said.shortensAt ?? (providerOf(model) === "claude" ? null : (this.shortenAt() ?? (size === null ? null : Math.round(size * NEARLY_FULL))));
    return { used, size, shortensAt: at_, parts: fitted.filter((p) => p.tokens > 0).sort((a, b) => b.tokens - a.tokens), said: said.used !== null, at };
  }

  /** What was said in this conversation since it was last made shorter. What helpers did is not in it. */
  private talk(threadId: string, sessionId: string): ContextPart[] {
    const rows = this.store.db
      .prepare(
        `SELECT i.type, SUM(LENGTH(COALESCE(i.text, '')) + CASE WHEN i.type IN ('user_message', 'assistant_message') THEN 0 ELSE LENGTH(i.payload_json) END) AS letters
         FROM items i JOIN runs r ON r.id = i.run_id
         WHERE i.thread_id = ? AND r.claude_session_id = ? AND i.parent_item_id IS NULL AND i.type NOT IN ('notice', 'thinking')
           AND i.position > COALESCE((SELECT MAX(position) FROM items WHERE thread_id = ? AND type = 'notice' AND id LIKE '%:shortened'), -1)
         GROUP BY i.type`,
      )
      .all(threadId, sessionId, threadId) as { type: string; letters: number }[];
    const by = new Map<string, number>();
    for (const { type, letters } of rows) by.set(TALK[type] ?? STEPS, (by.get(TALK[type] ?? STEPS) ?? 0) + guessTokens(letters));
    return [...by].map(([name, tokens]) => ({ name, tokens }));
  }
}

/** What programs said their models can have in view, by model. */
export function knownWindows({ db }: ChatStore): Map<string, number> {
  const rows = db.prepare("SELECT context FROM threads WHERE context IS NOT NULL ORDER BY updated_at").all() as { context: string }[];
  return new Map(
    rows.flatMap(({ context }) => {
      const { model, said } = JSON.parse(context) as Kept;
      return said.size === null || providerOf(model) === "claude" ? [] : [[model, said.size] as const];
    }),
  );
}

export function registerThreadContext(registry: MethodRegistry, contexts: ChatContexts): void {
  registry.register("thread.context", async (params) => {
    const { threadId } = (params ?? {}) as { threadId?: unknown };
    if (typeof threadId !== "string") throw new AppError("bad_request", "The page sent something the server could not read. Reload the page and try again.");
    return { context: await contexts.of(threadId) };
  });
}
