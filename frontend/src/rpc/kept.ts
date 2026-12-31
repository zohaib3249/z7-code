import type { Item, Thread, ToolPayload } from "../../../shared/protocol.ts";
import { takeOutSecrets } from "../../../shared/secrets.ts";
import type { ShellData } from "./shellStore.ts";
import type { ThreadData } from "./threadStore.ts";

// What this browser keeps of the last visit, so the app opens as it was left and connects behind that. In localStorage:
// it is there before the first drawing. Only for show: the server's word always replaces it (see `boot`).

/** What a store had. `seq` null = parts are missing, so the server can't go on from it and sends all. */
export interface Held<T> {
  /** The start of the server it came from. */
  boot: string;
  seq: number | null;
  data: T;
}

/** Where the reading was: this message, so far below the top of what is seen. */
export interface Spot {
  chat: string;
  item: string;
  top: number;
}

export type Store = Pick<Storage, "length" | "key" | "getItem" | "setItem" | "removeItem">;

const MINE = "z7:kept:";
const LIST = `${MINE}list`;
const CHAT = `${MINE}chat:`;
/** Ids of the chats that were open last, the newest first. */
const ORDER = `${MINE}order`;
const PLACE = `${MINE}place`;
const SPOT = `${MINE}spot`;
const ANSWER = `${MINE}answer:`;
const DRAFT = "new:chat:";

const MOST_CHATS = 8;
/** In letters. A browser gives about 5 million to one address, for everything. */
const CHAT_ROOM = 150_000;
const LIST_ROOM = 400_000;
const ANSWER_ROOM = 200_000;
/** What a step gave out is long and seldom read again. */
const OUTPUT_ROOM = 1_000;
const NOT_KEPT = "This is shown again when Z7 Code is connected.";
const SECRET_NAME = /pass(word|wd|phrase)|secret|token(?!s)|api[_-]?key|credential|authorization/i;

/** A copy without anything that looks like a password or key. */
function clean<T>(value: T): { value: T; changed: boolean } {
  let changed = false;
  const walk = (v: unknown, name: string): unknown => {
    if (typeof v === "string") {
      if (v !== "" && SECRET_NAME.test(name)) return (changed = true), "[taken out]";
      const { text, count } = takeOutSecrets(v);
      if (count > 0) changed = true;
      return text;
    }
    if (Array.isArray(v)) return v.map((x) => walk(x, name));
    if (typeof v === "object" && v !== null) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k)]));
    return v;
  };
  return { value: walk(value, "") as T, changed };
}

interface Small {
  item: Item;
  size: number;
  changed: boolean;
}
/** A message is a new object when it changes, so each is made small once. */
const made = new WeakMap<Item, Small>();
function small(item: Item): Small {
  let s = made.get(item);
  if (!s) {
    const { output } = (item.payload ?? {}) as Partial<ToolPayload>;
    const long = typeof output === "string" && output.length > OUTPUT_ROOM;
    const { value, changed } = clean(long ? { ...item, payload: { ...(item.payload as ToolPayload), output: NOT_KEPT, truncated: false } } : item);
    made.set(item, (s = { item: value, size: JSON.stringify(value).length, changed: changed || long }));
  }
  return s;
}

/** The newest messages of a chat, as many as there is room for. Null = not even one. */
export function smallChat({ boot, seq, data }: Held<ThreadData>): Held<ThreadData> | null {
  const items: Item[] = [];
  let room = CHAT_ROOM;
  let changed = data.cut === true;
  for (const item of data.items.toReversed()) {
    const s = small(item);
    if ((room -= s.size) < 0) break;
    items.unshift(s.item);
    changed ||= s.changed;
  }
  if (items.length === 0 && data.items.length > 0) return null;
  const cut = items.length < data.items.length || data.rest === true;
  const from = cut ? (items[0]?.position ?? 0) : 0;
  const seen = new Set(items.map((i) => i.runId));
  // An answer that goes on or waits is shown also without its messages.
  const runs = cut ? data.runs.filter((r) => seen.has(r.id) || r.completedAt === null) : data.runs;
  const about = clean({ thread: data.thread, runs, checkpoints: cut ? data.checkpoints.filter((c) => seen.has(c.runId)) : data.checkpoints });
  return { boot, seq: cut || changed || about.changed ? null : seq, data: { ...about.value, items, agents: data.agents, from: Math.max(data.from, from), whole: Math.max(data.whole, from), cursor: cut ? null : data.cursor, ...(cut ? { cut: true as const } : {}) } };
}

