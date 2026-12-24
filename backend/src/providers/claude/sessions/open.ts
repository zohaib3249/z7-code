import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { OpenIn } from "../../../../../shared/work.ts";
import { exec } from "../../../lib/exec.ts";
import { isOurs } from "../spawn.ts";
import { claudeFolder, findSession, linesBackwards, parseRow } from "./files.ts";
import { blocksOf, isStop } from "./rows.ts";

/** An answer that is written somewhere we can't see shows up in the file at least this often, most of the time. */
const FRESH_MS = 60_000;
const NAMES_ONE = /(?:--resume|--session-id|-r)[ =]/;

interface Note {
  pid?: unknown;
  sessionId?: unknown;
  /** When the process began, as `ps` says it in UTC. */
  procStart?: unknown;
  entrypoint?: unknown;
}


/** Empty: it could not be asked, or the process is gone. */
const ps = async (args: string[]): Promise<string> => (await exec("ps", args, { env: { ...process.env, LC_ALL: "C", TZ: "UTC" }, timeoutMs: 5_000 })).stdout;

/**
 * Who else has this session open right now. Claude Code lets two processes write into one session and says nothing; each goes on
 * from what it knows, and what the other one said is forgotten. It keeps a note about every process with a session open;
 * one started for a single question has none, but names the session when it was told to go on with it.
 * `ownUntil` = when we last wrote in it.
 */
export async function openElsewhere(sessionId: string, { env, ownUntil = 0, now = Date.now() }: { env?: NodeJS.ProcessEnv; ownUntil?: number; now?: number } = {}): Promise<OpenIn | null> {
  const folder = join(claudeFolder(env), "sessions");
  const notes = await Promise.all((await readdir(folder).catch(() => [])).filter((n) => n.endsWith(".json")).map((n) => readFile(join(folder, n), "utf8").then((t) => JSON.parse(t) as Note, () => null)));
  for (const note of notes) {
    if (note?.sessionId !== sessionId || typeof note.pid !== "number" || isOurs(note.pid)) continue;
    // A killed process leaves its note behind, and its number may belong to another one by now.
    const began = (await ps(["-o", "lstart=", "-p", String(note.pid)])).trim();
    if (began === "" || (typeof note.procStart === "string" && began.replace(/\s+/g, " ") !== note.procStart.trim().replace(/\s+/g, " "))) continue;
    return note.entrypoint === undefined || note.entrypoint === "cli" ? "terminal" : "program";
  }
  for (const [, pid, args] of (await ps(["-axww", "-o", "pid=,args="])).matchAll(/^\s*(\d+)\s+(.+)$/gm)) {
    if (args!.includes(sessionId) && /claude/i.test(args!) && NAMES_ONE.test(args!) && !isOurs(Number(pid)) && Number(pid) !== process.pid) return "terminal";
  }
  const file = await findSession(sessionId, env);
  if (file === null || now - file.changedAt > FRESH_MS || file.changedAt <= ownUntil + 2_000) return null;
  return (await isAnswering(file.path, file.bytes)) ? "writing" : null;
}

/** The last answer has no end yet. */
async function isAnswering(path: string, bytes: number): Promise<boolean> {
  for await (const { text } of linesBackwards(path, bytes, 256 * 1024)) {
    const row = parseRow(text);
    if (row?.isSidechain === true || (row?.type !== "assistant" && row?.type !== "user")) continue;
    if (row.type === "user") return !isStop(row) && blocksOf(row.message?.content).length > 0 && row.isMeta !== true;
    return row.message?.stop_reason === "tool_use" || row.message?.stop_reason === null;
  }
  return false;
}
