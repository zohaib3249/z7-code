import type { MessageHit } from "../../../shared/protocol.ts";
import type { IconName } from "../ui/icons.tsx";
import { type Choice, searched } from "./pick.ts";
import { chatHref, HREF, messageHref, newChatHref } from "./route.ts";
import { SETTINGS_PAGES, settingsHref } from "./settingsPages.ts";
import { type Card, chatMark, OPEN_FOLDER, shortAge } from "./sidebar.ts";

/** One line of "Go to anything". `to` = its address, or `OPEN_FOLDER`. */
export interface Go {
  to: string;
  label: string;
  note: string | null;
  icon: IconName;
}
export interface GoGroup {
  name: string;
  rows: Go[];
}

const PAGES: Go[] = [
  { to: HREF.inbox, label: "Inbox", note: "What needs you", icon: "inbox" },
  { to: HREF.automations, label: "Automations", note: "Jira tickets, pull requests, what agents start by themselves", icon: "flows" },
  { to: HREF.databases, label: "Databases", note: "Tables and queries", icon: "database" },
  { to: HREF.servers, label: "Servers", note: "Servers, Kubernetes and Docker", icon: "server" },
  ...SETTINGS_PAGES.map((p) => ({ to: settingsHref(p.id), label: p.title, note: p.about, icon: p.icon })),
];
const FEW = { chats: 7, places: 3, pages: 4 };
const MANY = { chats: 8, places: 5, pages: 6 };

/** All that fits the words, the chats first. Without words: what was used last. */
export function goTos({ words, chats, places, said, now, here }: { words: string; chats: readonly Card[]; places: readonly Choice[]; said: readonly MessageHit[]; now: number; /** The chat that is open: nobody goes there. */ here: string | null }): GoGroup[] {
  const asked = words.trim();
  const most = asked === "" ? FEW : MANY;
  const finds = <T extends { label: string; note: string | null; more?: string }>(all: readonly T[]): T[] => searched(all.map((row) => ({ value: "", label: row.label, note: `${row.note ?? ""} ${row.more ?? ""}`, row })), asked).map((c) => c.row);
  const chatRows = finds(chats.filter((c) => c.chat.id !== here).map(({ chat, repo }) => ({ to: chatHref(chat.id), label: chat.title, more: chat.branch ?? "", note: [chatMark(chat)?.text ?? null, repo, shortAge(chat.updatedAt, now)].filter(Boolean).join(" · "), icon: "comment" as const })));
  // The words of what is on a settings page count too.
  const more = new Map<string, string>(SETTINGS_PAGES.map((p) => [settingsHref(p.id), p.find]));
  const pageRows = finds(PAGES.map((p) => ({ ...p, more: more.get(p.to) ?? "" })));
  const placeRows = finds(places.map((p) => ({ to: p.value === OPEN_FOLDER ? OPEN_FOLDER : newChatHref(p.value), label: p.value === OPEN_FOLDER ? p.label : `New chat: ${p.label}`, note: p.note ?? null, icon: p.icon ?? ("plus" as const) })));
  const known = new Set(chatRows.slice(0, most.chats).map((c) => c.to));
  const saidRows = said.filter((h) => !known.has(chatHref(h.threadId))).map((h) => ({ to: messageHref(h.threadId, h.itemId), label: h.title, note: h.text.replace(/\s+/g, " ").slice(0, 160), icon: "search" as const }));
  const clean = ({ to, label, note, icon }: Go): Go => ({ to, label, note, icon });
  return [
    { name: asked === "" ? "Recent chats" : "Chats", rows: chatRows.slice(0, most.chats).map(clean) },
    { name: "Start", rows: placeRows.slice(0, most.places).map(clean) },
    { name: "Pages", rows: pageRows.slice(0, most.pages).map(clean) },
    { name: "In messages", rows: saidRows.slice(0, 5) },
  ].filter((g) => g.rows.length > 0);
}

/** "⌘K" on a Mac, "Ctrl K" elsewhere. */
export const keyText = (key: string, platform: string): string => (/mac|iphone|ipad/i.test(platform) ? `⌘${key}` : `Ctrl ${key}`);