const rows = new WeakMap<Thread, { thread: Thread; size: number; changed: boolean }>();
/** Like `small`: the list is saved again and again while an agent works, and only that one chat is another. */
function smallRow(thread: Thread) {
  let row = rows.get(thread);
  if (!row) {
    const { value, changed } = clean(thread);
    rows.set(thread, (row = { thread: value, size: JSON.stringify(thread).length, changed }));
  }
  return row;
}

/** The list with the chats used last, as many as there is room for. */
export function smallList({ boot, seq, data }: Held<ShellData>): Held<ShellData> {
  const threads: Thread[] = [];
  let room = LIST_ROOM;
  const projects = clean(data.projects);
  let { changed } = projects;
  for (const t of data.threads.toSorted((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))) {
    const row = smallRow(t);
    if ((room -= row.size) < 0) break;
    threads.push(row.thread);
    changed ||= row.changed;
  }
  return { boot, seq: changed || threads.length < data.threads.length ? null : seq, data: { projects: projects.value, threads } };
}

/** The chat an answer is about. */
const chatOf = (key: string): string | null => /"threadId":"([^"]+)"/.exec(key)?.[1] ?? null;

const isList = (d: Partial<ShellData> | undefined) => Array.isArray(d?.projects) && Array.isArray(d.threads);
const isChat = (d: Partial<ThreadData> | undefined) => Array.isArray(d?.items) && Array.isArray(d.runs) && Array.isArray(d.checkpoints) && typeof d.thread?.id === "string";

export class Kept {
  private readonly at: () => Store;
  private readonly version: string;
  /** Wiped: until the page is loaded again nothing is written. */
  private over = false;

  /** `version` = which build wrote it. Another one may have changed what is in it, so that is not read. */
  constructor(at: () => Store, version: string) {
    this.at = at;
    this.version = version;
  }

  list(): Held<ShellData> | null {
    const held = this.read<Held<ShellData>>(LIST);
    return held && isList(held.data) ? held : null;
  }
  chat(id: string): Held<ThreadData> | null {
    const held = this.read<Held<ThreadData>>(CHAT + id);
    return held && isChat(held.data) ? held : null;
  }
  saveList(held: Held<ShellData>): void {
    this.write(LIST, smallList(held));
    this.onlyChats(new Set(held.data.threads.map((t) => t.id)));
  }
  saveChat(held: Held<ThreadData>): void {
    const { id } = held.data.thread;
    const order = this.order();
    // Too many were opened since.
    if (!order.includes(id)) return;
    const less = smallChat(held);
    if (less) this.write(CHAT + id, less);
    else this.remove(CHAT + id);
  }

  /** This chat is on the screen now: it is kept, and the one that was so longest ago is not any more. */
  opened(id: string): void {
    const order = [id, ...this.order().filter((x) => x !== id)].slice(0, MOST_CHATS);
    this.write(ORDER, order);
    for (const key of this.keys(CHAT)) if (!order.includes(key.slice(CHAT.length))) this.dropChat(key.slice(CHAT.length));
  }
  /** The chat was deleted: nothing of it stays, also not what was written for it. */
  forget(id: string): void {
    this.dropChat(id);
    this.remove(DRAFT + id);
    if (this.order().includes(id)) this.write(ORDER, this.order().filter((x) => x !== id));
    if (this.spot()?.chat === id) this.remove(SPOT);
  }
  private dropChat(id: string): void {
    this.remove(CHAT + id);
    for (const key of this.keys(ANSWER)) if (chatOf(key) === id) this.remove(key);
  }
  /** Those that were deleted while this page was closed go too. */
  private onlyChats(ids: ReadonlySet<string>): void {
    const mine = [...this.keys(CHAT).map((k) => k.slice(CHAT.length)), ...this.keys(DRAFT).map((k) => k.slice(DRAFT.length))];
    for (const id of new Set(mine)) if (!ids.has(id)) this.forget(id);
  }

