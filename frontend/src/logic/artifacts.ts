import type { ArtifactFile, ArtifactKind, ArtifactMore, ArtifactRow } from "../../../shared/protocol.ts";
import { HREF } from "./route.ts";

export const KIND: Record<ArtifactKind, { words: string; many: string; ending: string }> = {
  component: { words: "Page", many: "Pages", ending: "jsx" },
  page: { words: "HTML page", many: "HTML pages", ending: "html" },
  document: { words: "Document", many: "Documents", ending: "md" },
  diagram: { words: "Diagram", many: "Diagrams", ending: "mmd" },
  picture: { words: "Picture", many: "Pictures", ending: "svg" },
  table: { words: "Table", many: "Tables", ending: "csv" },
  code: { words: "Code", many: "Code", ending: "txt" },
};
export const KINDS = Object.keys(KIND) as ArtifactKind[];

const ENDINGS: Record<string, string> = { python: "py", javascript: "js", typescript: "ts", ruby: "rb", rust: "rs", shell: "sh", bash: "sh", zsh: "sh", golang: "go", kotlin: "kt", markdown: "md", csharp: "cs", "c#": "cs", "c++": "cpp", yaml: "yaml", terraform: "tf", text: "txt" };
export const endingOf = ({ kind, language }: Pick<ArtifactRow, "kind" | "language">): string => {
  if (kind !== "code" || language === null) return KIND[kind].ending;
  const l = language.toLowerCase();
  return ENDINGS[l] ?? (/^[a-z\d]{1,8}$/.test(l) ? l : "txt");
};
/** "Sales by month" → "sales-by-month.html" */
export const fileNameOf = (a: Pick<ArtifactRow, "kind" | "language" | "title">, ending = endingOf(a)): string =>
  `${
    a.title
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "artifact"
  }.${ending}`;

export const artifactHref = (id: string, { full = false, version = null }: { full?: boolean; version?: number | null } = {}): string => {
  const q = new URLSearchParams({ ...(version === null ? {} : { version: String(version) }), ...(full ? { full: "1" } : {}) });
  return `${HREF.artifacts}/${encodeURIComponent(id)}${q.size === 0 ? "" : `?${q}`}`;
};

// ---------- in the chat ----------

