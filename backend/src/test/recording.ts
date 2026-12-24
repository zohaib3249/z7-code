import { readFileSync } from "node:fs";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";

/** Two real turns of one session, recorded by scripts/record-fixture.ts: read a file, then a refused command. */
export function recordedTurns(): SDKMessage[][] {
  return JSON.parse(readFileSync(new URL("./recordings/claude-two-turns.json", import.meta.url), "utf8")) as SDKMessage[][];
}

/** The id the recorded user message was sent with (Claude repeats it on the result). */
export function recordedTurnId(turn: SDKMessage[]): string {
  const result = turn.find((m) => m.type === "result");
  if (result?.type !== "result" || !result.user_message_uuid) throw new Error("the recording has no result");
  return result.user_message_uuid;
}
