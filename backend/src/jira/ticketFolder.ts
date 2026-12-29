import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { imageType, isText } from "../chats/attachments.ts";
import { isSecretPath } from "../tools/guards.ts";
import { JiraError, TOO_BIG } from "./api.ts";
import type { Jira } from "./jira.ts";
import { quoted } from "./tools.ts";
import type { JiraComment, JiraFile, JiraTicketFull } from "./types.ts";

const MB = 1024 * 1024;
export const LIMITS = { file: 10 * MB, all: 40 * MB, count: 20, comments: 500 };
/** This much stands in view from the start; the rest is in a file. */
const MAX_TEXT = 8_000;
const MAX_COMMENTS = 8_000;
const FACTS = "ticket.json";
const WHOLE = "whole-ticket.md";
/** Other tickets an agent of the chat looked at, one folder each. */
export const OTHERS = "others";
/** Nothing an agent can open as it is, and nothing here unpacks or starts a file. */
const CLOSED_KINDS = /^(video|audio)\/|zip|compressed|x-tar|x-rar|x-7z|officedocument|msword|ms-excel|ms-powerpoint|x-msdownload|diskimage/i;
const CANT_OPEN = "agents can't open this kind of file";

export interface KeptFile extends JiraFile {
  kind: "picture" | "PDF" | "text" | null;
  /** Its name in the folder; null = it is not there. */
  as: string | null;
  why: string | null;
  /** It may work the next time. */
  again: boolean;
}
export interface Kept {
  key: string;
  /** When the ticket was changed last, as we read it. */
  updatedAt: string;
  comments: JiraComment[];
  total: number;
  files: KeptFile[];
}

/** What else belongs to the ticket of one chat: its comments and files, in a folder that agents may read. */
export class TicketFolder {
  readonly path: string;

  constructor(path: string) {
    this.path = path;
  }

  read(key: string): Kept | null {
    try {
      const kept = JSON.parse(readFileSync(join(this.path, FACTS), "utf8")) as Kept;
      return kept.key === key ? kept : null;
    } catch {
      return null;
    }
  }

  remove(): void {
    rmSync(this.path, { recursive: true, force: true });
  }

  /** Reads what is new. Returns what the user has to know. */
  async fill(jira: Pick<Jira, "allComments" | "file">, ticket: JiraTicketFull, signal: AbortSignal): Promise<string[]> {
    const before = this.read(ticket.key);
    if (before && before.updatedAt === ticket.updatedAt && !before.files.some((f) => f.again)) return [];
    if (!before) this.remove();
    mkdirSync(this.path, { recursive: true, mode: 0o700 });
    const { comments, total } = await jira.allComments(ticket.key, LIMITS.comments);
    const files: KeptFile[] = [];
    let left = LIMITS.all;
    const newest = [...(ticket.files ?? [])].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    for (const [i, file] of newest.entries()) {
      const known = before?.files.find((f) => f.id === file.id && f.size === file.size && !f.again);
      const got = known && (known.as === null || existsSync(join(this.path, known.as))) ? known : await this.fetch(jira, file, i < LIMITS.count ? left : null, signal);
      if (got.as !== null) left -= got.size;
      files.push(got);
    }
    const there = new Set([FACTS, WHOLE, OTHERS, ...files.flatMap((f) => f.as ?? [])]);
    for (const name of readdirSync(this.path)) if (!there.has(name)) rmSync(join(this.path, name), { recursive: true, force: true });
    const kept: Kept = { key: ticket.key, updatedAt: ticket.updatedAt, comments, total, files };
    this.write(WHOLE, `${quoted(`${headOf(ticket)}\n\n${ticket.text || "(no text)"}\n\nComments (${total}${total > comments.length ? `, only the newest ${comments.length} are here` : ""}), the oldest first:${comments.map(said).join("") || " none"}`)}\n`);
    this.write(FACTS, JSON.stringify(kept));
    const missed = files.filter((f) => f.as === null && !before?.files.some((b) => b.id === f.id && b.why === f.why));
    return missed.length === 0 ? [] : [`${missed.length === 1 ? "One file" : `${missed.length} files`} of ticket ${ticket.key} could not be given to the agents: ${missed.map((f) => `${f.name} (${f.why})`).join(", ")}. The rest of the ticket is with this chat. If ${missed.length === 1 ? "it matters" : "they matter"}, open ${missed.length === 1 ? "it" : "them"} in Jira and tell Claude what is in there.`];
  }

