import { type ModelOption, providerOf, PROVIDERS, whoAnswers } from "../../../shared/providers.ts";
import type { Settings } from "../settings/types.ts";
import { goOnWith, type Rooms } from "./room.ts";

export interface LimitSwitchDeps {
  settings: { get(): Pick<Settings, "atClaudeLimit" | "limitModel"> };
  model(threadId: string): string | null;
  models: { usable(): ModelOption[] };
  rooms(): Rooms;
  /** The chat goes on with this model from its next message on. Rejects in words for the user. */
  setModel(threadId: string, model: string): Promise<void>;
}

/** When Claude's own limit stops a chat: which other program it can go on with, and switching to it. */
export class LimitSwitch {
  private readonly deps: LimitSwitchDeps;

  constructor(deps: LimitSwitchDeps) {
    this.deps = deps;
  }

  /** What it would go on with now. Null = it works with no Claude model, or nothing else has room. */
  offer(threadId: string, pick = this.deps.settings.get().limitModel): { model: string; label: string } | null {
    const now = this.deps.model(threadId);
    if (now === null || providerOf(now) !== "claude") return null;
    const to = goOnWith(this.deps.models.usable(), this.deps.rooms(), "claude", pick);
    return to === null ? null : { model: to.id, label: `${to.provider === "api" ? whoAnswers(to.id) : PROVIDERS[to.provider]} ${to.label}` };
  }

  /** What the chat offers the user; null where they want it to wait. */
  offered(threadId: string): { model: string; label: string } | null {
    return this.deps.settings.get().atClaudeLimit === "wait" ? null : this.offer(threadId);
  }

  /** Switches the chat, when the user set it to switch by itself. Resolves to who goes on; null = it waits. Never rejects. */
  async atLimit(threadId: string): Promise<string | null> {
    if (this.deps.settings.get().atClaudeLimit !== "switch") return null;
    return this.to(threadId).catch((err: unknown) => {
      console.error(`chat ${threadId} could not go on with another program at Claude's limit`, err);
      return null;
    });
  }

  /** Switches the chat now. Resolves to who goes on; null = nothing has room. */
  async to(threadId: string, pick?: string | null): Promise<string | null> {
    const to = this.offer(threadId, pick ?? this.deps.settings.get().limitModel);
    if (to === null) return null;
    await this.deps.setModel(threadId, to.model);
    return to.label;
  }
}

/** What the agent is told when it takes over. */
export const switchedPrompt = (who: string): string =>
  `Claude's usage limit was reached, so this chat now goes on with ${who}. Continue where the work stopped. Before you repeat a command that changes something, check that it did not take effect already.`;
