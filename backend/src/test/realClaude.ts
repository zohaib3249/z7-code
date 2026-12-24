import type { TestContext } from "node:test";
import type { ClaudeProvider } from "../providers/claude/provider.ts";
import type { ClaudeSession } from "../providers/claude/session.ts";
import type { SessionOptions } from "../providers/types.ts";
import { type ApiAnswer, fakeClaudeApi } from "./fakeClaudeApi.ts";

/**
 * For a test with the real Claude Code. Call it before anything else in the test: what is asked for first is cleaned up
 * first, and Claude has to be gone before its folder is. A clean-up that fails also skips all that come after it, and
 * Claude would run on.
 */
export function realClaude(t: TestContext) {
  const stop: (() => Promise<unknown>)[] = [];
  t.after(async () => {
    for (const s of stop.reverse()) await s().catch((err: unknown) => console.error("not cleaned up", err));
  });
  return {
    async api(answer: ApiAnswer, inputTokens?: () => number) {
      const api = await fakeClaudeApi(answer, inputTokens);
      stop.push(api.close);
      return api;
    },
    /** Called off when the time of the test is over, also halfway through the start. */
    async open(provider: ClaudeProvider, opts: SessionOptions): Promise<ClaudeSession> {
      const opening = provider.openSession(opts, t.signal) as Promise<ClaudeSession>;
      stop.push(async () => (await opening.catch(() => null))?.close());
      return opening;
    },
  };
}
