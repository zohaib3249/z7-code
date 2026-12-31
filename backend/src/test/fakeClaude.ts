import { fileURLToPath } from "node:url";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { ClaudeSession } from "../providers/claude/session.ts";
import type { ProviderEvent, SessionOptions } from "../providers/types.ts";

export const FAKE_CLAUDE = fileURLToPath(new URL("./fakeClaudeCli.mjs", import.meta.url));

export function sessionOptions(patch: Partial<SessionOptions> = {}): SessionOptions {
  return {
    threadId: "t1",
    nativeSessionId: crypto.randomUUID(),
    resume: false,
    cwd: process.cwd(),
    title: "Test",
    model: { model: "haiku", effort: null },
    mode: "approval-required",
    interactionMode: "default",
    repoSettings: true,
    ...patch,
  };
}

/** Send one message and collect this turn's events, `turn.done` last. */
export async function ask(session: ClaudeSession, text: string): Promise<ProviderEvent[]> {
  const events: ProviderEvent[] = [];
  const turnId = crypto.randomUUID();
  await new Promise<void>((resolve) => {
    const on = (e: ProviderEvent) => {
      events.push(e);
      if (e.type !== "turn.done") return;
      session.off("event", on);
      resolve();
    };
    session.on("event", on);
    session.send({ turnId, text });
  });
  return events;
}

/** Like `ask`, but returns Claude's whole reply text, read from the raw messages. */
export async function reply(session: ClaudeSession, text: string): Promise<string> {
  let out = "";
  const on = (m: SDKMessage) => {
    if (m.type === "assistant") for (const b of m.message.content) if (b.type === "text") out += b.text;
  };
  session.on("raw", on);
  await ask(session, text);
  session.off("raw", on);
  return out;
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export async function until(check: () => boolean, what: string, ms = 5000): Promise<void> {
  // On a computer that is busy with other things: `Z7_TEST_PATIENCE=6`.
  const end = Date.now() + ms * Number(process.env.Z7_TEST_PATIENCE ?? 1);
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}