  /** `left` = how much room there is for all; null = there are too many before it. One that fails stops nothing. */
  private async fetch(jira: Pick<Jira, "file">, file: JiraFile, left: number | null, signal: AbortSignal): Promise<KeptFile> {
    const not = (why: string, again = false): KeptFile => ({ ...file, kind: null, as: null, why, again });
    if (left === null) return not(`only the newest ${LIMITS.count} files are fetched`);
    if (isSecretPath(file.name)) return not("by its name it holds passwords or keys");
    if (CLOSED_KINDS.test(file.type)) return not(CANT_OPEN);
    const big = `${TOO_BIG}, more than ${LIMITS.file / MB} MB`;
    if (file.size > LIMITS.file) return not(big);
    const full = `the files together are more than ${LIMITS.all / MB} MB`;
    if (file.size > left) return not(full);
    if (signal.aborted) return not("it took too long", true);
    try {
      const bytes = await jira.file(file.id, Math.min(LIMITS.file, left), signal);
      const image = imageType(bytes);
      const kind = image ? "picture" : bytes.toString("latin1", 0, 5) === "%PDF-" ? "PDF" : isText(bytes) ? "text" : null;
      if (kind === null) return not(CANT_OPEN);
      const as = safeName(file, kind === "picture" ? `.${image!.slice("image/".length)}` : kind === "PDF" ? ".pdf" : null);
      this.write(as, bytes);
      return { ...file, size: bytes.length, kind, as, why: null, again: false };
    } catch (err) {
      if (!(err instanceof JiraError)) {
        console.error("a file of a ticket could not be kept", err);
        return not("it could not be saved on this computer", true);
      }
      return not(err.message === TOO_BIG ? (left < LIMITS.file ? full : big) : err.message, err.problem === "unreachable" || err.problem === "busy");
    }
  }

  private write(name: string, what: string | Buffer): void {
    const path = join(this.path, name);
    writeFileSync(`${path}.part`, what, { mode: 0o600 });
    renameSync(`${path}.part`, path);
  }

  /** The ticket as an agent gets it: quoted, the newest comments, and where the rest is. */
  text(ticket: JiraTicketFull): string {
    const kept = this.read(ticket.key);
    const whole = join(this.path, WHOLE);
    const text = ticket.text.length > MAX_TEXT && kept ? `${ticket.text.slice(0, MAX_TEXT)}\n[The text goes on in ${whole}]` : (ticket.text.slice(0, MAX_TEXT) || "(no text)");
    if (!kept) return quoted(`${headOf(ticket)}\n\n${text}\n\nIts comments and files could not be read yet.`);
    const shown: string[] = [];
    let room = MAX_COMMENTS;
    for (const c of [...kept.comments].reverse()) {
      const one = said(c);
      if (one.length > room) {
        // A single long one is better than none.
        if (shown.length === 0) shown.unshift(`${one.slice(0, room)}\n[This comment goes on in ${whole}]`);
        break;
      }
      room -= one.length;
      shown.unshift(one);
    }
    const older = kept.total - shown.length;
    const comments = kept.total === 0 ? "Comments: none" : `Comments (${kept.total}), the oldest first:${older > 0 ? ` the ${older} oldest are left out here. Read them in ${whole}${kept.total > kept.comments.length ? `, which has the newest ${kept.comments.length}` : ""}` : ""}${shown.join("")}`;
    const files = kept.files.length === 0 ? "Files: none" : `Files (${kept.files.length}):\n${kept.files.map((f) => `- ${oneLine(f.name)} (${f.kind ?? (oneLine(f.type) || "unknown kind")}, ${sizeOf(f.size)}): ${f.as === null ? `not here, ${f.why}` : join(this.path, f.as)}`).join("\n")}`;
    return quoted(`${headOf(ticket)}\n\n${text}\n\n${comments}\n\n${files}`);
  }
}

const headOf = (t: JiraTicketFull) => `${t.key} ${t.title}\nState: ${t.status}\nLabels: ${t.labels.join(", ") || "none"}`;
const said = (c: JiraComment) => `\n\n--- ${oneLine(c.author)}, ${c.at} ---\n${c.text}`;
const oneLine = (text: string) => text.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").slice(0, 200);
const sizeOf = (bytes: number) => (bytes >= MB ? `${(bytes / MB).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

/** Its number first, so that no two are the same and none is hidden. `end` = what it really is; null = text. */
export function safeName({ id, name }: Pick<JiraFile, "id" | "name">, end: string | null): string {
  const last = name.normalize("NFC").split(/[/\\]/).at(-1)!.replace(/[^\p{L}\p{N}._-]+/gu, "_").replace(/^[._-]+/, "");
  const given = extname(last);
  const same = end === null ? !/^\.(png|jpe?g|gif|webp|pdf|ipynb)$/i.test(given) : given.toLowerCase().replace(".jpg", ".jpeg") === end;
  const stem = (given === "" ? last : last.slice(0, -given.length)).slice(0, 50) || "file";
  return `${id}-${stem}${same ? given.slice(0, 20) : `${given.slice(0, 20)}${end ?? ".txt"}`}`;
}
