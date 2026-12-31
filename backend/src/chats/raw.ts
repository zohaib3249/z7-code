import type { RawAsk, RawContext, RawEntry, RawFound, RawHelper } from "../../../shared/context.ts";
import { providerOf } from "../../../shared/providers.ts";
import { AppError } from "../lib/errors.ts";
import { findSession, type SessionFile } from "../providers/claude/sessions/files.ts";
import { RawFiles, rawBefore, rawHelper, rawHelpers, readable, versionOf, type HelperFile, type RawFile, type RawRow } from "../providers/claude/sessions/raw.ts";
import type { MethodRegistry } from "../ws/methods.ts";
import { askOf, fits, moreOf, partOf } from "./rawPages.ts";
import { SentPrompts } from "./sentPrompts.ts";
import { itemFromRow, type ChatStore } from "./store.ts";
import type { HelperPayload, Item, ToolPayload } from "./types.ts";

type Told = (threadId: string) => string;

type HelperAt = RawHelper & HelperFile;
interface Whole {
  entries: RawEntry[];
  past: RawEntry[];
  from: RawContext["from"];
  /** Read only when somebody wants them. */
  helpers: () => Promise<HelperAt[]>;
}

/** In a chat these runs began with words of the user; all others the app began itself. */
const BY_USER = "('user', 'terminal')";
const APP_WROTE = "Sent by Z7 Code, not by you";

/** The conversations this chat went on from, the newest first: it began as a copy of one, or got a new one on the way. */
function before(store: ChatStore, threadId: string, session: string): string[] {
  const all = [session];
  const own = store.db.prepare("SELECT claude_session_id AS id FROM runs WHERE thread_id = ? AND claude_session_id IS NOT NULL GROUP BY claude_session_id ORDER BY MAX(ordinal) DESC").all(threadId) as { id: string }[];
  for (const { id } of own) if (!all.includes(id)) all.push(id);
  for (let from = store.copyOf(threadId); from !== null && !all.includes(from); ) {
    all.push(from);
    // It may be a chat of the app that was a copy itself.
    const chat = store.db.prepare("SELECT id FROM threads WHERE claude_session_id = ? AND id <> ?").get(from, threadId) as { id: string } | undefined;
    if (chat === undefined) break;
    const next = store.copyOf(chat.id);
    if (next === null) break;
    from = next;
  }
  return all.slice(1);
}

/** The messages the app sent in the user's name, as a session file calls them. */
function byApp(store: ChatStore): Set<string> {
  const rows = store.db.prepare(`SELECT r.id, i.native_id AS native FROM runs r LEFT JOIN items i ON i.id = r.user_item_id WHERE r.source NOT IN ${BY_USER}`).all() as { id: string; native: string | null }[];
  return new Set(rows.flatMap((r) => (r.native === null ? [r.id] : [r.id, r.native])));
}

/** From the first message of the chat on: what stands in those, and what only the app knows, of another program or of a file that is gone. */
async function earlier(store: ChatStore, files: RawFiles, threadId: string, file: SessionFile, read: RawFile): Promise<{ past: RawRow[]; only: RawEntry[]; helpers: Whole["helpers"] }> {
  const parts: RawRow[][] = [];
  const at: [SessionFile, string | null][] = [[file, null]];
  const rows = [...read.now, ...read.past];
  const ids = new Set(rows.flatMap((r) => r.names));
  let began = rows.reduce((min, r) => (r.entries.length > 0 && r.time !== null && r.time < min ? r.time : min), "9");
  let gone = false;
  for (const id of before(store, threadId, file.id)) {
    const older = await findSession(id);
    if (older === null) {
      gone = true;
      continue;
    }
    const { past, until } = rawBefore(await files.of(older), ids, began);
    parts.unshift(past);
    at.unshift([older, until]);
    began = past.find((r) => r.entries.length > 0 && r.time !== null)?.time ?? began;
  }
  const items = store.db.prepare("SELECT i.id, i.created_at AS at, r.model FROM items i LEFT JOIN runs r ON r.id = i.run_id WHERE i.thread_id = ? AND i.parent_item_id IS NULL ORDER BY i.position").all(threadId) as { id: string; at: string; model: string | null }[];
  const wrote = appWrote(store, threadId);
  const only = items.filter((r) => (r.model !== null && providerOf(r.model) !== "claude") || (gone && r.at < began)).flatMap(({ id }) => store.getItem(id) ?? []).flatMap((i) => ofItem(i, wrote));
  const helpers = async () => [...new Map((await Promise.all(at.map(([f, until]) => rawHelpers(f, until)))).flat().map((h) => [h.id, h])).values()];
  return { past: parts.flat(), only, helpers };
}

