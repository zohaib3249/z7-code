import type { MeetingLine } from "../../../shared/meeting.ts";
import { AppError } from "../lib/errors.ts";
import { docxText, entities, isZip } from "./docx.ts";

export interface Meeting {
  title: string;
  /** When it began. Null = the text does not say. */
  at: string | null;
  people: string[];
  lines: MeetingLine[];
}

/** Longer talk of one person is several lines, each with its own time. */
const MAX_LINE = 900;
const MAX_LETTERS = 2_000_000;
const TIME = String.raw`(?:\d{1,2}:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?`;
const ONLY_TIME = new RegExp(String.raw`^[\[(]?(${TIME})[\])]?$`);
/** "[00:01:10] Ann: Hello", "Ann: Hello", "00:01:10 Ann: Hello" */
const SAID = new RegExp(String.raw`^(?:[\[(]?(${TIME})[\])]?\s*[-–]?\s*)?([\p{L}][^:\n]{0,60}?)\s*(?:[\[(](${TIME})[\])])?:\s+(\S.*)$`, "u");
/** A name and a time above what was said: "Ann Lee  0:05", "Ann Lee (00:05)" */
const ABOVE = new RegExp(String.raw`^([\p{L}][^:\n]{0,60}?)[\s,]+[\[(]?(${TIME})[\])]?$`, "u");
const HEADING = /^\W*(?:transcript|transkript|transcription|transcripción|transcrição|trascrizione)\W*$/iu;
const FURNITURE = [/^this editable transcript was computer generated/i, /^(?:meeting|transcription) ended (?:after|at) /i, /^\W*notes$/iu, /^(?:invited|attachments|meeting records)\b/i, /^you should review gemini'?s notes/i, /^please provide feedback/i, /^get tips and learn how gemini/i];

const toSeconds = (time: string) => Math.floor(time.replace(",", ".").split(":").reduce((sum, p) => sum * 60 + Number(p), 0));

/** Any saved or pasted transcript. `name` = of the file, "" for pasted text. */
export function readMeeting(name: string, file: Buffer | string): Meeting {
  const text = (typeof file === "string" ? file : isZip(file) ? docxText(file) : plain(file)).replace(/\r\n?/g, "\n").replace(/[​‎‏﻿]/g, "").replace(/ /g, " ");
  if (text.length > MAX_LETTERS) throw new AppError("bad_request", "This is longer than any meeting. Copy the part you need and paste it here.");
  if (text.trim() === "") throw new AppError("bad_request", "There is no text in it. Add the transcript of the meeting.");
  const cues = /^\s*WEBVTT/.test(text) || /^\s*(?:\d+\n)?(?:\d{1,2}:)?\d{1,2}:\d{2}[.,]\d{3}\s+-->/.test(text);
  const named = ofName(name);
  const read = cues ? { lines: ofCues(text), title: null, at: null, people: [] } : ofDocument(text, named.title);
  const lines = together(read.lines);
  if (lines.length === 0) throw new AppError("bad_request", "Nothing that was said could be found in it. Add the transcript of the meeting, or paste its text.");
  const people = [...new Set([...read.people, ...lines.flatMap((l) => l.who ?? [])])];
  return { title: (named.title || read.title || "Meeting").slice(0, 200), at: named.at ?? read.at, people, lines };
}

function plain(b: Buffer): string {
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder("utf-16le").decode(b);
  try {
    if (!b.includes(0)) return new TextDecoder("utf-8", { fatal: true }).decode(b);
  } catch {
    // said below
  }
  throw new AppError("bad_request", "This file is not a transcript the app can read. Add a .docx, .txt, .vtt, .srt or .md file, or paste the text.");
}

/** Subtitles: a time, then who and what. */
function ofCues(text: string): MeetingLine[] {
  const out: MeetingLine[] = [];
  for (const block of text.split(/\n[ \t]*\n/)) {
    const rows = block.split("\n");
    const at = rows.findIndex((r) => r.includes("-->"));
    if (at < 0) continue; // the head, a note or a style
    const t = new RegExp(TIME).exec(rows[at]!)?.[0];
    let who: string | null = null;
    for (const row of rows.slice(at + 1)) {
      who = /<v(?:\.[^\s<>]*)?\s+([^<>]+)>/.exec(row)?.[1]?.trim() ?? who;
      const said = entities(row.replace(/<[^<>]*>/g, "")).trim();
      const named: RegExpExecArray | null = who === null ? /^([\p{L}][^:\n]{0,60}):\s+(\S.*)$/u.exec(said) : null;
      if (named) who = named[1]!.trim();
      const words = named ? named[2]! : said;
      if (words !== "") out.push({ t: t === undefined ? null : toSeconds(t), who: who === null ? null : entities(who), text: words });
    }
  }
  return out;
}

/** A saved Google Doc, or text that looks a little like one. */
function ofDocument(text: string, known: string): { lines: MeetingLine[]; title: string | null; at: string | null; people: string[] } {
  const rows = text.split("\n").map((r) => r.replace(/^#{1,6}\s+/, "").replace(/\*\*|__/g, "").replace(/\s+/g, " ").trim()).filter(Boolean);
  const heading = rows.findLastIndex((r) => HEADING.test(r));
  const head = heading < 0 ? [] : rows.slice(0, heading);
  const body = rows.slice(heading + 1);
  let [title, at]: [string | null, string | null] = [null, null];
  const people: string[] = [];
  const notes: MeetingLine[] = [];
  const isHead = (row: string) => {
    if (FURNITURE.some((f) => f.test(row))) return true;
    const named = ofName(row);
    const day = /^\p{L}{3,9}\.? \d{1,2}, \d{4}$/u.test(row) ? new Date(row) : null;
    if (day && !Number.isNaN(day.getTime())) {
      at ??= day.toISOString();
      return true;
    }
    if ((named.at !== null && row.length < 120) || named.isTranscript) {
      at = named.at ?? at;
      title ??= named.title || null;
      return true;
    }
    return row === title || row === known;
  };
  for (let i = 0; i < head.length; i++) {
    const row = head[i]!;
    if (/^attendees:?$/i.test(row)) people.push(...(head[++i] ?? "").split(/,\s*/).filter(Boolean));
    else if (/^attendees:\s/i.test(row)) people.push(...row.replace(/^attendees:\s*/i, "").split(/,\s*/).filter(Boolean));
    else if (!isHead(row)) notes.push({ t: null, who: null, text: row });
  }
  // A colon alone makes no speaker: "Next: we ship". One that is named as attendee, talks twice or has a time is one.
  const counts = new Map<string, number>();
  for (const row of body) {
    const m = SAID.exec(row);
    if (m && looksLikeName(m[2]!)) counts.set(m[2]!, (counts.get(m[2]!) ?? 0) + (m[1] ?? m[3] ? 2 : 1));
  }
  const above = body.filter((row) => ABOVE.test(row));
  const isAbove = (who: string) => looksLikeName(who) && (people.includes(who) || (above.length > 1 && /^\p{Lu}\S*(?: \p{Lu}\S*)*$/u.test(who)));
  const some = [...counts].some(([who, n]) => n > 1 || people.includes(who));
  const isPerson = (who: string) => people.includes(who) || (counts.get(who) ?? 0) > 1 || ((some || heading >= 0) && counts.has(who) && /^\p{Lu}\S*(?: \p{Lu}\S*)+$/u.test(who));
  const lines: MeetingLine[] = [];
  let t: number | null = null;
  let who: string | null = null;
  for (const [i, row] of body.entries()) {
    const time = ONLY_TIME.exec(row);
    if (time) {
      t = toSeconds(time[1]!);
      continue;
    }
    const m = SAID.exec(row);
    if (m && looksLikeName(m[2]!) && isPerson(m[2]!)) {
      const own = m[1] ?? m[3];
      if (own !== undefined) t = toSeconds(own);
      who = m[2]!;
      lines.push({ t, who, text: m[4]! });
      continue;
    }
    const over = ABOVE.exec(row);
    if (over && isAbove(over[1]!)) {
      who = over[1]!;
      t = toSeconds(over[2]!);
      continue;
    }
    // Before anybody spoke it may still be the head.
    if (FURNITURE.some((f) => f.test(row)) || (who === null && i < 5 && isHead(row))) continue;
    lines.push({ t, who, text: row });
  }
  return { lines: [...notes, ...lines], title, at, people };
}

const looksLikeName = (who: string) => who.split(" ").length <= 5 && !/[.!?;"“”/\\] /.test(who.replace(/^(?:Dr|Mr|Mrs|Ms|Prof)\. /, ""));

/** What one person says in one go is one line, until it gets long. */
function together(lines: readonly MeetingLine[]): MeetingLine[] {
  const out: MeetingLine[] = [];
  for (const l of lines) {
    const last = out.at(-1);
    if (last && l.who !== null && last.who === l.who && last.text.length + l.text.length < MAX_LINE) last.text += ` ${l.text}`;
    else out.push({ ...l });
  }
  return out;
}

/** "Weekly sync (2026-12-22 at 15:00 GMT+1) - Transcript.docx", "Weekly sync - 2026_12_22 15_00 CET - Notes by Gemini" */
export function ofName(name: string): { title: string; at: string | null; isTranscript: boolean } {
  const bare = name.replace(/\.(docx|txt|vtt|srt|md)$/i, "").replace(/\s*\(\d{1,2}\)$/, "").trim();
  const cut = bare.replace(/\s*[-–—]\s*(?:transcript|transkript|notes by gemini|notizen von gemini)$/iu, "");
  const isTranscript = cut !== bare;
  const m = /[\s([–—-]*(\d{4})[-/_:](\d{2})[-/_:](\d{2})(?:[\s_T]+(?:at\s+)?(\d{1,2})[:_.](\d{2})(?:\s*(?:(?:GMT|UTC)([+\-−]\d{1,2})?(?::?(\d{2}))?|[A-Z]{2,5}))?)?[\s)\]]*/.exec(cut);
  if (!m) return { title: cut, at: null, isTranscript };
  const [all, year, month, day, hour, minute, zone, zoneMinutes] = m;
  const world = /GMT|UTC/.test(all);
  const offset = !world ? "" : zone === undefined ? "Z" : `${zone.replace("−", "-").replace(/^([+-])(\d)$/, "$10$2")}:${zoneMinutes ?? "00"}`;
  // Another zone is only a name; then it is read as the time here.
  const at = new Date(`${year}-${month}-${day}T${(hour ?? "12").padStart(2, "0")}:${minute ?? "00"}:00${hour === undefined ? "" : offset}`);
  const title = `${cut.slice(0, m.index)} ${cut.slice(m.index + all.length)}`.replace(/\s+/g, " ").replace(/^[\s–—-]+|[\s–—-]+$/g, "");
  return Number.isNaN(at.getTime()) ? { title: cut, at: null, isTranscript } : { title, at: at.toISOString(), isTranscript };
}
