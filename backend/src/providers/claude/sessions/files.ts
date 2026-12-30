import { createHash } from "node:crypto";
import { open, readdir, readFile, stat, type FileHandle } from "node:fs/promises";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import { promptOf, type SessionRow } from "./rows.ts";

/*
 * How Claude Code (2.1.341) keeps its sessions; from its documentation, and tried out with a made-up folder.
 * - One file for each session: projects/<the folder it began in, every sign that is no letter or number as "-">/<id>.jsonl.
 *   A name over 200 signs is cut there and gets a few letters behind, so the name says nothing sure. The real folder stands
 *   in the rows as `cwd`. A sub folder and a worktree have a folder of their own there.
 * - Going on with it writes into the same file, from whatever folder: `claude --resume <id>` looks for the id everywhere.
 *   "--fork-session" and "/branch" make a new file with a new id and all that was said.
 * - Beside it, in <id>/: what helpers did (subagents/), long results (tool-results/), the name the user gave (custom-title.json;
 *   mostly it stands in the rows too). "….orphaned-….jsonl" and "….superseded-…" are old copies.
 * - A summary of a long session stands in the same file; what was said before it stays there.
 * - What nobody used for 30 days is deleted (`cleanupPeriodDays`), but not what was used in the Claude app last.
 * - The terminal, VS Code, the Claude app and programs built on it all write there. CLAUDE_CONFIG_DIR puts all of it elsewhere.
 */

/** Where Claude Code keeps what was said, for the terminal and for us. Only ever read here, but for `mayGoOn` in resume.ts. */
export const claudeFolder = (env: NodeJS.ProcessEnv = process.env): string => env.CLAUDE_CONFIG_DIR || join(env.HOME || homedir(), ".claude");

const SESSION_FILE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/;
const PIECE = 64 * 1024;
/** The first message can sit behind a lot of notes, and one answer can be long. */
const PIECE_MAX = 1024 * 1024;
const AT_ONCE = 16;
const TITLE_MAX = 200;

export interface SessionFile {
  id: string;
  path: string;
  bytes: number;
  changedAt: number;
}

/** One session as the list shows it. */
export interface SessionAbout {
  id: string;
  title: string;
  lastUsedAt: string;
  /** Where it last ran. */
  folder: string;
  branch: string | null;
  /** How many messages the user wrote, as far as Claude Code counted them. */
  messages: number | null;
  /** The program that began it, as Claude Code notes it. */
  begunBy: string | null;
}

export const isIn = (path: string, folder: string) => path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep);

async function read(handle: FileHandle, from: number, length: number): Promise<Buffer> {
  const bytes = Buffer.alloc(length);
  let have = 0;
  while (have < length) {
    const { bytesRead } = await handle.read(bytes, have, length - have, from + have);
    if (bytesRead === 0) break;
    have += bytesRead;
  }
  return bytes.subarray(0, have);
}

export function parseRow(line: string): SessionRow | null {
  try {
    const row = JSON.parse(line) as unknown;
    return typeof row === "object" && row !== null && !Array.isArray(row) ? (row as SessionRow) : null;
  } catch {
    return null; // cut off, or not one of ours
  }
}
const rowsIn = (text: string) => text.split("\n").flatMap((line) => (line.trim() === "" ? [] : (parseRow(line) ?? [])));

/** Its file, wherever the session began. The newest, should there be two. */
export async function findSession(id: string, env?: NodeJS.ProcessEnv): Promise<SessionFile | null> {
  if (!SESSION_FILE.test(`${id}.jsonl`)) return null;
  const root = join(claudeFolder(env), "projects");
  const names = await readdir(root).catch(() => [] as string[]);
  const found = await Promise.all(names.map((name) => fileAt(join(root, name, `${id}.jsonl`), id)));
  return found.reduce((best, f) => (f && (!best || f.changedAt > best.changedAt) ? f : best), null);
}

async function fileAt(path: string, id: string): Promise<SessionFile | null> {
  const s = await stat(path).catch(() => null);
  return s?.isFile() ? { id, path, bytes: s.size, changedAt: s.mtimeMs } : null;
}

/** Lists what was talked about on this computer. Reads the ends of each file, never all of it, and again only when it changed. */
export class SessionList {
  private readonly env: NodeJS.ProcessEnv | undefined;
  private seen = new Map<string, { key: string; about: SessionAbout | null }>();

  constructor(env?: NodeJS.ProcessEnv) {
    this.env = env;
  }

