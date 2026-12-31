import type { ToolPayload } from "../../../shared/protocol.ts";
import { firstPart } from "./artifacts.ts";
import { visible } from "./tools.ts";
import { sourceOf } from "./used.ts";

// What a tool answered, laid out for reading. Only for the page: the agent has the answer as it came, and so does the user
// with one press. What fits no form here is shown as it is.

export interface PlaceLine {
  /** "src/a.ts" and 12, when the line names one. */
  path: string | null;
  line: number | null;
  text: string;
  head?: true;
}
export type Block =
  | { kind: "pictures"; pictures: { src: string; name: string }[] }
  /** Tools an agent got ready. `source` = whose it is. */
  | { kind: "tools"; tools: { name: string; source: string | null; full: string }[] }
  | { kind: "code"; path: string; lines: { n: number; text: string }[] }
  /** `path` = the file all of them are in. */
  | { kind: "file"; path: string; lines: { n: number | null; text: string }[] }
  | { kind: "lines"; lines: PlaceLine[] }
  | { kind: "fields"; rows: Field[] }
  | { kind: "links"; links: { title: string; url: string }[] }
  | { kind: "page"; text: string }
  | { kind: "plain"; text: string };
export interface Field {
  label: string;
  /** Null = only a head for what is under it. */
  value: string | null;
  depth: number;
}

const MOST_ROWS = 400;
const words = (key: string) => {
  const all = visible(key).replace(/([a-z\d])([A-Z])/g, "$1 $2").replace(/[-_]+/g, " ").trim();
  return all === "" ? key : `${all.charAt(0).toUpperCase()}${all.slice(1)}`;
};

/** The names of the tools a search for tools got. Those kept before only say how many there were. */
function toolsIn(input: Record<string, unknown>, output: string): string[] {
  const lines = output.split("\n").filter(Boolean);
  if (lines.length === 0 || !lines.every((l) => l === "[tool_reference]" || /^\w[\w-]*$/.test(l))) return [];
  if (!lines.includes("[tool_reference]")) return lines;
  const asked = /^select:(.+)$/.exec(String(input.query ?? ""))?.[1]?.split(",").map((n) => n.trim()).filter(Boolean) ?? [];
  return asked.length === lines.length ? asked : [];
}
export const toolWords = (full: string): { name: string; source: string | null; full: string } => {
  const source = sourceOf(full);
  const own = words(full.replace(/^mcp__.+?__/, ""));
  return source === null ? { name: own, source: null, full } : source.from === undefined ? { name: source.name, source: null, full } : { name: own, source: source.name, full };
};

