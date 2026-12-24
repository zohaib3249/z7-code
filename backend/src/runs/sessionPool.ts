import type { Provider, ProviderSession, SessionOptions } from "../providers/types.ts";

/** The live Claude processes, at most one per chat. Calls for one chat must not overlap (its run or its lock sees to that). */
export class SessionPool {
  private readonly provider: Provider;
  private readonly sessions = new Map<string, ProviderSession>();

  constructor(provider: Provider) {
    this.provider = provider;
  }

  /** The chat's process, started if needed. Other settings than it was started with: the old one is gone before the new one opens. */
  async get(opts: SessionOptions, signal: AbortSignal): Promise<ProviderSession> {
    const current = this.sessions.get(opts.threadId);
    if (current?.key === this.provider.sessionKey(opts)) return current;
    await this.close(opts.threadId);
    const session = await this.provider.openSession(opts, signal);
    this.sessions.set(opts.threadId, session);
    session.on("exit", () => {
      if (this.sessions.get(opts.threadId) === session) this.sessions.delete(opts.threadId);
    });
    return session;
  }

  peek(threadId: string): ProviderSession | undefined {
    return this.sessions.get(threadId);
  }

  has(threadId: string): boolean {
    return this.sessions.has(threadId);
  }

  async close(threadId: string): Promise<void> {
    const session = this.sessions.get(threadId);
    if (!session) return;
    await session.close();
    if (this.sessions.get(threadId) === session) this.sessions.delete(threadId);
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.sessions.keys()].map((id) => this.close(id)));
  }
}