  /** The page that was open last, as its address. */
  place(): string | null {
    const href = this.read<string>(PLACE);
    return typeof href === "string" ? href : null;
  }
  savePlace(href: string): void {
    this.write(PLACE, href);
  }
  /** Null = at the newest message. */
  spot(): Spot | null {
    return this.read<Spot>(SPOT);
  }
  saveSpot(chat: string, at: Omit<Spot, "chat"> | null): void {
    if (at) this.write(SPOT, { chat, ...at });
    else if (this.spot()?.chat === chat) this.remove(SPOT);
  }

  /** An answer of the server the page is drawn from. `key` = what was asked; one with a `threadId` goes with that chat. */
  answer(key: string): unknown {
    return this.read(ANSWER + key) ?? undefined;
  }
  saveAnswer(key: string, answer: unknown): void {
    const chat = chatOf(key);
    if (chat !== null && !this.order().includes(chat)) return;
    const { value } = clean(answer);
    if (JSON.stringify(value).length < ANSWER_ROOM) this.write(ANSWER + key, value);
    else this.remove(ANSWER + key);
  }

  /** For what the user wrote: it goes before what is only kept for show. */
  readonly drafts = {
    getItem: (key: string): string | null => {
      try {
        return this.at().getItem(key);
      } catch {
        return null;
      }
    },
    /** False = there is no room for it. */
    setItem: (key: string, text: string): boolean => {
      if (this.put(key, text)) return true;
      this.clear();
      return this.put(key, text);
    },
    removeItem: (key: string): void => this.remove(key),
  };

  /** Only what is kept for show. The app opens as on the first day. */
  clear(): void {
    for (const key of this.keys(MINE)) this.remove(key);
  }

  /** This device was removed at the computer: nothing of the user stays here. */
  wipe(): void {
    this.over = true;
    for (const all of [this.at, () => sessionStorage]) {
      try {
        (all() as Storage).clear();
      } catch {
        // Then there was nothing to keep it in.
      }
    }
  }

  private order(): string[] {
    const order = this.read<string[]>(ORDER);
    return Array.isArray(order) ? order : [];
  }
  private read<T>(key: string): T | null {
    try {
      const { of, is } = JSON.parse(this.at().getItem(key) ?? "{}") as { of?: string; is?: T };
      return of === this.version && is !== undefined ? is : null;
    } catch {
      return null;
    }
  }
  private write(key: string, is: unknown): void {
    // An older one would be wrong by now.
    if (!this.put(key, JSON.stringify({ of: this.version, is }))) this.remove(key);
  }
  private put(key: string, text: string): boolean {
    if (this.over) return false;
    try {
      this.at().setItem(key, text);
      return true;
    } catch {
      return false;
    }
  }
  private remove(key: string): void {
    try {
      this.at().removeItem(key);
    } catch {
      // It can't be read either then.
    }
  }
  private keys(start: string): string[] {
    try {
      const store = this.at();
      return Array.from({ length: store.length }, (_, i) => store.key(i) ?? "").filter((k) => k.startsWith(start));
    } catch {
      return [];
    }
  }
}

/** The name of the built file changes with every build. */
export const kept = new Kept(() => localStorage, new URL(import.meta.url).pathname);

const SAVE_MS = 2_000;
/** Saves a little after each change, and at once when the page may be closed. Returns how to stop. */
export function saveSoon(onChange: (listener: () => void) => () => void, save: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const now = () => {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
    save();
  };
  const later = () => void (timer ??= setTimeout(now, SAVE_MS));
  const off = onChange(later);
  later();
  // A phone ends a page without a word once it is out of sight.
  document.addEventListener("visibilitychange", now);
  window.addEventListener("pagehide", now);
  return () => {
    now();
    off();
    document.removeEventListener("visibilitychange", now);
    window.removeEventListener("pagehide", now);
  };
}
