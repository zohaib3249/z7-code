import { inflateRawSync } from "node:zlib";
import { AppError } from "../lib/errors.ts";

/** A transcript of a whole day is far below it. */
const MAX_XML = 20 * 1024 * 1024;
const MAX_ENTRIES = 5_000;
const NAME = "word/document.xml";

const broken = () => new AppError("bad_request", "This Word file can't be read. Open it, save it as plain text (.txt), and add that.");
const tooBig = () => new AppError("bad_request", "This Word file is too big to be a transcript. Copy the part you need and paste it here.");

export const isZip = (b: Buffer): boolean => b.length > 22 && b.readUInt32LE(0) === 0x04034b50;

/** The text of a .docx: one line for each paragraph. Only this one file inside it is ever unpacked, into memory, up to a limit. */
export function docxText(file: Buffer): string {
  try {
    return paragraphs(unpack(file).toString("utf8"));
  } catch (err) {
    if (err instanceof AppError) throw err;
    if ((err as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE") throw tooBig();
    throw broken(); // cut off, or not what it says it is
  }
}

function unpack(b: Buffer): Buffer {
  // The list of files is at the end, before a comment of at most 64 KB.
  let end = b.length - 22;
  while (end >= 0 && end >= b.length - 22 - 0xffff && b.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < 0 || b.readUInt32LE(end) !== 0x06054b50) throw broken();
  const count = b.readUInt16LE(end + 10);
  if (count > MAX_ENTRIES) throw tooBig();
  let at = b.readUInt32LE(end + 16);
  for (let i = 0; i < count; i++) {
    if (b.readUInt32LE(at) !== 0x02014b50) throw broken();
    const [flags, method, packed, size] = [b.readUInt16LE(at + 8), b.readUInt16LE(at + 10), b.readUInt32LE(at + 20), b.readUInt32LE(at + 24)];
    const nameLength = b.readUInt16LE(at + 28);
    if (b.toString("utf8", at + 46, at + 46 + nameLength) !== NAME) {
      at += 46 + nameLength + b.readUInt16LE(at + 30) + b.readUInt16LE(at + 32);
      continue;
    }
    if (flags & 1) throw new AppError("bad_request", "This Word file has a password. Save it without one and add it again.");
    if (size > MAX_XML) throw tooBig();
    const head = b.readUInt32LE(at + 42);
    if (b.readUInt32LE(head) !== 0x04034b50) throw broken();
    const start = head + 30 + b.readUInt16LE(head + 26) + b.readUInt16LE(head + 28);
    const data = b.subarray(start, start + packed);
    if (method === 0) return data;
    if (method !== 8) throw broken();
    // The size it claims can be a lie; this limit is the real one.
    return inflateRawSync(data, { maxOutputLength: MAX_XML });
  }
  throw new AppError("bad_request", "This is not a Word file. Add a .docx, .txt, .vtt, .srt or .md file, or paste the text.");
}

function paragraphs(xml: string): string {
  let out = "";
  for (const [all, text, space] of xml.matchAll(/<w:t(?:\s[^<>]*)?>([^<]*)<\/w:t>|<w:(tab|br|cr)\b[^<>]*>|<\/w:p>/g)) {
    if (text !== undefined) out += entities(text);
    else out += space === "tab" ? "\t" : all.startsWith("</") || space !== undefined ? "\n" : "";
  }
  return out;
}

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
export const entities = (text: string): string =>
  text.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z]{2,6}));/gi, (all, hex?: string, dec?: string, name?: string) => {
    if (name !== undefined) return NAMED[name.toLowerCase()] ?? all;
    const code = hex === undefined ? Number(dec) : Number.parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