/** All a chat's model has in view, word for word, what it had before, and its helpers. */
export async function rawOf(store: ChatStore, told: Told, threadId: string, files: RawFiles): Promise<Whole> {
  const thread = store.getThread(threadId);
  if (!thread) throw new AppError("not_found", "This chat is gone. Reload the page.");
  const file = await sessionOf(store, threadId);
  if (file) {
    const read = await files.of(file);
    const old = await earlier(store, files, threadId, file, read);
    const { helpers } = old;
    const apps = byApp(store);
    const flat = (rows: readonly RawRow[]) => rows.flatMap((r) => (r.yours && r.names.some((n) => apps.has(n)) ? r.entries.map((e) => (e.what === "You" ? { ...e, what: APP_WROTE } : e)) : r.entries));
    const before = flat(old.past);
    const past = [...(old.only.length === 0 ? before : [...old.only, ...before].sort((a, b) => (a.at ?? "").localeCompare(b.at ?? ""))), ...flat(read.past)];
    const entries = flat(read.now);
    const sent = new SentPrompts(store.db).of(threadId, file.id);
    if (sent === null) return { entries: [...read.told, ...entries], past, helpers, from: "sent" };
    const now = toldParts(sent.now);
    const same = new Set(now.map((e) => e.text));
    const began = sent.began === null ? [] : toldParts(sent.began).filter((e) => !same.has(e.text)).map((e) => ({ ...e, id: `began:${e.id}`, what: `${e.what}, as it was at the start` }));
    // What Claude Code adds of its own stays; the words of the app stand there as they are now.
    const own = read.told.filter((e) => !e.id.startsWith("app:") && !(e.id.startsWith("prompt:") && [sent.now, sent.began ?? ""].some((t) => t.includes(e.text.trim()))));
    const isTool = (e: RawEntry) => e.id.startsWith("tool:");
    return { entries: [...own.filter((e) => !isTool(e)), ...now, ...own.filter(isTool), ...entries], past: [...began, ...past], helpers, from: "sent" };
  }
  const { at: shortened } = store.db.prepare("SELECT COALESCE(MAX(position), -1) AS at FROM items WHERE thread_id = ? AND type = 'notice' AND id LIKE '%:shortened'").get(threadId) as { at: number };
  const items = (store.db.prepare("SELECT * FROM items WHERE thread_id = ? AND parent_item_id IS NULL ORDER BY position").all(threadId) as Parameters<typeof itemFromRow>[0][]).map(itemFromRow);
  const wrote = appWrote(store, threadId);
  const now = items.filter((i) => i.position > shortened);
  const rules = now.length === 0 ? "" : told(threadId);
  return { entries: [...(rules === "" ? [] : [entry("told", "system", "Rules and instructions from the app", rules, null)]), ...now.flatMap((i) => ofItem(i, wrote))], past: items.filter((i) => i.position <= shortened).flatMap((i) => ofItem(i, wrote)), helpers: async () => [], from: "app" };
}

/** Null = the app itself has all there is. */
async function sessionOf(store: ChatStore, threadId: string): Promise<SessionFile | null> {
  const thread = store.getThread(threadId);
  return thread && providerOf(thread.model) === "claude" && thread.claudeSessionId && thread.claudeSessionReady ? findSession(thread.claudeSessionId) : null;
}

/** The messages in a chat that the app began a run with. */
const appWrote = (store: ChatStore, threadId: string): Set<string> => new Set((store.db.prepare(`SELECT user_item_id AS id FROM runs WHERE thread_id = ? AND source NOT IN ${BY_USER}`).all(threadId) as { id: string }[]).map((r) => r.id));

/** Each part of what the app says is a line of its own, by its heading. Rules have headings too: those stay inside. */
const HEADINGS = /^# (Agent: .+|Mode: .+|How you work|Tools \(MCP\)|Skills|Agents you can start|Helpers \(sub-agents\) you can start|Your own helpers \(sub-agents\)|Finish the whole job|Rules(?: and pages)?|What the rules ask of you|Where you work.*|Connected repos|The repos of the team|What you owe the other repos|You work in the user's own folder|Folders of this chat|Decisions|Memory|What is remembered|Checklist|When the user asks about the team's repos or data|In Z7 Code|What is open to you)$/;
export function toldParts(prompt: string): RawEntry[] {
  const parts: { what: string; lines: string[] }[] = [];
  let fence = false;
  for (const line of prompt.split("\n")) {
    if (line.startsWith("```")) fence = !fence;
    const what = fence ? undefined : HEADINGS.exec(line)?.[1];
    if (what !== undefined || parts.length === 0) parts.push({ what: what ?? "What Z7 Code tells it", lines: [line] });
    else parts.at(-1)!.lines.push(line);
  }
  return parts.map((p, i) => entry(`app:${i}`, "system", p.what, p.lines.join("\n").trim(), null));
}

const entry = (id: string, role: RawEntry["role"], what: string, text: string, at: string | null, bad = false): RawEntry => ({ id, role, what, text, letters: text.length, at, ...(bad ? { bad } : {}) });

