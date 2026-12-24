import type { Raw } from "./api.ts";

export interface Names {
  person(id: string): string;
  channel(id: string): string;
}

/** Everybody and every channel a text names, to look up before it is written out. */
export function namedIn(text: string): { people: string[]; channels: string[] } {
  return { people: [...text.matchAll(/<@([A-Z0-9]+)(?:\|[^<>]*)?>/g)].map((m) => m[1]!), channels: [...text.matchAll(/<#([A-Z0-9]+)\|?>/g)].map((m) => m[1]!) };
}

/** Slack's own writing → what people see. */
export function plainText(text: string, names: Names): string {
  return text
    .replace(/<([^<>]*)>/g, (_, inner: string) => {
      const [target = "", ...rest] = inner.split("|");
      const label = rest.join("|");
      if (target.startsWith("@")) return `@${names.person(target.slice(1))}`;
      if (target.startsWith("#")) return `#${(label || names.channel(target.slice(1))).replace(/^#/, "")}`;
      if (target.startsWith("!subteam")) return label || "@group";
      if (target.startsWith("!date")) return label;
      if (target.startsWith("!")) return `@${(label || target.slice(1).split("^")[0]!).replace(/^@/, "")}`;
      const url = target.replace(/^mailto:/, "");
      return label === "" || label === url || url.replace(/^https?:\/\//, "") === label ? url : `${label} (${url})`;
    })
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

/** What a message says, in Slack's own writing. Apps often leave `text` empty and use blocks. */
export function rawText(m: Raw): string {
  if (typeof m.text === "string" && m.text !== "") return m.text;
  const parts: string[] = [];
  const look = (x: unknown, depth: number): void => {
    if (depth > 8 || typeof x !== "object" || x === null) return;
    if (Array.isArray(x)) return x.forEach((y) => look(y, depth + 1));
    const o = x as Raw;
    if (typeof o.text === "string") parts.push(o.text);
    else look(o.text, depth + 1);
    look(o.fields, depth + 1);
    look(o.elements, depth + 1);
  };
  for (const a of (m.attachments ?? []) as Raw[]) parts.push(String(a.title ?? ""), String(a.text ?? a.fallback ?? ""));
  look(m.blocks, 0);
  return parts.filter(Boolean).join("\n");
}

/** Somebody came or left, a channel got a name: nothing that was said. */
export const isNews = (m: Raw): boolean => /^(channel|group)_|^bot_(add|remove)|^(pinned_item|unpinned_item|reminder_add|huddle_thread|tombstone)$/.test(String(m.subtype ?? ""));

export const timeOf = (ts: string): Date => new Date(Number(ts.split(".")[0]) * 1000);
const two = (n: number) => String(n).padStart(2, "0");
/** As the clock on this computer shows it. */
export const timeText = (d: Date): string => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;

/** One message with its time and name; an answer in a thread stands further in. */
export function messageText(m: Raw, names: Names, reply: boolean): string {
  const files = ((m.files ?? []) as Raw[]).map((f) => `(file: ${String(f.name ?? f.title ?? "without a name").replace(/\s+/g, " ").slice(0, 200)})`);
  const said = [plainText(rawText(m), names).trim(), ...files].filter(Boolean).join("\n") || "(nothing that is text)";
  const lines = `[${timeText(timeOf(String(m.ts)))}] ${whoOf(m, names)}: ${said}`.split("\n");
  return lines.map((l, i) => `${reply ? "    " : ""}${i === 0 ? "" : "  "}${l}`).join("\n");
}

export const whoOf = (m: Raw, names: Names): string => (typeof m.user === "string" ? names.person(m.user) : String(m.username ?? m.bot_profile?.name ?? "An app"));
