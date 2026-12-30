import { folderOf, nameOf } from "./tree.ts";

// How a file is shown in Code when it is more than text.

export type Viewer = "sheet" | "pdf" | "markdown" | "html" | "svg" | "word" | "slides" | "notebook" | "archive" | "video" | "audio" | "picture";

const BY_END: Record<Viewer, string> = {
  sheet: "xlsx xlsm xlsb xls xltx ods fods numbers csv tsv",
  pdf: "pdf",
  markdown: "md markdown mdx",
  html: "html htm",
  svg: "svg",
  word: "docx docm dotx",
  slides: "pptx pptm ppsx",
  notebook: "ipynb",
  archive: "zip rar 7z tar tgz tbz tbz2 txz tzst gz bz2 xz zst jar war apk ipa cbz cbr cab iso xpi whl nupkg",
  video: "mp4 m4v mov webm ogv",
  audio: "mp3 m4a aac wav ogg oga opus flac",
  picture: "png jpg jpeg gif webp avif bmp ico",
};
const VIEWERS = new Map(Object.entries(BY_END).flatMap(([v, ends]) => ends.split(" ").map((e) => [e, v as Viewer] as const)));
export const endOf = (path: string) => (nameOf(path).includes(".") ? nameOf(path).split(".").at(-1)!.toLowerCase() : "");

export function viewerOf(path: string): Viewer | null {
  const viewer = VIEWERS.get(endOf(path)) ?? null;
  // One packed file of these two can't be looked into; a packed tar can.
  return viewer === "archive" && /\.(bz2|xz)$/i.test(path) && !/\.(tar|cpio)\.\w+$/i.test(path) ? null : viewer;
}
export const isArchive = (path: string) => viewerOf(path) === "archive";
/** "photos.tar.gz" → "photos": what its own folder is called. */
export const unpackedName = (path: string) => nameOf(path).replace(/(\.(tar|cpio))?\.[a-z0-9]+$/i, "") || "Unpacked";

/** Those that are text as well: which of the two is shown first. Web pages are mostly opened to be changed. */
const FIRST: Partial<Record<Viewer, "view" | "text">> = { sheet: "view", markdown: "view", svg: "view", notebook: "view", html: "text" };
export type Shown = "view" | "text";
/** Can be looked at as text too. */
export const hasText = (viewer: Viewer): boolean => viewer in FIRST;
/** What the user picked last for this kind of file. */
export const firstShown = (viewer: Viewer, storage: Pick<Storage, "getItem"> = localStorage): Shown => {
  const kept = storage.getItem(`code.shown.${viewer}`);
  return kept === "view" || kept === "text" ? kept : (FIRST[viewer] ?? "view");
};
export const keepShown = (viewer: Viewer, shown: Shown, storage: Pick<Storage, "setItem"> = localStorage) => storage.setItem(`code.shown.${viewer}`, shown);

/** Where the bytes of a file are. `entry` = a file in this archive. */
export const rawHref = (threadId: string, path: string, version = "", entry?: string) => `/api/raw-file?${new URLSearchParams({ chat: threadId, path, ...(version === "" ? {} : { v: version }), ...(entry === undefined ? {} : { entry }) }).toString()}`;