function ofItem(item: Item, /** The app wrote these. */ apps: ReadonlySet<string>): RawEntry[] {
  const { id, type, createdAt: at } = item;
  const text = item.text ?? "";
  if (type === "user_message") return [entry(id, "user", apps.has(id) ? APP_WROTE : "You", text, at)];
  if (type === "assistant_message") return text === "" ? [] : [entry(id, "assistant", "Says", text, at)];
  if (type === "subagent") {
    const p = item.payload as unknown as HelperPayload;
    return [entry(id, "assistant", `Calls the agent ${p.title}`, p.prompt, at), ...(p.result === null ? [] : [entry(`${id}/result`, "tool", `Answer of ${p.title}`, p.result, at)])];
  }
  const { tool, input, output } = item.payload as unknown as Partial<ToolPayload>;
  if (typeof tool !== "string" || input === undefined || output === undefined) return [];
  return [entry(id, "assistant", `Calls ${tool}`, readable(input), at), ...(output === null ? [] : [entry(`${id}/result`, "tool", `Result of ${tool}`, output, at, item.status === "failed")])];
}

export function registerRawContext(registry: MethodRegistry, store: ChatStore, told: Told): void {
  const files = new RawFiles();
  const text = (v: unknown): string => {
    if (typeof v !== "string") throw new AppError("bad_request", "The page sent something the server could not read. Reload the page and try again.");
    return v;
  };
  const threadIn = (params: unknown) => text((params as { threadId?: unknown } | null)?.threadId);
  const all = (threadId: string) => rawOf(store, told, threadId, files);
  const entriesOf = ({ told, now, past }: RawFile): RawEntry[] => [...told, ...[...past, ...now].flatMap((r) => r.entries)].map((e) => (e.what === "Put in by the app" ? { ...e, what: "Sent to the helper" } : e));
  const ofHelper = async (threadId: string, id: string): Promise<RawEntry[]> => {
    const file = await sessionOf(store, threadId);
    for (const session of file === null ? [] : [file.id, ...before(store, threadId, file.id)]) {
      const from = session === file!.id ? file : await findSession(session);
      const helper = from && (await rawHelper(from, id));
      if (helper) return entriesOf(await files.of(helper, { ofHelper: true }));
    }
    throw new AppError("not_found", "What this helper did is not saved any more. Press Refresh.");
  };

  registry.register("thread.raw", async (params) => {
    const ask = askOf(params);
    const { entries, past, helpers, from } = await all(threadIn(params));
    return { now: partOf(entries, ask), past: partOf(past, ask), helpers: (await helpers()).map(({ id, name, at }) => ({ id, name, at })), from, empty: entries.length + past.length === 0, asked: ask };
  });
  registry.register("thread.rawMore", async (params) => {
    const { of, to, at } = (params ?? {}) as { of?: unknown; to?: unknown; at?: unknown };
    const threadId = threadIn(params);
    const helper = typeof of === "object" && of !== null ? text((of as { helper?: unknown }).helper) : null;
    if ((helper === null && of !== "now" && of !== "past") || (to !== "older" && to !== "newer")) text(null);
    const some = helper !== null ? await ofHelper(threadId, helper) : await all(threadId).then((a) => (of === "now" ? a.entries : a.past));
    return moreOf(some, askOf(params), to as "older" | "newer", at === null ? null : text(at));
  });
  registry.register("thread.rawHelper", async (params) => {
    const ask = askOf(params);
    return { part: partOf(await ofHelper(threadIn(params), text((params as { helper?: unknown }).helper)), ask), asked: ask };
  });

  /** Of the last thing that was looked for, so asking again reads only what changed. */
  let last = { key: "", hits: new Map<string, { version: string; hits: number }>() };
  registry.register("thread.rawFind", async (params) => {
    const ask = askOf(params);
    const helpers = await (await all(threadIn(params))).helpers();
    const key = JSON.stringify(ask);
    if (last.key !== key) last = { key, hits: new Map() };
    const { hits: known } = last;
    const found: RawFound[] = [];
    // One after the other: the files of a long chat are big, and each is let go before the next.
    for (const h of helpers) {
      const version = versionOf(h);
      let has = known.get(h.path);
      if (has?.version !== version) known.set(h.path, (has = { version, hits: await hitsIn(h, ask) }));
      if (has.hits > 0 || nameFits(h, ask)) found.push({ id: h.id, name: h.name, at: h.at, hits: has.hits });
    }
    return { helpers: found, asked: ask };
  });
  const nameFits = (h: RawHelper, ask: RawAsk) => ask.shows === "all" && ask.words !== "" && fits({ what: h.name, text: "" }, ask);
  const hitsIn = async (h: HelperAt, ask: RawAsk): Promise<number> => {
    try {
      return entriesOf(await files.of(h, { ofHelper: true, passing: true })).filter((e) => fits(e, ask)).length;
    } catch (err) {
      // It may be gone by now; the others still count.
      console.error(`could not look into the helper ${h.id}`, err);
      return 0;
    }
  };

  registry.register("thread.rawText", async (params) => {
    const { id, helper } = (params ?? {}) as { id?: unknown; helper?: unknown };
    const threadId = threadIn(params);
    const some = helper === undefined ? await all(threadId).then((a) => [...a.entries, ...a.past]) : await ofHelper(threadId, text(helper));
    const found = some.find((e) => e.id === text(id));
    if (!found) throw new AppError("not_found", "This part is not there any more. Press Refresh and open it again.");
    return { text: found.text };
  });
}
