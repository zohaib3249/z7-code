import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { isHalfThought, type StoredMessage } from "../resume.ts";
import { branchOf, linesBackwards, parseRow, shortHash, type SessionFile } from "./files.ts";
import { blocksOf, isStop, picturesOf, promptOf, queuedPrompt, type Block, type Picture, type SessionRow } from "./rows.ts";

/** A message of the user and everything until the next one. */
export interface Turn {
  uuid: string;
  text: string;
  pictures: Picture[];
  at: string;
  endedAt: string;
  rows: SessionRow[];
  stopped: boolean;
  model: string | null;
  folder: string | null;
  branch: string | null;
  /** So long that its beginning is left out. */
  cut: boolean;
}

/** Where to read on: everything before `end`, beginning with the row `want` (null = whatever comes). */
export interface Place {
  end: number;
  want: string | null;
}

export interface Turns {
  /** Oldest first. */
  turns: Turn[];
  /** The one `until` knew; it is not in `turns`. */
  met: Turn | null;
  older: Place | null;
}

export const TURNS_AT_ONCE = 10;
/** Once this much is kept, the rest is for later. */
const PAGE_BYTES = 4 * 1024 * 1024;
const TURN_BYTES = 6 * 1024 * 1024;
const HELPER_BYTES = 2 * 1024 * 1024;
/** Notes of Claude Code for itself. They can be long. */
export const NOT_A_ROW = /^\{"type":"(?:api-request|file-history|custom-title|queue-operation|tools-used|atis|mode"|permission-mode|cost-state)/;

export interface Found {
  row: SessionRow;
  at: number;
}

/**
 * What was said in a session, the newest first, as Claude Code itself follows it: from the last row to the one it names as
 * the one before. What was dropped on the way (a message that was taken back) is not part of it.
 */