/** "../shots/a.png" in docs/guide/start.md → "docs/shots/a.png". Null = it is not in the repo. "/a" = from the top, as on GitHub. */
export function besidePath(file: string, link: string): string | null {
  let to = link.replace(/[?#].*$/, "");
  try {
    to = decodeURIComponent(to);
  } catch {
    // a "%" that is part of the name
  }
  if (to === "" || /^([a-z][a-z0-9+.-]*:|\/\/)/i.test(to)) return null;
  const parts = to.startsWith("/") || folderOf(file) === "" ? [] : folderOf(file).split("/");
  for (const p of to.split("/")) {
    if (p === "" || p === ".") continue;
    if (p !== "..") parts.push(p);
    else if (parts.pop() === undefined) return null;
  }
  return parts.length === 0 ? null : parts.join("/");
}

/** 0 → "A", 26 → "AA". */
export function columnName(n: number): string {
  let name = "";
  for (let i = n + 1; i > 0; i = Math.floor((i - 1) / 26)) name = String.fromCharCode(65 + ((i - 1) % 26)) + name;
  return name;
}

export interface SheetData {
  name: string;
  /** As they are shown in the program they come from. */
  rows: string[][];
  /** By "row:column". */
  formulas: Record<string, string>;
  /** Not all rows are here. */
  cut: number;
}

/** A letter of the table is about so wide. A little more than most, so nothing is cut. */
const LETTER = 7.4;
const LINE = 20;
/** The empty room of a cell, across and down. */
const [PAD_X, PAD_Y] = [18, 5];
/** A row does not get higher than this; what is longer scrolls in its cell. */
const MOST_LINES = 24;
export const ONE_LINE = LINE + PAD_Y;

/** How high each row must be to show all its text in columns this wide. */
export function rowHeights(rows: readonly (readonly string[])[], widths: readonly number[]): number[] {
  const fits = widths.map((w) => Math.max(1, Math.floor((w - PAD_X) / LETTER)));
  return rows.map((row) => {
    let most = 1;
    for (let c = 0; c < row.length && most < MOST_LINES; c++) {
      const text = row[c]!;
      const letters = fits[c]!;
      if (text.length <= letters && !text.includes("\n")) continue;
      let lines = 0;
      // A word that has no room goes to the next line and leaves some empty.
      for (const part of text.split("\n")) lines += part.length <= letters ? 1 : Math.ceil((part.length * 1.12) / letters);
      most = Math.max(most, lines);
    }
    return Math.min(most, MOST_LINES) * LINE + PAD_Y;
  });
}
/** Where each one begins, and at the end where all are over. */
export function startsOf(sizes: readonly number[]): number[] {
  const out = [0];
  for (const s of sizes) out.push(out.at(-1)! + s);
  return out;
}
/** Which one lies at this place. */
export function atPlace(starts: readonly number[], place: number): number {
  let [low, high] = [0, Math.max(0, starts.length - 2)];
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (starts[mid]! <= place) low = mid;
    else high = mid - 1;
  }
  return low;
}
/** As wide as its longest line, up to about half a screen. */
export function fitWidth(rows: readonly (readonly string[])[], column: number): number {
  let most = 4;
  for (const row of rows) for (const part of (row[column] ?? "").split("\n")) most = Math.max(most, part.length);
  return Math.min(900, Math.ceil(most * LETTER) + PAD_X);
}

/** As wide as what is in it, within reason. */
export function columnWidths(rows: readonly (readonly string[])[]): number[] {
  const widths: number[] = [];
  for (const row of rows.slice(0, 300)) row.forEach((cell, i) => (widths[i] = Math.max(widths[i] ?? 0, Math.min(42, Math.max(...(cell ?? "").split("\n", 200).map((l) => l.length))))));
  return Array.from(widths, (n) => Math.max(64, (n ?? 0) * 7.6 + 20));
}

export interface NotebookCell {
  kind: "markdown" | "code" | "raw";
  text: string;
  outputs: ({ kind: "text"; text: string; bad: boolean } | { kind: "picture"; src: string })[];
}
/** Null = it is no notebook. */
export function notebookCells(text: string): { language: string; cells: NotebookCell[] } | null {
  type Raw = { cell_type?: string; source?: unknown; outputs?: { text?: unknown; data?: Record<string, unknown>; traceback?: unknown; output_type?: string }[] };
  let book: { cells?: Raw[]; metadata?: { language_info?: { name?: string } } };
  try {
    book = JSON.parse(text);
  } catch {
    return null;
  }
  if (!Array.isArray(book?.cells)) return null;
  const joined = (v: unknown) => (Array.isArray(v) ? v.join("") : typeof v === "string" ? v : "");
  // The colours of a terminal are signs here.
  const plain = (s: string) => s.replace(/\u001b\[[0-9;]*m/g, "");
  return {
    language: book.metadata?.language_info?.name ?? "python",
    cells: book.cells.map((c) => ({
      kind: c.cell_type === "markdown" ? "markdown" : c.cell_type === "code" ? "code" : "raw",
      text: joined(c.source),
      outputs: (Array.isArray(c.outputs) ? c.outputs : []).flatMap((o): NotebookCell["outputs"] => {
        if (Array.isArray(o.traceback)) return [{ kind: "text", text: plain(o.traceback.join("\n")), bad: true }];
        const type = ["image/png", "image/jpeg", "image/gif"].find((t) => o.data?.[t] !== undefined);
        if (type) return [{ kind: "picture", src: `data:${type};base64,${joined(o.data![type]).replace(/\s/g, "")}` }];
        if (o.data?.["image/svg+xml"] !== undefined) return [{ kind: "picture", src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(joined(o.data["image/svg+xml"]))}` }];
        const words = joined(o.text) || joined(o.data?.["text/plain"]);
        return words === "" ? [] : [{ kind: "text", text: plain(words), bad: false }];
      }),
    })),
  };
}
