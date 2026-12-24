import { readFile } from "node:fs/promises";
import { forkSession } from "@anthropic-ai/claude-agent-sdk";
import { findSession, parseRow } from "./files.ts";
import { endOfTurn } from "./read.ts";

export interface Forked {
  sessionId: string;
  /** What an entry of the old one is called in the new one. */
  idOf: ReadonlyMap<string, string>;
}

/** A second session that knows what the first one did up to the newest of these messages; the first is only read. Null = it is not there, or has none of them. Nothing is asked of Claude. */
export async function forkAfter(sessionId: string, turnIds: ReadonlySet<string>, title: string, env?: NodeJS.ProcessEnv): Promise<Forked | null> {
  const file = await findSession(sessionId, env);
  const upTo = file && (await endOfTurn(file, turnIds));
  if (!file || upTo === null) return null;
  const made = await forkSession(sessionId, { upToMessageId: upTo, title });
  const copy = await findSession(made.sessionId, env);
  if (!copy) throw new Error(`the fork ${made.sessionId} of ${sessionId} can't be found`);
  const idOf = new Map<string, string>();
  for (const line of (await readFile(copy.path, "utf8")).split("\n")) {
    const row = parseRow(line) as { uuid?: unknown; forkedFrom?: { messageUuid?: unknown } } | null;
    const from = row?.forkedFrom?.messageUuid;
    if (typeof row?.uuid === "string" && typeof from === "string") idOf.set(from, row.uuid);
  }
  return { sessionId: made.sessionId, idOf };
}
