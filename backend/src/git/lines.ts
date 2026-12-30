// The lines of one changed file, byte for byte, and what a file looks like when only some of them count.
import { createHash } from "node:crypto";
import type { ReviewLine } from "../../../shared/work.ts";
import { readText } from "../workspace/textFile.ts";

/** A line as it is in the file, its end included; one letter for each byte. */
export interface Op {
  kind: "same" | "add" | "del";
  raw: string;
}

const AROUND = 3;
const SHOWN_LINES = 3000;
const LONG_LINE = 2000;
/** One line of a patch as the page shows it. */
export const cutLine = (text: string): string => (text.length >= LONG_LINE ? `${text.slice(0, LONG_LINE - 1)}…` : text.replace(/\r$/, ""));

/** From a patch that shows the whole file (latin1). Null = it doesn't. */
export function opsOf(patch: string): Op[] | null {
  const rows = patch.split("\n");
  rows.pop();
  const start = rows.findIndex((r) => r.startsWith("@@ "));
  if (start < 0) return [];
  if (!/^@@ -[01](,\d+)? \+[01](,\d+)? @@/.test(rows[start]!)) return null;
  const ops: Op[] = [];
  for (const row of rows.slice(start + 1)) {
    const kind = row[0] === "+" ? "add" : row[0] === "-" ? "del" : row[0] === " " ? "same" : null;
    if (kind !== null) ops.push({ kind, raw: `${row.slice(1)}\n` });
    else if (row[0] === "\\" && ops.length > 0) ops.at(-1)!.raw = ops.at(-1)!.raw.slice(0, -1);
    else return null;
  }
  return ops;
}

export const sideText = (ops: readonly Op[], side: "old" | "new"): string => ops.filter((o) => o.kind !== (side === "old" ? "add" : "del")).map((o) => o.raw).join("");

/** How git names a file with this in it. */
export const blobName = (bytes: Buffer, like: string): string => createHash(like.length === 64 ? "sha256" : "sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");

/** Runs of changed lines with nothing between them, by the numbers of their lines. */
function blocksOf(ops: readonly Op[]): number[][] {
  const out: number[][] = [];
  ops.forEach((o, i) => {
    if (o.kind === "same") return;
    if (i > 0 && ops[i - 1]!.kind !== "same") out.at(-1)!.push(i);
    else out.push([i]);
  });
  return out;
}
/** An old line next to the new one in its place. */
function paired(ops: readonly Op[], block: readonly number[]): [number | undefined, number | undefined][] {
  const [dels, adds] = (["del", "add"] as const).map((kind) => block.filter((i) => ops[i]!.kind === kind)) as [number[], number[]];
  return Array.from({ length: Math.max(dels.length, adds.length) }, (_, i) => [dels[i], adds[i]]);
}

/**
 * The lines that stay, by number. "forward" = the old text with only the picked changes made; "back" = the new text with only
 * the picked ones undone. A new line stands beside the old one it replaces, so half a block still reads in order.
 */
export function pick(ops: readonly Op[], picked: ReadonlySet<number>, way: "forward" | "back"): number[] {
  const stays = (i: number) => (ops[i]!.kind === "add") === (way === "forward" ? picked.has(i) : !picked.has(i));
  const out: number[] = [];
  const blocks = blocksOf(ops);
  let next = 0;
  for (let i = 0; i < ops.length; i++) {
    if (ops[i]!.kind === "same") {
      out.push(i);
      continue;
    }
    const block = blocks[next++]!;
    for (const pair of paired(ops, block)) for (const at of pair) if (at !== undefined && stays(at)) out.push(at);
    i = block.at(-1)!;
  }
  return out;
}

/** Only the last line may have no end. */
export function joined(lines: readonly string[]): string {
  const end = lines.find((l) => l.endsWith("\n"))?.endsWith("\r\n") ? "\r\n" : "\n";
  return lines.map((l, i) => (i < lines.length - 1 && !l.endsWith("\n") ? l + end : l)).join("");
}

/**
 * The lines of the file on disk, by the number of the line git has for each. Git may keep other line ends than the file has;
 * lines that come back get those of the file. Null = a program changes the file on its way into git, so they can't be told apart.
 */
export function onDisk(ops: readonly Op[], disk: string): ((at: number) => string) | null {
  const lines = disk === "" ? [] : disk.split(/(?<=\n)/);
  const mine = new Map<number, string>();
  let turned = false;
  let n = 0;
  for (const [i, o] of ops.entries()) {
    if (o.kind === "del") continue;
    const line = lines[n++];
    if (line !== o.raw) {
      if (line !== o.raw.replace(/\n$/, "\r\n")) return null;
      turned = true;
    }
    mine.set(i, line);
  }
  if (n !== lines.length) return null;
  return (at) => mine.get(at) ?? (turned ? ops[at]!.raw.replace(/\r?\n$/, "\r\n") : ops[at]!.raw);
}

const words = (raw: string) => raw.replace(/\r?\n$/, "");
function shownText(raw: string): string {
  const plain = words(raw).slice(0, LONG_LINE);
  const text = readText(Buffer.from(plain, "latin1"))?.text ?? plain;
  return raw.length > LONG_LINE + 2 ? `${text}…` : text;
}

/** What the page shows: the changes with a few lines around them, or with all. */
export function shownLines(ops: readonly Op[], whole = false): { lines: ReviewLine[]; more: number; blocks: number } {
  const blocks = blocksOf(ops);
  const blockAt = new Map(blocks.flatMap((b, n) => b.map((i) => [i, n] as const)));
  const near = new Set<number>();
  for (const b of blocks) for (let i = Math.max(0, b[0]! - AROUND); i <= Math.min(ops.length - 1, b.at(-1)! + AROUND); i++) near.add(i);
  const ends = new Map<number, ReviewLine["end"]>();
  for (const b of blocks)
    for (const [a, z] of paired(ops, b))
      if (a !== undefined && z !== undefined && words(ops[a]!.raw) === words(ops[z]!.raw)) for (const i of [a, z]) ends.set(i, !ops[i]!.raw.endsWith("\n") ? "none" : ops[i]!.raw.endsWith("\r\n") ? "crlf" : "lf");
  const lines: ReviewLine[] = [];
  let [old, now, more, last] = [1, 1, 0, -1];
  for (const [i, o] of ops.entries()) {
    const [a, b] = [o.kind === "add" ? null : old++, o.kind === "del" ? null : now++];
    if (!whole && !near.has(i)) continue;
    if (!whole && lines.length >= SHOWN_LINES) {
      more += 1;
      continue;
    }
    if (i > last + 1) lines.push({ kind: "gap", old: null, now: null, text: "", at: -1, block: null });
    last = i;
    const end = ends.get(i);
    lines.push({ kind: o.kind, old: a, now: b, text: shownText(o.raw), at: i, block: blockAt.get(i) ?? null, ...(end === undefined ? {} : { end }) });
  }
  return { lines, more, blocks: blocks.length };
}
