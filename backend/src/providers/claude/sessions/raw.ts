import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { USER_WRITES } from "../../../runs/userWrites.ts";
import type { SessionFile } from "./files.ts";
import { linesBackwards, parseRow } from "./files.ts";
import { besideOf, NOT_A_ROW, type Found } from "./read.ts";
import { blocksOf, promptOf, type SessionRow } from "./rows.ts";
import type { RawContext, RawEntry, RawHelper } from "../../../../../shared/context.ts";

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

/**
 * `entries` = what Claude has in view now, oldest first: everything since the chat began or was last made shorter.
 * `past` = the rest of the conversation: from before that, and what was taken back.
 */
export async function rawContext(file: Pick<SessionFile, "path" | "bytes">, /** The file of a helper. */ ofHelper = false): Promise<Pick<RawContext, "entries" | "past"> & { /** Every row, also what a copied one was called before. */ ids: Set<string> }> {
  const line: Found[] = [];
  const aside: Found[] = [];
  const before: Found[] = [];
  const ids = new Set<string>();
  let want: string | null = null;
  let prompt: string[] | null = null;
  let tools: Record<string, unknown>[] | null = null;
  for await (const { text, at } of linesBackwards(file.path, file.bytes)) {
    if (NOT_A_ROW.test(text)) continue;
    const done = line.length > 0 && want === null;
    const row = parseRow(text) as Sent | null;
    if (typeof row?.uuid !== "string" || (row.isSidechain === true && !ofHelper)) continue;
    for (const id of namesOf(row)) ids.add(id);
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
  const shown = [...line, ...besideOf(line, aside)];
  const taken = new Set(shown.map(({ row }) => row.uuid));
  const called = new Map<string, string>();
  // First: a call from before may be answered after it.
  const past = inOrder([...before, ...aside].filter(({ row }) => !taken.has(row.uuid) && taken.add(row.uuid))).flatMap((row) => entriesOf(row, called));
  const entries = [
    ...(prompt ?? []).filter((p) => p.trim() !== "" && p !== BOUNDARY).map((text, i) => (text.includes(USER_WRITES) ? entry(`app:${i}`, "system", "What Z7 Code tells it", text, null) : entry(`prompt:${i}`, "system", /^#+ (.+)/m.exec(text.slice(0, 80))?.[1] ?? "General", text, null))),
    ...(tools ?? []).map((t, i) => entry(`tool:${i}`, "system", `Tool ${String(t.name ?? "without a name")}`, [String(t.description ?? ""), readable(t.schema ?? t.input_schema ?? {})].join("\n\n"), null)),
    ...inOrder(shown).flatMap((row) => entriesOf(row, called)),
  ];
  return { entries, past, ids };
}

const inOrder = (some: Found[]) => some.sort((a, b) => a.at - b.at).map(({ row }) => row as Sent);
const namesOf = (row: SessionRow): string[] => [row.uuid, (row as { forkedFrom?: { messageUuid?: unknown } }).forkedFrom?.messageUuid].filter((id) => typeof id === "string");

/**
 * What was said in a conversation before another one went on from it: all up to the last row that both have, without those.
 * `known` = the rows of the other one, and these are added to it. With no row in common: all before `began`. `until` = when they parted.
 */
export async function rawBefore(file: Pick<SessionFile, "path" | "bytes">, known: Set<string>, began: string): Promise<{ past: RawEntry[]; until: string }> {
  const rows: Found[] = [];
  let shared = -1;
  let until = began;
  for await (const { text, at } of linesBackwards(file.path, file.bytes)) {
    if (NOT_A_ROW.test(text)) continue;
    const row = parseRow(text);
    if (typeof row?.uuid !== "string" || row.isSidechain === true) continue;
    if (!known.has(row.uuid)) rows.push({ row, at });
    else if (shared < 0) [shared, until] = [at, row.timestamp ?? began];
  }
  const own = rows.filter(({ row, at }) => (shared < 0 ? (row.timestamp ?? "") < began : at < shared) && !known.has(row.uuid!) && known.add(row.uuid!));
  const called = new Map<string, string>();
  return { past: inOrder(own).flatMap((row) => entriesOf(row, called)), until };
}

/** The helpers of a conversation, those that began before `until`. */
export async function rawHelpers(file: Pick<SessionFile, "path">, until: string | null): Promise<(RawHelper & { path: string; bytes: number })[]> {
  const folder = join(file.path.replace(/\.jsonl$/, ""), "subagents");
  const names = (await readdir(folder).catch(() => [] as string[])).filter((n) => /^agent-[\w-]+\.jsonl$/.test(n));
  const all = await Promise.all(names.map(async (name) => {
    const path = join(folder, name);
    const s = await stat(path).catch(() => null);
    if (s === null) return [];
    const id = name.slice("agent-".length, -".jsonl".length);
    const meta = await readFile(join(folder, `agent-${id}.meta.json`), "utf8").then((t) => JSON.parse(t) as { agentType?: unknown; description?: unknown }, () => null);
    const said = [meta?.agentType, meta?.description].filter((t) => typeof t === "string" && t !== "").join(": ");
    return [{ id, name: said || "Helper", at: s.birthtime.toISOString(), path, bytes: s.size }];
  }));
  return all.flat().filter((h) => until === null || h.at <= until).sort((a, b) => a.at.localeCompare(b.at));
}

const entry = (id: string, role: RawEntry["role"], what: string, text: string, at: string | null, bad = false): RawEntry => ({ id, role, what, text, letters: text.length, at, ...(bad ? { bad } : {}) });

function entriesOf(row: Sent, called: Map<string, string>): RawEntry[] {
  const at = row.timestamp ?? null;
  const id = row.uuid!;
  if (row.type === "attachment") {
    // Without it, it is only a note of Claude Code for itself. The user wrote none of them but what waited for its turn.
    const said = blocksOf(row.rendered).map((b) => textIn(b.content)).filter(Boolean).join("\n\n");
    return said === "" ? [] : [entry(id, row.renderedRole === "user" && row.attachment?.type === "queued_command" ? "user" : "system", nameOf(row.attachment?.type ?? ""), said, at)];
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