const TOOL = /^mcp__Artifacts__(create|update)$/;
const ID = /[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/;
/** Which artifact a call made or changed. Null = the call is about something else, or went wrong. */
export function madeBy(tool: string, input: Record<string, unknown>, output: string | null, status: string): { id: string | null; title: string } | null {
  if (!TOOL.test(tool) || status === "failed" || status === "cancelled") return null;
  const title = typeof input.title === "string" ? input.title : "";
  const known = typeof input.id === "string" ? input.id.trim() : null;
  // What the tool said, never what stands in the artifact.
  const id = known ?? ID.exec(output ?? "")?.[0] ?? null;
  return id === null && status === "completed" ? null : { id, title };
}

// ---------- while it is written ----------

export interface Grown {
  turn: number;
  text: string;
}
export const grown = (have: Grown, { turn, from, text }: ArtifactMore): Grown => ({ turn, text: from === 0 ? text : have.text.slice(0, from) + text });

/** The end of a long Markdown text, from the start of a paragraph on. A code block that began before goes on as one. */
export function lastPart(text: string, most: number): string {
  if (text.length <= most) return text;
  const gap = text.indexOf("\n\n", text.length - most);
  const at = gap === -1 ? text.length - most : gap + 2;
  const inCode = (text.slice(0, at).match(/^```/gm)?.length ?? 0) % 2 === 1;
  return `${inCode ? "```\n" : ""}${text.slice(at)}`;
}

// ---------- tables ----------

/** CSV as programs write it: quotes, commas and line ends inside quotes. */
export function readCsv(text: string): string[][] {
  const first = /^[^\r\n]*/.exec(text)![0];
  const count = (c: string) => first.split(c).length;
  const cut = [",", ";", "\t"].reduce((best, c) => (count(c) > count(best) ? c : best));
  const rows: string[][] = [];
  let row: string[] = [];
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const end = () => {
    if (row.length > 1 || row[0] !== "") rows.push(row);
    row = [];
  };
  while (i <= text.length) {
    let cell = "";
    if (text[i] === '"') {
      i += 1;
      for (;;) {
        const close = text.indexOf('"', i);
        if (close === -1) {
          cell += text.slice(i);
          i = text.length;
          break;
        }
        cell += text.slice(i, close);
        i = close + 1;
        if (text[i] !== '"') break;
        cell += '"';
        i += 1;
      }
    }
    const from = i;
    while (i < text.length && text[i] !== cut && text[i] !== "\n" && text[i] !== "\r") i += 1;
    row.push(cell + text.slice(from, i));
    if (text[i] === cut) {
      i += 1;
      continue;
    }
    end();
    if (i >= text.length) break;
    i += text[i] === "\r" && text[i + 1] === "\n" ? 2 : 1;
  }
  return rows;
}

/** "1,234.50", "$12", "12 %" → a number to sort by. */
export function numberIn(cell: string): number | null {
  const plain = cell.trim().replace(/^[$€£¥]\s?|\s?[%$€£¥]$/g, "").replace(/(?<=\d)[, _ ](?=\d{3}(?!\d))/g, "");
  return plain !== "" && /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(plain) ? Number(plain) : null;
}
export interface Sort {
  column: number;
  down: boolean;
}
const LETTERS = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
/** Rows by their number in the text, so the same row stays the same row. Empty cells are always last. */
export function tableRows(rows: readonly string[][], search: string, sort: Sort | null): number[] {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const all = rows.map((_, i) => i).filter((i) => words.length === 0 || words.every((w) => rows[i]!.some((c) => c.toLowerCase().includes(w))));
  if (!sort) return all;
  const cell = (i: number) => (rows[i]![sort.column] ?? "").trim();
  const filled = all.filter((i) => cell(i) !== "");
  const numbers = new Map(filled.map((i) => [i, numberIn(cell(i))]));
  const isNumber = filled.every((i) => numbers.get(i) !== null);
  filled.sort((a, b) => (isNumber ? numbers.get(a)! - numbers.get(b)! : LETTERS.compare(cell(a), cell(b))) || a - b);
  if (sort.down) filled.reverse();
  return [...filled, ...all.filter((i) => cell(i) === "")];
}

// ---------- pages ----------

export type Held = ArtifactFile & { data: string };
/** `files/logo.png` in a page becomes the picture itself: inside the frame nothing can be loaded. */
export function withFiles(html: string, files: readonly Held[]): string {
  let out = html;
  for (const f of files) {
    const name = f.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const inAddress = encodeURI(f.name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(`(["'(=]\\s*)(?:\\./)?files/(?:${name}|${inAddress})(?=\\s*["')\\s>])`, "g"), (_, before: string) => `${before}data:${f.type};base64,${f.data}`);
  }
  return out;
}

/** The part of a component a clicked place comes from, in words and with its code, for Claude. */
export function placeIn(code: string, line: number): { what: string; text: string } | null {
  const lines = code.split("\n");
  if (line < 1 || line > lines.length) return null;
  const name = lines
    .slice(0, line)
    .map((l) => /^\s*(?:export\s+)?(?:default\s+)?(?:function\s+|const\s+(?=[A-Z]\w*\s*=))([A-Z]\w*)/.exec(l)?.[1])
    .findLast((n) => n !== undefined);
  const from = Math.max(1, line - 2);
  return { what: `${name ? `in ${name}, ` : ""}line ${line}`, text: `Lines ${from} to ${Math.min(lines.length, line + 6)} of its code:\n${lines.slice(from - 1, line + 6).map((l) => l.slice(0, 300)).join("\n")}` };
}

/** The browser counts lines from the start of a script. Null = there are several scripts, so nobody knows which one. */
export function lineIn(html: string, line: number | null): number | null {
  const scripts = [...html.matchAll(/<script\b(?![^>]*\ssrc\s*=)[^>]*>/gi)];
  return line === null || scripts.length !== 1 ? null : html.slice(0, scripts[0]!.index).split("\n").length + line - 1;
}

/** "crash" = it never came to be shown. */
export type WrongKind = "script" | "crash" | "load" | "blocked";
/** What a page inside the closed frame says. It can say anything, so all of it is looked at before it is used. */
export type FromInside =
  | { what: "pong"; n: number }
  | { what: "shown" | "unmarked" }
  | { what: "error"; kind: WrongKind; text: string; line: number | null }
  | { what: "link"; url: string }
  | { what: "say"; text: string }
  | { what: "keep"; kept: Record<string, string> }
  | { what: "spot"; name: string; text: string; line: number | null }
  | { what: "picture"; id: number; data: string | null; why: string }
  | { what: "drawn"; id: number; data: string | null; width: number; height: number; why: string };
export function readInside(given: unknown): FromInside | null {
  if (typeof given !== "object" || given === null) return null;
  const m = given as Record<string, unknown>;
  const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
  const number = (v: unknown, max: number) => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= max ? v : 0);
  switch (m.what) {
    case "pong":
      return { what: "pong", n: number(m.n, 1e9) };
    case "shown":
    case "unmarked":
      return { what: m.what };
    case "error":
      return { what: "error", kind: m.kind === "load" || m.kind === "blocked" || m.kind === "crash" ? m.kind : "script", text: text(m.text, 500), line: number(m.line, 1e7) || null };
    case "link": {
      const url = text(m.url, 2000);
      return /^(https?:\/\/|mailto:)/i.test(url) && URL.canParse(url) ? { what: "link", url: new URL(url).href } : null;
    }
    case "say":
      return text(m.text, 8001).trim() === "" ? null : { what: "say", text: text(m.text, 8001) };
    case "keep": {
      const all = typeof m.kept === "object" && m.kept !== null ? Object.entries(m.kept) : [];
      return all.length <= 1_000 ? { what: "keep", kept: Object.fromEntries(all.filter((e): e is [string, string] => typeof e[1] === "string")) } : null;
    }
    case "spot":
      return { what: "spot", name: text(m.name, 150) || "this place", text: text(m.text, 3000), line: number(m.line, 1e7) || null };
    case "picture":
      return { what: "picture", id: number(m.id, 1e9), data: typeof m.data === "string" && /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(m.data) ? m.data : null, why: text(m.why, 300) };
    case "drawn":
      return { what: "drawn", id: number(m.id, 1e9), data: typeof m.data === "string" && (m.data.startsWith("<svg") || m.data.startsWith("data:image/png;base64,")) ? m.data : null, width: number(m.width, 100_000), height: number(m.height, 100_000), why: text(m.why, 600) };
    default:
      return null;
  }
}

/** An SVG as an address for a picture. As a picture none of its scripts can run and nothing it names is loaded. */
export function svgAddress(svg: string): string {
  const full = /<svg[^>]*\sxmlns\s*=/i.test(svg) ? svg : svg.replace(/<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(full)}`;
}

/** A flow that runs from left to right, turned to run down. Null when it is none. */
export function turned(diagram: string): string | null {
  const down = diagram.replace(/^((?:\s*%%[^\n]*\n|---\n[\s\S]*?\n---\n|\s)*(?:flowchart|graph)[ \t]+)(?:LR|RL)\b/, "$1TB");
  return down === diagram ? null : down;
}
/** Letters in a diagram are 14 high; made smaller than this they can't be read, so then it scrolls. */
export const SMALLEST = 0.86;

/** `text` up to about `max` letters, ending where a part of the document ends. */
export function firstPart(text: string, max: number): string {
  if (text.length <= max) return text;
  const at = text.lastIndexOf("\n\n", max);
  const part = text.slice(0, at > max / 2 ? at : max);
  // Not in the middle of a block of code.
  return (part.match(/^```/gm)?.length ?? 0) % 2 === 1 ? part.slice(0, part.lastIndexOf("```")) : part;
}

// ---------- all of them ----------

export interface Filter {
  search: string;
  repo: string | null;
  chat: string | null;
  kind: ArtifactKind | null;
}
export const filtered = (all: readonly ArtifactRow[], { search, repo, chat, kind }: Filter): ArtifactRow[] => {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  return all.filter((a) => (repo === null || a.repo === repo) && (chat === null || a.threadId === chat) && (kind === null || a.kind === kind) && words.every((w) => `${a.title} ${a.repo ?? ""} ${a.chat ?? ""} ${KIND[a.kind].words} ${a.start}`.toLowerCase().includes(w)));
};
/** When a deleted one goes away for good. */
export const goneOn = (deletedAt: string): string => new Date(Date.parse(deletedAt) + 30 * 24 * 3600_000).toLocaleDateString("en-GB", { day: "numeric", month: "long" });

export const sizeText = (bytes: number): string => (bytes < 1000 ? `${bytes} bytes` : bytes < 1_000_000 ? `${Math.round(bytes / 1000)} KB` : bytes < 1_000_000_000 ? `${(bytes / 1_000_000).toFixed(1)} MB` : `${(bytes / 1_000_000_000).toFixed(1)} GB`);
