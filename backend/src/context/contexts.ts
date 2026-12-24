import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { linesText, partOf, partWords, type MeetingLine } from "../../../shared/meeting.ts";
import type { Attachment } from "../../../shared/work.ts";
import type { Attachments } from "../chats/attachments.ts";
import type { Job } from "../jobs/types.ts";
import type { Jobs } from "../jobs/jobs.ts";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import { summarize } from "./ask.ts";
import type { Meeting } from "./meeting.ts";
import type { ContextKind, ContextPick, ContextRow, ContextView } from "./types.ts";

/** Looked at but never added. */
const UNUSED_MS = 24 * 60 * 60_000;
const MANY = 500;

interface Row {
  id: string;
  key: string;
  kind: ContextKind;
  title: string;
  place: string;
  at: string | null;
  people_json: string;
  link: string | null;
  text: string;
  lines_json: string | null;
  note: string | null;
  summary: string | null;
  size: number;
  added_at: string | null;
  created_at: string;
}

export interface SlackText {
  /** The same thread or stretch read again takes the place of the old text. */
  key: string;
  title: string;
  place: string;
  at: string | null;
  people: string[];
  link: string | null;
  text: string;
  note: string | null;
}

/** What was said in Slack or in a meeting, kept so it can go along with messages of any chat. */
export class Contexts {
  private readonly db: DatabaseSync;
  private readonly jobs: Jobs;
  private readonly changes: Changes;
  private readonly attachments: Attachments;

  constructor({ db, jobs, changes, attachments }: { db: DatabaseSync; jobs: Jobs; changes: Changes; attachments: Attachments }) {
    this.db = db;
    this.jobs = jobs;
    this.changes = changes;
    this.attachments = attachments;
  }

  /** Only what was added once, newest first. */
  list(search: string): ContextRow[] {
    const words = search.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
    const has = words.map(() => "instr(lower(title || ' ' || place || ' ' || people_json || ' ' || text), ?) > 0");
    const rows = this.db.prepare(`SELECT * FROM contexts WHERE ${["added_at IS NOT NULL", ...has].join(" AND ")} ORDER BY added_at DESC LIMIT ${MANY}`).all(...words) as unknown as Row[];
    return rows.map(rowOf);
  }

  get(id: string): ContextView {
    const row = this.row(id);
    return { ...rowOf(row), text: row.lines_json === null ? row.text : "", lines: linesOf(row), note: row.note, summary: row.summary, job: (this.jobs.list("context", null, id, 1)[0] as Job<null, null> | undefined) ?? null };
  }

  /** Kept from the moment it is looked at; it is in the list once it was added. The same text again is the same one. */
  keepMeeting(m: Meeting, from: { place: string; link: string | null }): string {
    const text = linesText(m.lines);
    return this.keep({ kind: "meeting", key: `meeting:${createHash("sha256").update(text).digest("hex")}`, title: m.title, place: from.place, at: m.at, people: m.people, link: from.link, text, lines: m.lines, note: null });
  }
  keepSlack(s: SlackText): string {
    return this.keep({ ...s, kind: "slack", lines: null });
  }

  /** As files that wait for a message. What was sent before does not change with it. */
  attach(id: string, { title, part, what }: ContextPick): Attachment[] {
    const row = this.row(id);
    const name = cleanTitle(title);
    const about = { kind: row.kind, place: row.place, at: row.at, people: JSON.parse(row.people_json) as string[], link: row.link };
    const files: Attachment[] = [];
    if (what.includes("summary")) {
      if (row.summary === null) throw new AppError("conflict", "There is no summary yet. Wait until it is written.");
      files.push(this.attachments.addContext(`Summary: ${name}`, row.summary, { ...about, part: null }));
    }
    if (what.includes("all")) {
      const lines = row.lines_json === null ? null : partOf(linesOf(row), part);
      if (lines?.length === 0) throw new AppError("bad_request", "Nothing was said in this part. Pick more people or a longer time.");
      const said = lines && part.people !== null ? [...new Set(lines.flatMap((l) => l.who ?? []))] : about.people;
      files.push(this.attachments.addContext(name, lines === null ? row.text : linesText(lines), { ...about, people: said, part: lines === null ? null : partWords(part) }));
    }
    if (files.length === 0) throw new AppError("bad_request", "Pick the text, the summary, or both.");
    this.db.prepare("UPDATE contexts SET title = ?, added_at = ? WHERE id = ?").run(name, new Date().toISOString(), id);
    this.changes.tell("contexts");
    return files;
  }

  rename(id: string, title: string): void {
    this.row(id);
    this.db.prepare("UPDATE contexts SET title = ? WHERE id = ?").run(cleanTitle(title), id);
    this.changes.tell("contexts");
  }

  /** Messages it went along with keep their copy. */
  remove(id: string): void {
    for (const job of this.jobs.list("context", null, id)) this.jobs.forget(job.id);
    this.db.prepare("DELETE FROM contexts WHERE id = ?").run(id);
    this.changes.tell("contexts");
  }

  /** Claude writes what was decided, what is open and who does what. */
  sum(id: string, commandId: string): void {
    const row = this.row(id);
    this.jobs.start({
      commandId,
      kind: "context",
      projectId: null,
      about: id,
      asked: null,
      costs: "summary",
      work: async (ask) => {
        const summary = await summarize(ask, row.text);
        this.db.prepare("UPDATE contexts SET summary = ? WHERE id = ?").run(summary, id);
        this.changes.tell("contexts");
        return null;
      },
    });
  }

  /** Call at start-up. */
  sweep(now = Date.now()): void {
    for (const { id } of this.db.prepare("SELECT id FROM contexts WHERE added_at IS NULL AND created_at < ?").all(new Date(now - UNUSED_MS).toISOString()) as { id: string }[]) this.remove(id);
  }

  private keep(c: SlackText & { kind: ContextKind; lines: readonly MeetingLine[] | null }): string {
    const known = this.db.prepare("SELECT id, text FROM contexts WHERE key = ?").get(c.key) as { id: string; text: string } | undefined;
    if (known) {
      // A name the user gave it stays. A summary of an older text does not.
      if (known.text !== c.text) this.db.prepare("UPDATE contexts SET text = ?, size = ?, people_json = ?, note = ?, summary = NULL WHERE id = ?").run(c.text, c.text.length, JSON.stringify(c.people), c.note, known.id);
      return known.id;
    }
    const id = randomUUID();
    this.db
      .prepare("INSERT INTO contexts (id, key, kind, title, place, at, people_json, link, text, lines_json, note, size, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, c.key, c.kind, cleanTitle(c.title), c.place, c.at, JSON.stringify(c.people), c.link, c.text, c.lines === null ? null : JSON.stringify(c.lines), c.note, c.text.length, new Date().toISOString());
    return id;
  }

  private row(id: string): Row {
    const row = this.db.prepare("SELECT * FROM contexts WHERE id = ?").get(id) as unknown as Row | undefined;
    if (!row) throw new AppError("not_found", "This is not in the list any more. Add it again.");
    return row;
  }
}

const linesOf = (r: Row): MeetingLine[] => (r.lines_json === null ? [] : (JSON.parse(r.lines_json) as MeetingLine[]));
const rowOf = (r: Row): ContextRow => ({ id: r.id, kind: r.kind, title: r.title, place: r.place, at: r.at, people: JSON.parse(r.people_json) as string[], link: r.link, size: r.size, hasSummary: r.summary !== null, addedAt: r.added_at ?? r.created_at });

function cleanTitle(title: string): string {
  const clean = title.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 180);
  if (clean === "") throw new AppError("bad_request", "Give it a name.");
  return clean;
}