function jsonOf(text: string): unknown {
  if (!/^\s*[[{]/.test(text)) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
const isPlain = (v: unknown) => v === null || typeof v !== "object";
const said = (v: unknown) => (v === null || v === "" ? "–" : v === true ? "yes" : v === false ? "no" : visible(String(v)));

/** Null = too much of it to be read as a list. */
export function fieldsOf(value: unknown): Field[] | null {
  const rows: Field[] = [];
  const add = (label: string, v: unknown, depth: number): void => {
    if (rows.length > MOST_ROWS) return;
    if (isPlain(v)) return void rows.push({ label, value: said(v), depth });
    const all: [string, unknown][] = Array.isArray(v) ? v.map((x, i) => [String(i + 1), x]) : Object.entries(v as object).map(([k, x]) => [words(k), x]);
    if (all.length === 0) return void rows.push({ label, value: "–", depth });
    if (Array.isArray(v) && v.every(isPlain)) return void rows.push({ label, value: v.map(said).join(v.some((x) => String(x).length > 40) ? "\n" : ", "), depth });
    rows.push({ label, value: null, depth });
    for (const [k, x] of all) add(k, x, depth + 1);
  };
  if (isPlain(value)) return null;
  const top: [string, unknown][] = Array.isArray(value) ? value.map((x, i) => [String(i + 1), x]) : Object.entries(value as object).map(([k, x]) => [words(k), x]);
  for (const [k, x] of top) add(k, x, 0);
  return rows.length === 0 || rows.length > MOST_ROWS ? null : rows;
}

const PLACE = /^((?:[\w.@()[\]+-]+\/)*[\w.@()[\]+-]+\.\w{1,10}):(\d+)(?:-\d+)?(?=[\s:]|$)[: ]?/;
const NUMBERED = /^\s*(\d+)(?:\t|→)(.*)$/;

/** Lines with their numbers in front are code; the others may name a place. */
function mapBlocks(text: string): Block[] {
  const out: Block[] = [];
  let path = "";
  for (const l of text.split("\n")) {
    const code = NUMBERED.exec(l);
    const last = out.at(-1);
    if (code) {
      const line = { n: Number(code[1]), text: visible(code[2]!) };
      if (last?.kind === "code") last.lines.push(line);
      else out.push({ kind: "code", path, lines: [line] });
      continue;
    }
    const place = PLACE.exec(l);
    if (place) path = place[1]!;
    const line: PlaceLine = place ? { path: place[1]!, line: Number(place[2]), text: visible(l.slice(place[0].length)) } : { path: null, line: null, text: visible(l), ...(/^\S.*:$/.test(l) ? { head: true as const } : {}) };
    if (last?.kind === "lines") last.lines.push(line);
    else out.push({ kind: "lines", lines: [line] });
  }
  return out;
}

/** What a text search found, by file. Null = it has another form. */
function filesIn(text: string): Block[] | null {
  const out: Extract<Block, { kind: "file" }>[] = [];
  const byPath = new Map<string, (typeof out)[number]>();
  const rest: string[] = [];
  let of = "";
  for (const l of text.split("\n")) {
    if (l === "" || l === "--") continue;
    // The lines around one that was found have "-" in place of ":".
    const m = PLACE.exec(l) ?? (of !== "" && l.startsWith(`${of}-`) ? /^(.+?)-(\d+)-/.exec(l) : null);
    const path = m ? (l.startsWith(`${of}-`) && of !== "" ? of : m[1]!) : /^[^\s:]+(?:\/|\.\w{1,10}$)[^:]*$/.test(l) ? l : null;
    if (path === null) {
      rest.push(visible(l));
      continue;
    }
    const n = m ? Number(m[2]) : null;
    of = path;
    let file = byPath.get(path);
    if (!file) (out.push((file = { kind: "file", path, lines: [] })), byPath.set(path, file));
    if (m) file.lines.push({ n, text: visible(l.slice(m[0].length)) });
  }
  if (out.length === 0 || rest.length > 3) return null;
  return [...(rest.length > 0 ? [{ kind: "plain" as const, text: rest.join("\n") }] : []), ...out];
}

/** Written as Markdown by the app itself. */
const PAGES = new Set(["mcp__user__chat_notes", "mcp__user__memory", "mcp__user__way", "mcp__user__connections", "mcp__user__ask", "mcp__user__agree", "WebFetch"]);

type Said = Pick<ToolPayload, "tool" | "input" | "output" | "pictures">;
const PICTURE = "[image]";

/** `id` = the step's: a picture from before they were kept with the chat is asked for by it. */
export function blocksOf(step: Said, failed: boolean, folder: string | null, id = ""): Block[] {
  const { tool, input, output, pictures = [] } = step;
  const lines = output?.split("\n") ?? [];
  const count = tool === "Read" || tool.startsWith("mcp__") || pictures.length > 0 ? lines.filter((l) => l === PICTURE).length : 0;
  if (count === 0) return textBlocks(step, failed, folder);
  const shown = pictures.length > 0 ? pictures.map((p) => ({ src: `/api/attachments/${p.id}`, name: p.name })) : tool === "Read" && output === PICTURE && id !== "" ? [{ src: `/api/step-picture/${id}`, name: String(input.file_path ?? "").split("/").at(-1) || "Picture" }] : [];
  const missing = count - shown.length;
  const rest = lines.filter((l) => l !== PICTURE).join("\n").trim();
  return [
    ...(shown.length > 0 ? [{ kind: "pictures" as const, pictures: shown }] : []),
    ...(missing > 0 ? [{ kind: "plain" as const, text: missing === 1 ? "The agent got a picture here. It was not kept." : `The agent got ${missing} pictures here. They were not kept.` }] : []),
    ...(rest === "" ? [] : textBlocks({ tool, input, output: rest }, failed, folder)),
  ];
}

function textBlocks({ tool, input, output }: Said, failed: boolean, folder: string | null): Block[] {
  if (!output) return [];
  // From the chat's folder on, as in the line of the step.
  const text = folder === null ? output : output.replaceAll(`${folder}/`, "");
  const plain: Block[] = [{ kind: "plain", text: visible(output) }];
  if (failed) return plain;
  if (tool === "ToolSearch") {
    const tools = toolsIn(input, output);
    return tools.length === 0 ? (/^(\[tool_reference\]\n?)+$/.test(output) ? [{ kind: "plain", text: "The tools are ready." }] : plain) : [{ kind: "tools", tools: tools.map(toolWords) }];
  }
  if (tool === "Read") {
    const lines = output.split("\n");
    const code = lines.map((l) => NUMBERED.exec(l));
    const from = code.findIndex((m) => m !== null);
    const to = code.findLastIndex((m) => m !== null);
    if (from < 0 || code.slice(from, to + 1).some((m) => m === null)) return plain;
    const beside = [...lines.slice(0, from), ...lines.slice(to + 1)].join("\n").replace(/<\/?system-reminder>/g, "").trim();
    return [{ kind: "code", path: String(input.file_path ?? ""), lines: code.slice(from, to + 1).map((m) => ({ n: Number(m![1]), text: visible(m![2]!) })) }, ...(beside === "" ? [] : [{ kind: "plain" as const, text: visible(beside) }])];
  }
  if (tool === "Grep" || tool === "Glob") {
    // In one file the lines come without its name.
    const one = typeof input.path === "string" && /\.\w{1,10}$/.test(input.path) ? text.split("\n").map((l) => /^(\d+)[:-](.*)$/.exec(l)) : [];
    if (one.length > 0 && one.every((m) => m !== null)) return [{ kind: "file", path: (input.path as string).replace(folder === null ? "\0" : `${folder}/`, ""), lines: one.map((m) => ({ n: Number(m![1]), text: visible(m![2]!) })) }];
    return filesIn(text) ?? plain;
  }
  if (tool === "mcp__user__code_map") return mapBlocks(text);
  const quoted = /^([^]*?)<quoted>\n([^]*?)\n<\/quoted>\s*([^]*)$/.exec(output);
  if (quoted) {
    const rows = fieldsOf(jsonOf(quoted[2]!));
    if (rows) return [{ kind: "fields", rows }, ...(quoted[3]!.trim() === "" ? [] : [{ kind: "plain" as const, text: visible(quoted[3]!) }])];
  }
  if (tool === "WebSearch") {
    const line = /^Links: (\[.*\])$/m.exec(output);
    const found = line ? jsonOf(line[1]!) : undefined;
    const links = Array.isArray(found) ? found.flatMap((l: { title?: unknown; url?: unknown } | null) => (typeof l?.url === "string" && /^https?:\/\//.test(l.url) ? [{ title: visible(String(l.title ?? l.url)), url: l.url }] : [])) : [];
    if (links.length > 0) return [{ kind: "links", links }, { kind: "page", text: visible(output.replace(line![0], "").replace(/^Web search results for query:.*\n/, "").trim()) }].filter((b) => b.kind !== "page" || b.text !== "") as Block[];
  }
  const rows = fieldsOf(jsonOf(output));
  if (rows) return [{ kind: "fields", rows }];
  return PAGES.has(tool) ? [{ kind: "page", text: visible(output) }] : plain;
}

/** How much of a long one is drawn. */
export interface Room {
  lines: number;
  letters: number;
}
/** At first, and with every press on "Show more". */
export const roomAfter = (presses: number): Room => ({ lines: 200 + 1_000 * presses, letters: 20_000 + 200_000 * presses });

export function textIn(text: string, { lines, letters }: Room): string {
  let at = -1;
  for (let n = 0; n < lines; n++) {
    at = text.indexOf("\n", at + 1);
    if (at === -1) return text.slice(0, letters);
  }
  return text.slice(0, Math.min(at, letters));
}

/** The first of the blocks that have room together. `cut` = there is more. */
export function blocksIn(blocks: readonly Block[], room: Room): { blocks: Block[]; cut: boolean } {
  let { lines, letters } = room;
  let cut = false;
  const out: Block[] = [];
  const some = <T>(rows: readonly T[], size: (row: T) => number): T[] => {
    let n = 0;
    while (n < rows.length && lines > 0 && letters > 0) {
      lines -= 1;
      letters -= size(rows[n]!);
      n += 1;
    }
    if (n < rows.length) cut = true;
    return n === rows.length ? (rows as T[]) : rows.slice(0, n);
  };
  for (const b of blocks) {
    if (lines <= 0 || letters <= 0) return { blocks: out, cut: true };
    switch (b.kind) {
      case "code":
        out.push({ ...b, lines: some(b.lines, (l) => l.text.length) });
        break;
      case "file":
        lines -= 1;
        out.push({ ...b, lines: some(b.lines, (l) => l.text.length) });
        break;
      case "lines":
        out.push({ ...b, lines: some(b.lines, (l) => l.text.length) });
        break;
      case "fields":
        out.push({ ...b, rows: some(b.rows, (r) => r.value?.length ?? 0) });
        break;
      case "links":
        out.push({ ...b, links: some(b.links, () => 80) });
        break;
      case "page":
      case "plain": {
        const text = b.kind === "page" ? firstPart(b.text, letters) || b.text.slice(0, letters) : textIn(b.text, { lines, letters });
        if (text.length < b.text.length) cut = true;
        letters -= text.length;
        out.push({ ...b, text });
        break;
      }
      default:
        out.push(b);
    }
  }
  return { blocks: out, cut };
}
