// A text file as bytes and back: in the same encoding and with the same line ends as before.
import { createHash } from "node:crypto";

/** More of a text is only shown, and only its beginning. */
export const MAX_TEXT = 5 * 1024 * 1024;
export const versionOf = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex").slice(0, 24);

/** What the five empty places of the old Western encoding stand for does not matter; they come back as they were. */
const LATIN = new TextDecoder("windows-1252").decode(Uint8Array.from({ length: 256 }, (_, i) => i));
const LATIN_BYTES = new Map([...LATIN].map((c, i) => [c, i]));

export type Encoding = "utf-8" | "utf-8-bom" | "utf-16le" | "utf-16be" | "windows-1252";

/** Null = not text. `cut` = more would follow, so the last letter may be cut in half. */
export function readText(bytes: Uint8Array, cut = false): { text: string; encoding: Encoding } | null {
  const decode = (as: string) => new TextDecoder(as, { fatal: true }).decode(bytes, { stream: cut });
  try {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return { text: decode("utf-16le"), encoding: "utf-16le" };
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return { text: decode("utf-16be"), encoding: "utf-16be" };
  } catch {
    return null;
  }
  if (bytes.includes(0)) return null;
  try {
    return { text: decode("utf-8"), encoding: bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? "utf-8-bom" : "utf-8" };
  } catch {
    return { text: new TextDecoder("windows-1252").decode(bytes), encoding: "windows-1252" };
  }
}

/** A letter the encoding does not have comes back instead of the bytes. */
export function writeText(text: string, encoding: Encoding): Buffer | { letter: string } {
  switch (encoding) {
    case "utf-8":
      return Buffer.from(text, "utf8");
    case "utf-8-bom":
      return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, "utf8")]);
    case "utf-16le":
      return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]);
    case "utf-16be":
      return Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(text, "utf16le").swap16()]);
    case "windows-1252": {
      const out = Buffer.alloc(text.length);
      let at = 0;
      for (const letter of text) {
        const byte = LATIN_BYTES.get(letter);
        if (byte === undefined) return { letter };
        out[at++] = byte;
      }
      return out;
    }
  }
}

const LINE = /([^\r\n]*)(\r\n|\r|\n|$)/g;
/** More pairs than this are not compared one by one. */
const MAX_PAIRS = 16_000_000;

export const plainLines = (text: string) => text.replace(/\r\n?/g, "\n");

/** How most of its lines end. */
export function endsOf(text: string): "lf" | "crlf" {
  const windows = text.split("\r\n").length - 1;
  return windows > text.split("\n").length - 1 - windows ? "crlf" : "lf";
}

/** `text` has "\n" only; its lines get the ends they had in `before`. New lines get the usual one. */
export function withLineEnds(text: string, before: string): string {
  const plain = plainLines(text);
  const old = [...before.matchAll(LINE)].map((m) => ({ line: m[1]!, end: m[2]! }));
  if (old.length > 1 && old.at(-1)!.line === "" && old.at(-2)!.end === "") old.pop();
  const count = new Map<string, number>();
  for (const { end } of old) if (end !== "") count.set(end, (count.get(end) ?? 0) + 1);
  const usual = [...count].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "\n";
  if (count.size <= 1) return usual === "\n" ? plain : plain.replaceAll("\n", usual);

  const now = plain.split("\n");
  const ends = new Array<string>(now.length).fill(usual);
  const match = (i: number, j: number) => {
    ends[i] = old[j]!.end || usual;
  };
  let top = 0;
  while (top < now.length && top < old.length && now[top] === old[top]!.line) match(top, top++);
  let [a, b] = [now.length, old.length];
  while (a > top && b > top && now[a - 1] === old[b - 1]!.line) match(--a, --b);
  for (const [i, j] of pairs(now.slice(top, a), old.slice(top, b).map((o) => o.line))) match(top + i, top + j);
  return now.map((line, i) => (i === now.length - 1 ? line : line + ends[i])).join("");
}

/** The lines both have, in order. */
function pairs(a: readonly string[], b: readonly string[]): [number, number][] {
  if (a.length === 0 || b.length === 0 || a.length * b.length > MAX_PAIRS) return [];
  const width = b.length + 1;
  const best = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) best[i * width + j] = a[i] === b[j] ? best[(i + 1) * width + j + 1]! + 1 : Math.max(best[(i + 1) * width + j]!, best[i * width + j + 1]!);
  const out: [number, number][] = [];
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (a[i] === b[j]) out.push([i++, j++]);
    else if (best[(i + 1) * width + j]! >= best[i * width + j + 1]!) i += 1;
    else j += 1;
  }
  return out;
}