export async function readTurns(file: Pick<SessionFile, "path" | "bytes">, { from, turns: most = TURNS_AT_ONCE, until }: { from?: Place; turns?: number; until?: (uuid: string) => boolean } = {}): Promise<Turns> {
  const turns: Turn[] = [];
  /** The rows of the turn whose beginning is not read yet, last one first. */
  let kept: Found[] = [];
  /** Beside the line: answers to calls that ran at once, helpers of old versions, and what was taken back. */
  let aside: Found[] = [];
  let bytes = 0;
  let turnBytes = 0;
  let cut = false;
  let end = from?.end ?? file.bytes;
  let wanted: Set<string> | null = from?.want ? new Set([from.want]) : null;
  const finish = (prompt: Found, text: string): Turn => {
    const turn = turnOf(prompt, text, kept, aside, cut);
    [kept, aside, cut, turnBytes] = [[], [], false, 0];
    return turn;
  };

  for (;;) {
    let start = false;
    let lastAt = end;
    for await (const { text, at } of linesBackwards(file.path, end)) {
      if (NOT_A_ROW.test(text)) continue;
      let row = parseRow(text);
      /** The one before a row that was cut off when the program was killed. The next row may stand right behind it. */
      let beforeLost: string | undefined;
      if (row === null) {
        beforeLost = /^\{"parentUuid":"([0-9a-f-]{36})"/.exec(text)?.[1];
        const again = text.lastIndexOf('{"parentUuid"');
        row = again > 0 ? parseRow(text.slice(again)) : null;
        if (row === null && beforeLost && wanted) wanted.add(beforeLost);
      }
      if (row === null || typeof row.uuid !== "string") continue;
      const found = { row: slim(row), at };
      if (row.isSidechain === true || (wanted !== null && !wanted.has(row.uuid))) {
        if (row.type === "assistant" || row.type === "user") aside.push(found);
        continue;
      }
      lastAt = at;
      const before = row.parentUuid ?? row.logicalParentUuid ?? null;
      wanted = new Set([before, beforeLost].filter((id) => id != null));
      const written = promptOf(row);
      if (written === null) {
        if (row.type === "assistant" || row.type === "user" || row.subtype === "compact_boundary" || queuedPrompt(row) !== null) {
          const size = Math.min(text.length, JSON.stringify(found.row).length);
          bytes += size;
          turnBytes += size;
          if (turnBytes < TURN_BYTES) kept.push(found);
          else cut = true;
        }
      } else {
        const turn = finish({ row, at }, written);
        const older = before === null ? null : { end: at, want: before };
        if (until?.(row.uuid)) return { turns: turns.reverse(), met: turn, older };
        turns.push(turn);
        if (older === null) return { turns: turns.reverse(), met: null, older };
        if (turns.length >= most || bytes > (until ? PAGE_BYTES * 5 : PAGE_BYTES)) return { turns: turns.reverse(), met: null, older };
      }
      if (before === null) {
        start = true;
        break;
      }
    }
    // The one before is not in the file (an old version, a broken line): go on with whatever stands before.
    if (start || wanted === null || lastAt === 0) return { turns: turns.reverse(), met: null, older: null };
    aside = aside.filter((f) => f.at > lastAt);
    end = lastAt;
    wanted = null;
  }
}

/** The end of the session, back to the last answer of Claude. */
export async function lastMessages(file: Pick<SessionFile, "path" | "bytes">): Promise<StoredMessage[]> {
  const out: StoredMessage[] = [];
  let want: string | null = null;
  for await (const { text } of linesBackwards(file.path, file.bytes)) {
    const row = NOT_A_ROW.test(text) ? null : parseRow(text);
    if (typeof row?.uuid !== "string" || row.isSidechain === true || (want !== null && row.uuid !== want)) continue;
    want = row.parentUuid ?? row.logicalParentUuid ?? null;
    const queued = queuedPrompt(row) !== null;
    if (queued || ((row.type === "user" || row.type === "assistant") && row.isMeta !== true)) out.push({ type: queued ? "user" : row.type!, uuid: row.uuid, message: queued ? { content: row.attachment?.prompt } : row.message, ...(queued ? { isQueuedCommand: true } : {}) });
    if (want === null || (row.type === "assistant" && !isHalfThought({ type: row.type, message: row.message }))) break;
  }
  return out.reverse();
}

/** The entry before these messages of the user, when they are the last ones: "start" = there is none, null = another message came after them. */
export async function endBefore(file: Pick<SessionFile, "path" | "bytes">, turnIds: ReadonlySet<string>): Promise<{ at: string } | "start" | null> {
  let want: string | null = null;
  let cut: string | null = null;
  for await (const { text } of linesBackwards(file.path, file.bytes)) {
    const row = NOT_A_ROW.test(text) ? null : parseRow(text);
    if (typeof row?.uuid !== "string" || row.isSidechain === true || (want !== null && row.uuid !== want)) continue;
    if (turnIds.has(row.uuid)) {
      // What Claude has of the time before a summary is only that summary.
      if (row.parentUuid == null) return "start";
      cut = row.parentUuid;
    } else if (promptOf(row) !== null) return cut === null ? null : { at: cut };
    want = row.parentUuid ?? null;
    // Shortened while it answered them: the summary may have them in it.
    if (want === null) return cut === null ? "start" : { at: cut };
  }
  return cut === null ? null : { at: cut };
}

/** The last thing Claude has of the newest of these messages of the user: what it did for it is part of that. Null = none of them is in there. */
export async function endOfTurn(file: Pick<SessionFile, "path" | "bytes">, turnIds: ReadonlySet<string>): Promise<string | null> {
  let want: string | null = null;
  let last: string | null = null;
  for await (const { text } of linesBackwards(file.path, file.bytes)) {
    const row = NOT_A_ROW.test(text) ? null : parseRow(text);
    if (typeof row?.uuid !== "string" || row.isSidechain === true || (want !== null && row.uuid !== want)) continue;
    if (row.type === "user" || row.type === "assistant") last ??= row.uuid;
    if (turnIds.has(row.uuid)) return last;
    // Another message: what stands after it is not of the one that is looked for.
    if (promptOf(row) !== null) last = null;
    want = row.parentUuid ?? row.logicalParentUuid ?? null;
    if (want === null) return null;
  }
  return null;
}

/** Only what the timeline shows: what Claude thought and the pictures in results are left out. */
function slim(row: SessionRow): SessionRow {
  if (row.type !== "assistant" && row.type !== "user") return row;
  const { toolUseResult, ...rest } = row;
  const said = toolUseResult as { task?: unknown; agentId?: unknown; answers?: unknown } | null | undefined;
  const data = typeof said === "object" && said !== null ? { ...(said.task === undefined ? {} : { task: said.task }), ...(said.agentId === undefined ? {} : { agentId: said.agentId }), ...(said.answers === undefined ? {} : { answers: said.answers }) } : {};
  const content = Array.isArray(row.message?.content)
    ? blocksOf(row.message.content).flatMap((b): Block[] => {
        if (b.type === "thinking" || b.type === "redacted_thinking") return [];
        if (b.type === "tool_result" && Array.isArray(b.content)) return [{ ...b, content: blocksOf(b.content).map((c) => (c.type === "text" ? { type: "text", text: c.text ?? "" } : { type: c.type ?? "content" })) }];
        return [b];
      })
    : row.message?.content;
  return { ...rest, ...(row.message ? { message: { ...row.message, content } } : {}), ...(Object.keys(data).length === 0 ? {} : { toolUseResult: data }) };
}

const usesIn = (row: SessionRow) => (row.type === "assistant" ? blocksOf(row.message?.content).filter((b) => b.type === "tool_use" && b.id !== undefined) : []);
const resultsIn = (row: SessionRow) => (row.type === "user" ? blocksOf(row.message?.content).filter((b) => b.type === "tool_result" && b.tool_use_id !== undefined) : []);

/** One answer is kept in several rows, and only one of them is in the line when calls ran at once: the others, and what came back for them. */
export function besideOf(line: readonly Found[], own: readonly Found[]): Found[] {
  const answers = new Set(line.flatMap(({ row }) => (row.type === "assistant" && row.message?.id ? [row.message.id] : [])));
  const more = own.filter(({ row }) => row.type === "assistant" && row.message?.id !== undefined && answers.has(row.message.id));
  const done = new Set(line.flatMap(({ row }) => resultsIn(row).map((b) => b.tool_use_id)));
  const open = new Set([...line, ...more].flatMap(({ row }) => usesIn(row).map((b) => b.id)).filter((id) => !done.has(id)));
  return [...more, ...own.filter(({ row }) => resultsIn(row).some((b) => open.has(b.tool_use_id)))];
}

function turnOf(prompt: Found, text: string, line: Found[], aside: Found[], cut: boolean): Turn {
  const rows = [...line, ...besideOf(line, aside.filter(({ row }) => row.isSidechain !== true)), ...aside.filter(({ row }) => row.isSidechain === true)];
  const sorted = rows.sort((a, b) => a.at - b.at).map(({ row }) => row);
  const last = line.find(({ row }) => row.type === "assistant" || row.type === "user")?.row;
  const at = prompt.row.timestamp ?? last?.timestamp ?? new Date(0).toISOString();
  return {
    uuid: prompt.row.uuid!,
    text,
    pictures: picturesOf(prompt.row.message?.content),
    at,
    endedAt: last?.timestamp ?? at,
    rows: sorted,
    stopped: last !== undefined && isStop(last),
    model: sorted.findLast((r) => r.type === "assistant" && r.isSidechain !== true && r.message?.model !== undefined && !r.message.model.startsWith("<"))?.message?.model ?? null,
    folder: prompt.row.cwd ?? null,
    branch: branchOf(prompt.row),
    cut,
  };
}

/** What helpers said and did, by the call that started them. */
export class HelperFiles {
  private readonly folder: string;
  private index: Promise<Map<string, string>> | undefined;

  constructor(file: Pick<SessionFile, "path">) {
    this.folder = join(file.path.replace(/\.jsonl$/, ""), "subagents");
  }

  /** `agentId` = as its result names it; older versions keep no note of the call. */
  async of(toolUseId: string, agentId: string | null): Promise<SessionRow[]> {
    this.index ??= this.read();
    const names = await this.index;
    const path = names.get(toolUseId) ?? (agentId === null ? undefined : names.get(agentId));
    if (path === undefined) return [];
    const rows: SessionRow[] = [];
    let bytes = 0;
    try {
      const { size } = await stat(path);
      for await (const { text } of linesBackwards(path, size)) {
        if (NOT_A_ROW.test(text)) continue;
        const row = parseRow(text);
        if (row?.type !== "assistant" && row?.type !== "user") continue;
        rows.push(slim(row));
        if ((bytes += Math.min(text.length, HELPER_BYTES / 4)) > HELPER_BYTES) break;
      }
    } catch (err) {
      console.error(`could not read what the helper of ${toolUseId} did`, err);
    }
    return rows.reverse();
  }

  private async read(): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    for (const name of await readdir(this.folder).catch(() => [])) {
      const id = /^agent-(.+)\.jsonl$/.exec(name)?.[1];
      if (id === undefined) continue;
      const path = join(this.folder, name);
      out.set(id, path);
      const meta = await readFile(join(this.folder, `agent-${id}.meta.json`), "utf8").then((t) => JSON.parse(t) as { toolUseId?: unknown }, () => null);
      if (typeof meta?.toolUseId === "string") out.set(meta.toolUseId, path);
    }
    return out;
  }
}

/** Old versions kept what helpers did between the other rows: those that belong to the call with this text. */
export function sideRows(rows: readonly SessionRow[], prompt: string): SessionRow[] {
  const side = rows.filter((r) => r.isSidechain === true);
  const root = side.find((r) => r.type === "user" && blocksOf(r.message?.content).some((b) => b.type === "text" && b.text === prompt));
  if (!root) return [];
  const mine = new Set([root.uuid]);
  return side.filter((r) => r === root || (r.parentUuid != null && mine.has(r.parentUuid) && mine.add(r.uuid)));
}

/** Rows written before there were names for them. */
export const answerId = (row: SessionRow): string => row.message?.id ?? `row_${row.uuid ?? shortHash(JSON.stringify(row))}`;
