import { clock } from "../../../shared/clock.ts";
import type { Attachment, ContextRow } from "../../../shared/protocol.ts";
import type { MeetingLine } from "../../../shared/meeting.ts";
import type { WsClient } from "../rpc/socket.ts";
import { WHOLE } from "../../../shared/meeting.ts";
import { RequestError } from "../rpc/socket.ts";

/** Longer ones reach Claude as a beginning, with the rest to read on. The same number as on the server. */
export const LONG = 40_000;
const MAX_FILE = 10 * 1024 * 1024;

/** Links to messages in Slack that stand in a text, each once. */
export function slackLinks(text: string): string[] {
  const all = text.match(/https:\/\/[a-z0-9.-]*slack\.com\/(?:archives\/[A-Z0-9]+\/p\d{15,17}|client\/[A-Z0-9]+\/[A-Z0-9]+\/thread\/[A-Z0-9]+-\d+\.\d+)(?:\?[^\s<>"')\]]*)?/g) ?? [];
  return [...new Map(all.map((l) => [messageOf(l), l])).values()];
}
/** The channel and the message, without what else a link says. */
export const messageOf = (link: string): string => {
  const m = /([A-Z0-9]+)(?:\/p|-)(\d+)(?:\.(\d+))?/.exec(link);
  return m ? `${m[1]}:${m[2]}${m[3] ?? ""}` : link;
};

/** The links in a text that do not go along yet. */
export const slackOffers = (text: string, files: readonly Attachment[]): string[] => {
  const there = new Set(files.flatMap((f) => (f.context?.link ? [messageOf(f.context.link)] : [])));
  return slackLinks(text).filter((l) => !there.has(messageOf(l)));
};

export async function fileData(file: File): Promise<string> {
  if (file.size > MAX_FILE) throw new RequestError({ code: "bad_request", message: `${file.name} is too big to be a transcript. Copy the part you need and paste it here.` });
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^[^,]*,/, ""));
    reader.onerror = () => reject(new RequestError({ code: "bad_request", message: `${file.name} could not be read. Is it still there?` }));
    reader.readAsDataURL(file);
  });
}

/** "Tue 22 December, 15:00"; with the year when it is another one. */
export function whenText(at: string, now = new Date()): string {
  const d = new Date(at);
  return `${d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "long", ...(d.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) })}, ${clock(d)}`;
}

/** Letters → "about 2,300 words". */
export function lengthText(letters: number): string {
  const words = Math.max(1, Math.round(letters / 5.7));
  const round = words < 100 ? words : words < 1000 ? Math.round(words / 10) * 10 : Math.round(words / 100) * 100;
  return `about ${round.toLocaleString("en-GB")} ${round === 1 ? "word" : "words"}`;
}

/** Everybody who said something, most first, with how much of it was theirs. */
export function speakers(lines: readonly MeetingLine[]): { name: string; percent: number }[] {
  const by = new Map<string, number>();
  for (const l of lines) if (l.who !== null) by.set(l.who, (by.get(l.who) ?? 0) + l.text.length);
  const all = [...by.values()].reduce((a, b) => a + b, 0);
  return [...by].map(([name, n]) => ({ name, percent: Math.round((n / all) * 100) })).sort((a, b) => b.percent - a.percent);
}

export interface SaidLine {
  time: string | null;
  who: string | null;
  text: string;
  /** Answer in a thread, or the next line of a message. */
  deep: boolean;
}
/** One line of what was said, as the server writes it. */
export function readSaid(line: string, people: readonly string[]): SaidLine {
  const deep = /^\s{2,}/.test(line);
  const [, time = null, rest = ""] = /^\s*(?:\[([\d: -]{5,20})\] )?(.*)$/.exec(line) ?? [];
  const colon = rest.indexOf(": ");
  const who = colon > 0 && (time !== null || people.includes(rest.slice(0, colon))) ? rest.slice(0, colon) : null;
  return { time, who: who !== null && (people.includes(who) || people.length === 0) ? who : null, text: who !== null && (people.includes(who) || people.length === 0) ? rest.slice(colon + 2) : rest, deep };
}

/** Puts all of it with the message, without a look at it first. */
export async function addWhole(client: WsClient, id: string): Promise<Attachment[]> {
  const { title } = await client.request("contexts.get", { id });
  return (await client.request("contexts.attach", { id, title, part: WHOLE, what: ["all"] })).files;
}

export const peopleText = (people: readonly string[]): string => (people.length === 0 ? "" : people.length <= 3 ? people.join(", ") : `${people.slice(0, 2).join(", ")} and ${people.length - 2} more`);
export const aboutRow = (c: Pick<ContextRow, "at" | "people" | "place" | "kind">): string => [c.kind === "slack" ? c.place : "", c.at && whenText(c.at), peopleText(c.people)].filter(Boolean).join(" · ");