  /** Newest first. */
  async all(): Promise<SessionAbout[]> {
    const root = join(claudeFolder(this.env), "projects");
    const dirs = (await readdir(root, { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory());
    const found = (
      await Promise.all(
        dirs.map(async (d) =>
          Promise.all((await readdir(join(root, d.name)).catch(() => [])).flatMap((name) => {
            const id = SESSION_FILE.exec(name)?.[1];
            return id === undefined ? [] : [fileAt(join(root, d.name, name), id)];
          })),
        ),
      )
    ).flat().filter((f) => f !== null);
    // Moved to another folder or copied by hand, one can be there twice.
    const files = new Map<string, SessionFile>();
    for (const f of found) if ((files.get(f.id)?.changedAt ?? -1) < f.changedAt) files.set(f.id, f);
    const paths = new Set(found.map((f) => f.path));
    for (const path of this.seen.keys()) if (!paths.has(path)) this.seen.delete(path);
    const out: SessionAbout[] = [];
    const next = files.values();
    await Promise.all(
      Array.from({ length: AT_ONCE }, async () => {
        for (const file of next) {
          const about = await this.about(file).catch(() => null);
          if (about) out.push(about);
        }
      }),
    );
    return out.sort((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt));
  }

  async about(file: SessionFile): Promise<SessionAbout | null> {
    const key = `${file.bytes}:${file.changedAt}`;
    const known = this.seen.get(file.path);
    if (known?.key === key) return known.about;
    const about = await aboutOf(file);
    this.seen.set(file.path, { key, about });
    return about;
  }
}

/** Null: nobody ever wrote in it, or it belongs to a helper. */
async function aboutOf(file: SessionFile): Promise<SessionAbout | null> {
  const handle = await open(file.path, "r");
  try {
    let first: string | null = null;
    let start: SessionRow | undefined;
    let head: SessionRow[] = [];
    for (let size = PIECE; ; size = Math.min(size * 4, PIECE_MAX)) {
      const rows = (head = rowsIn((await read(handle, 0, size)).toString("utf8")));
      start = rows.find((r) => typeof r.cwd === "string");
      if (start?.isSidechain === true) return null;
      first = rows.map(promptOf).find((p) => p !== null) ?? null;
      if (first !== null || size >= PIECE_MAX || size >= file.bytes) break;
    }
    if (first === null || typeof start?.cwd !== "string") return null;
    let last: SessionRow | undefined;
    let tail: SessionRow[] = [];
    for (let size = PIECE; ; size = Math.min(size * 4, PIECE_MAX)) {
      tail = rowsIn((await read(handle, Math.max(0, file.bytes - size), size)).toString("utf8")).reverse();
      last = tail.find((r) => typeof r.cwd === "string" && typeof r.timestamp === "string");
      if (last || size >= PIECE_MAX || size >= file.bytes) break;
    }
    const isText = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
    const said = (field: "customTitle" | "aiTitle" | "summary") => [...tail, ...head.toReversed()].map((r) => r[field]).find(isText);
    const given = said("customTitle") ?? (await readFile(join(file.path.replace(/\.jsonl$/, ""), "custom-title.json"), "utf8").then((t) => parseRow(t)?.customTitle, () => null));
    const title = isText(given) ? given : (said("aiTitle") ?? said("summary") ?? first);
    const count = tail.map((r) => r.turnPosition?.promptIndex).find((n) => typeof n === "number");
    const at = last?.timestamp ?? "";
    return {
      id: file.id,
      title: title.replace(/\s+/g, " ").trim().slice(0, TITLE_MAX),
      lastUsedAt: Number.isNaN(Date.parse(at)) ? new Date(file.changedAt).toISOString() : new Date(at).toISOString(),
      folder: last?.cwd ?? start.cwd,
      branch: branchOf(last ?? start),
      messages: count === undefined ? null : count + 1,
      begunBy: start.entrypoint ?? null,
    };
  } finally {
    await handle.close();
  }
}

/** "HEAD" = no branch was open. */
export const branchOf = (row: SessionRow): string | null => (row.gitBranch && row.gitBranch !== "HEAD" ? row.gitBranch : null);

export interface Line {
  text: string;
  /** Where in the file it begins. */
  at: number;
}

/** The lines before `end`, the last one first. A piece at a time, so a big file costs only what is looked at. */
export async function* linesBackwards(path: string, end: number, piece = PIECE_MAX): AsyncGenerator<Line> {
  const handle = await open(path, "r");
  try {
    /** The beginning of a line whose end was read already. */
    let rest: Buffer[] = [];
    let from = end;
    while (from > 0) {
      const size = Math.min(piece, from);
      from -= size;
      const bytes = await read(handle, from, size);
      let to = bytes.length;
      for (let cut = bytes.lastIndexOf(10); cut !== -1; cut = cut === 0 ? -1 : bytes.lastIndexOf(10, cut - 1)) {
        const line = Buffer.concat([bytes.subarray(cut + 1, to), ...rest]);
        rest = [];
        to = cut;
        if (line.length > 0) yield { text: line.toString("utf8"), at: from + cut + 1 };
      }
      rest.unshift(bytes.subarray(0, to));
    }
    const line = Buffer.concat(rest);
    if (line.length > 0) yield { text: line.toString("utf8"), at: 0 };
  } finally {
    await handle.close();
  }
}

/** A stable name for something that has none, for example a line of an old file. */
export const shortHash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 12);
