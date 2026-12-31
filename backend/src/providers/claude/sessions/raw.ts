import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { USER_WRITES } from "../../../runs/userWrites.ts";
import type { SessionFile } from "./files.ts";
import { linesBackwards, parseRow } from "./files.ts";
import { besideOf, NOT_A_ROW, type Found } from "./read.ts";
import { blocksOf, promptOf, queuedPrompt, type SessionRow } from "./rows.ts";
import type { RawEntry, RawHelper } from "../../../../../shared/context.ts";

/** Claude Code (from 2.1.300 or so) writes down what it really sent: its own prompt, the tools, and each note it puts in. */
interface Sent extends SessionRow {
  rendered?: unknown;
  renderedRole?: unknown;
}
interface Snapshot {
  systemPrompt?: unknown;
  tools?: unknown;
}

/** Claude Code cuts there what it keeps in memory; the model never gets it. */
const BOUNDARY = "__SYSTEM_PROMPT_DYNAMIC_BOUNDARY__";
const NOTES: Record<string, string> = {
  environment: "Where it works",
  model: "Which model it is",
  deferred_tools_delta: "Tools it can get when it needs them",
  agent_listing_delta: "Agents it can call",
  skill_listing: "Skills it can open",
  instructions: "Rules files",
  session_context: "About the folder",
  date: "The date",
  budget_usd: "What it may use",
  queued_command: "Came in while it worked",
  hook_additional_context: "A hint of the app or a hook",
  mcp_instructions_delta: "How to use the tool servers",
  invoked_skills: "Skills it opened before",
  compact_file_reference: "A file from before it was shortened",
  edited_text_file: "A file that was changed meanwhile",
};
const nameOf = (type: string) => NOTES[type] ?? `Note: ${type.replaceAll("_", " ")}`;

/** One row of a session file, as it stands in the raw context. */
export interface RawRow {
  /** Its own, and what a copied one was called before. */
  names: string[];
  time: string | null;
  at: number;
  /** A message in the user's name. The app sends some of its own that way too. */
  yours: boolean;
  entries: RawEntry[];
}
/** What a session file says. Never changed after it was read: it is kept. */
export interface RawFile {
  /** The prompt of Claude Code, that of the app, and the tools: `prompt:`, `app:` and `tool:`. */
  told: RawEntry[];
  /** What Claude has in view now, in the order it gets them: since the chat began or was last made shorter, with what was kept then. */
  now: RawRow[];
  /** The rest of the conversation: from before that, and what was taken back. */
  past: RawRow[];
}
type At = Pick<SessionFile, "path" | "bytes" | "changedAt">;

/** What Claude Code kept word for word when it made the chat shorter: it stands behind the summary. */
interface Kept extends SessionRow {
  compactMetadata?: { preservedMessages?: { anchorUuid?: unknown; uuids?: unknown; allUuids?: unknown } };
}

async function read(file: Pick<SessionFile, "path" | "bytes">, ofHelper: boolean): Promise<RawFile> {
  const line: Found[] = [];
  const aside: Found[] = [];
  const before: Found[] = [];
  let want: string | null = null;
  let prompt: string[] | null = null;
  let tools: Record<string, unknown>[] | null = null;
  for await (const { text, at } of linesBackwards(file.path, file.bytes)) {
    if (NOT_A_ROW.test(text)) continue;
    const done = line.length > 0 && want === null;
    const row = parseRow(text) as Sent | null;
    if (typeof row?.uuid !== "string" || (row.isSidechain === true && !ofHelper)) continue;
    // It can stand before the last shortening. Only the newest counts.
    if (row.attachment?.type === "prompt_snapshot") {
      const { systemPrompt, tools: its } = row.attachment as Snapshot;
      if (prompt === null && Array.isArray(systemPrompt) && systemPrompt.length > 0) prompt = systemPrompt.filter((p) => typeof p === "string");
      if (tools === null && Array.isArray(its) && its.length > 0) tools = its.filter((t) => typeof t === "object" && t !== null);
    }
    if (done || (want !== null && row.uuid !== want)) {
      (!done && (row.type === "assistant" || row.type === "user") ? aside : before).push({ row, at });
      continue;
    }
    line.push({ row, at });
    want = row.parentUuid ?? null;
  }
  const kept = (line.at(-1)?.row as Kept | undefined)?.compactMetadata?.preservedMessages;
  const keptIds = new Set([kept?.uuids, kept?.allUuids].flatMap((ids) => (Array.isArray(ids) ? ids : [])));
  const shown = new Set([...line, ...besideOf(line, aside)]);
  const called = new Map<string, string>();
  const rows = new Map<string, { row: RawRow; now: boolean; kept: boolean; summary: boolean }>();
  // In the order of the file: a call from before may be answered after it. Should one be there twice, what is in view counts.
  const sorted = [...line, ...aside, ...before].sort((a, b) => a.at - b.at);
  for (const found of sorted) {
    const row = found.row as Sent;
    const own = { row: { names: namesOf(row), time: row.timestamp ?? null, at: found.at, yours: promptOf(row) !== null, entries: entriesOf(row, called) }, now: shown.has(found), kept: false, summary: row.isCompactSummary === true };
    own.kept = !own.now && keptIds.size > 0 && own.row.names.some((n) => keptIds.has(n));
    if (own.now || !rows.get(row.uuid!)?.now) rows.set(row.uuid!, own);
  }
  const all = [...rows.values()];
  const now = all.filter((r) => r.now);
  const anchor = now.findIndex((r) => r.row.names.includes(String(kept?.anchorUuid)));
  now.splice((anchor >= 0 ? anchor : now.findIndex((r) => r.summary)) + 1, 0, ...all.filter((r) => r.kept));
  return {
    told: [
      ...(prompt ?? []).filter((p) => p.trim() !== "" && p !== BOUNDARY).map((text, i) => (text.includes(USER_WRITES) ? entry(`app:${i}`, "system", "What Z7 Code tells it", text, null) : entry(`prompt:${i}`, "system", /^#+ (.+)/m.exec(text.slice(0, 80))?.[1] ?? "General", text, null))),
      ...(tools ?? []).map((t, i) => entry(`tool:${i}`, "system", `Tool ${String(t.name ?? "without a name")}`, [String(t.description ?? ""), readable(t.schema ?? t.input_schema ?? {})].join("\n\n"), null)),
    ],
    now: now.map((r) => r.row),
    past: all.filter((r) => !r.now && !r.kept).map((r) => r.row),
  };
}

const namesOf = (row: SessionRow): string[] => [row.uuid, (row as { forkedFrom?: { messageUuid?: unknown } }).forkedFrom?.messageUuid].filter((id) => typeof id === "string");

/** So many letters of read files stay in memory, all together. */
const KEEP_LETTERS = 12_000_000;
const KEEP_MS = 5 * 60_000;
const lettersOf = ({ told, now, past }: RawFile) => [told, ...now.map((r) => r.entries), ...past.map((r) => r.entries)].flat().reduce((n, e) => n + e.letters, 0);

/** Files that were read stay for a while, so a next page, a search or a long text doesn't read them again. A file that changed is read anew. */
export class RawFiles {
  private readonly all = new Map<string, { version: string; file: Promise<RawFile>; letters: number }>();
  private readonly most: number;
  private timer: NodeJS.Timeout | undefined;

  constructor(most = KEEP_LETTERS) {
    this.most = most;
  }

  /** `passing` = one of many: it is only kept where there is room, and pushes nothing out. */
  of(file: At, { ofHelper = false, passing = false } = {}): Promise<RawFile> {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.all.clear(), KEEP_MS).unref();
    const version = versionOf(file);
    const known = this.all.get(file.path);
    this.all.delete(file.path);
    if (known?.version === version) {
      this.all.set(file.path, known);
      return known.file;
    }
    const mine = { version, file: read(file, ofHelper), letters: 0 };
    this.all.set(file.path, mine);
    const forget = () => this.all.get(file.path) === mine && this.all.delete(file.path);
    mine.file.then((read) => {
      mine.letters = lettersOf(read);
      if (mine.letters > this.most || (passing && this.letters > this.most)) forget();
      for (const path of this.all.keys()) {
        if (this.letters <= this.most) break;
        this.all.delete(path);
      }
    }, forget);
    return mine.file;
  }

  get letters(): number {
    return [...this.all.values()].reduce((n, f) => n + f.letters, 0);
  }
}
export const versionOf = (file: At): string => `${file.bytes}:${file.changedAt}`;

/**
 * What was said in a conversation before another one went on from it: all up to the last row that both have, without those.
 * `known` = the rows of the other one, and these are added to it. With no row in common: all before `began`. `until` = when they parted.
 */
export function rawBefore(file: RawFile, known: Set<string>, began: string): { past: RawRow[]; until: string } {
  const rows = [...file.now, ...file.past].sort((a, b) => a.at - b.at);
  const both = rows.findLast((r) => known.has(r.names[0]!));
  const past = rows.filter((r) => (both === undefined ? (r.time ?? "") < began : r.at < both.at) && !known.has(r.names[0]!));
  for (const r of past) known.add(r.names[0]!);
  return { past, until: both === undefined ? began : (both.time ?? began) };
}

const helpersFolder = (file: Pick<SessionFile, "path">) => join(file.path.replace(/\.jsonl$/, ""), "subagents");
export type HelperFile = At & { id: string };

/** Null = it is not one of this conversation. */
export async function rawHelper(file: Pick<SessionFile, "path">, id: string): Promise<HelperFile | null> {
  if (!/^[\w-]+$/.test(id)) return null;
  const path = join(helpersFolder(file), `agent-${id}.jsonl`);
  const s = await stat(path).catch(() => null);
  return s === null ? null : { id, path, bytes: s.size, changedAt: s.mtimeMs };
}

/** The helpers of a conversation, those that began before `until`. */
export async function rawHelpers(file: Pick<SessionFile, "path">, until: string | null): Promise<(RawHelper & HelperFile)[]> {
  const folder = helpersFolder(file);
  const names = (await readdir(folder).catch(() => [] as string[])).filter((n) => /^agent-[\w-]+\.jsonl$/.test(n));
  const all = await Promise.all(names.map(async (name) => {
    const path = join(folder, name);
    const s = await stat(path).catch(() => null);
    if (s === null) return [];
    const id = name.slice("agent-".length, -".jsonl".length);
    const meta = await readFile(join(folder, `agent-${id}.meta.json`), "utf8").then((t) => JSON.parse(t) as { agentType?: unknown; description?: unknown }, () => null);
    const said = [meta?.agentType, meta?.description].filter((t) => typeof t === "string" && t !== "").join(": ");
    return [{ id, name: said || "Helper", at: s.birthtime.toISOString(), path, bytes: s.size, changedAt: s.mtimeMs }];
  }));
  return all.flat().filter((h) => until === null || h.at <= until).sort((a, b) => a.at.localeCompare(b.at));
}

const entry = (id: string, role: RawEntry["role"], what: string, text: string, at: string | null, bad = false): RawEntry => ({ id, role, what, text, letters: text.length, at, ...(bad ? { bad } : {}) });

function entriesOf(row: Sent, called: Map<string, string>): RawEntry[] {
  const at = row.timestamp ?? null;
  const id = row.uuid!;
  if (row.type === "attachment") {
    // Without it, it is only a note of Claude Code for itself.
    const said = blocksOf(row.rendered).map((b) => textIn(b.content)).filter(Boolean).join("\n\n");
    if (said === "") return [];
    // The user wrote none of them but what came while it worked. To a helper only the main agent writes.
    return [row.isSidechain !== true && queuedPrompt(row) !== null ? entry(id, "user", "You, while it worked", said, at) : entry(id, "system", nameOf(row.attachment?.type ?? ""), said, at)];
  }
  // "<synthetic>": Claude Code said it on the page, Claude never did.
  if ((row.type !== "user" && row.type !== "assistant") || row.message?.model?.startsWith("<")) return [];
  const yours = promptOf(row) !== null;
  return blocksOf(row.message?.content).flatMap((b, i): RawEntry[] => {
    const own = `${id}:${i}`;
    switch (b.type) {
      case "tool_use":
        if (b.id) called.set(b.id, b.name ?? "");
        return [entry(own, "assistant", `Calls ${b.name ?? "a tool"}`, readable(b.input), at)];
      case "tool_result":
        return [entry(own, "tool", `Result of ${called.get(b.tool_use_id ?? "") || "a tool"}`, textIn(b.content), at, b.is_error === true)];
      case "thinking":
      case "redacted_thinking": {
        const thought = (b as { thinking?: unknown }).thinking;
        return [entry(own, "assistant", "Thinks", typeof thought === "string" && thought !== "" ? thought : "(Claude does not show the words of this one.)", at)];
      }
      default:
        return [entry(own, row.type === "assistant" ? "assistant" : "user", row.type === "assistant" ? "Says" : row.isCompactSummary ? "Summary of what came before" : yours ? "You" : "Put in by the app", b.type === "text" ? (b.text ?? "") : `(${b.type === "image" ? "a picture" : (b.type ?? "something else")})`, at)];
    }
  });
}

function textIn(content: unknown): string {
  return blocksOf(content).map((b) => (b.type === "text" ? (b.text ?? "") : `(${b.type === "image" ? "a picture" : (b.type ?? "something else")})`)).join("\n");
}

/** `{"command":"ls\nps"}` with real lines: what a person can read. Nothing is left out. */
export function readable(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value !== "object" || value === null) return JSON.stringify(value) ?? "";
  if (Array.isArray(value)) return JSON.stringify(value, null, 2);
  return Object.entries(value).map(([k, v]) => (typeof v === "string" ? (v.includes("\n") ? `${k}:\n${v}` : `${k}: ${v}`) : `${k}: ${typeof v === "object" ? JSON.stringify(v, null, 2) : String(v)}`)).join("\n");
}
