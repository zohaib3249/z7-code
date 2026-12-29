import type { RawContext, RawEntry, RawHelper } from "../../../shared/context.ts";
import { providerOf } from "../../../shared/providers.ts";
import { AppError } from "../lib/errors.ts";
import { findSession, type SessionFile } from "../providers/claude/sessions/files.ts";
import { rawBefore, rawContext, rawHelpers, readable } from "../providers/claude/sessions/raw.ts";
import type { MethodRegistry } from "../ws/methods.ts";
import { SentPrompts } from "./sentPrompts.ts";
import type { ChatStore } from "./store.ts";
import type { HelperPayload, Item, ToolPayload } from "./types.ts";

/** So much of each stands in the list; the rest comes when it is opened. */
const SHORT = 3_000;
/** The same for what is over, when a chat has very much of it. */
const VERY_SHORT = 300;
const MANY = 2_000;
type Told = (threadId: string) => string;

type HelperAt = RawHelper & { path: string; bytes: number };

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

/** From the first message of the chat on: what stands in those, and what only the app knows, of another program or of a file that is gone. */
async function earlier(store: ChatStore, threadId: string, file: SessionFile, now: { ids: Set<string>; began: string }): Promise<{ past: RawEntry[]; helpers: HelperAt[] }> {
  const parts: RawEntry[][] = [];
  const helpers = [await rawHelpers(file, null)];
  let { began } = now;
  let gone = false;
  for (const id of before(store, threadId, file.id)) {
    const older = await findSession(id);
    if (older === null) {
      gone = true;
      continue;
    }
    const { past, until } = await rawBefore(older, now.ids, began);
    parts.unshift(past);
    helpers.unshift(await rawHelpers(older, until));
    began = past.find((e) => e.at !== null)?.at ?? began;
  }
  const rows = store.db.prepare("SELECT i.id, i.created_at AS at, r.model FROM items i LEFT JOIN runs r ON r.id = i.run_id WHERE i.thread_id = ? AND i.parent_item_id IS NULL ORDER BY i.position").all(threadId) as { id: string; at: string; model: string | null }[];
  const only = rows.filter((r) => (r.model !== null && providerOf(r.model) !== "claude") || (gone && r.at < began)).flatMap(({ id }) => store.getItem(id) ?? []).flatMap(ofItem);
  const past = parts.flat();
  return { past: only.length === 0 ? past : [...only, ...past].sort((a, b) => (a.at ?? "").localeCompare(b.at ?? "")), helpers: [...new Map(helpers.flat().map((h) => [h.id, h])).values()] };
}

/** All a chat's model has in view, word for word, what it had before, and its helpers. */
export async function rawOf(store: ChatStore, told: Told, threadId: string): Promise<Omit<RawContext, "helpers"> & { helpers: HelperAt[] }> {
  const thread = store.getThread(threadId);
  if (!thread) throw new AppError("not_found", "This chat is gone. Reload the page.");
  if (providerOf(thread.model) === "claude" && thread.claudeSessionId && thread.claudeSessionReady) {
    const file = await findSession(thread.claudeSessionId);
    if (file) {
      const told = new SentPrompts(store.db).of(threadId, thread.claudeSessionId);
      const { entries, past: own, ids } = await rawContext(file);
      const first = [...own, ...entries].reduce((min, e) => (e.at !== null && e.at < min ? e.at : min), "9");
      const old = await earlier(store, threadId, file, { ids, began: first });
      const { helpers } = old;
      const past = [...old.past, ...own];
      if (told === null) return { entries, past, helpers, from: "sent" };
      const now = toldParts(told.now);
      const same = new Set(now.map((e) => e.text));
      const began = told.began === null ? [] : toldParts(told.began).filter((e) => !same.has(e.text)).map((e) => ({ ...e, id: `began:${e.id}`, what: `${e.what}, as it was at the start` }));
      return { entries: [...now, ...entries.filter((e) => !/^(prompt|app):/.test(e.id))], past: [...began, ...past], helpers, from: "sent" };
    }
  }
  const rows = store.db
    .prepare("SELECT id, position > COALESCE((SELECT MAX(position) FROM items WHERE thread_id = ? AND type = 'notice' AND id LIKE '%:shortened'), -1) AS now FROM items WHERE thread_id = ? AND parent_item_id IS NULL ORDER BY position")
    .all(threadId, threadId) as { id: string; now: number }[];
  const of = (now: boolean) => rows.filter((r) => (r.now === 1) === now).flatMap(({ id }) => store.getItem(id) ?? []);
  const items = of(true);
  const rules = items.length === 0 ? "" : told(threadId);
  return { entries: [...(rules === "" ? [] : [entry("told", "system", "Rules and instructions from the app", rules, null)]), ...items.flatMap(ofItem)], past: of(false).flatMap(ofItem), helpers: [], from: "app" };
}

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

function ofItem(item: Item): RawEntry[] {
  const { id, type, createdAt: at } = item;
  const text = item.text ?? "";
  if (type === "user_message") return [entry(id, "user", "You", text, at)];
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
  const text = (v: unknown): string => {
    if (typeof v !== "string") throw new AppError("bad_request", "The page sent something the server could not read. Reload the page and try again.");
    return v;
  };
  const short = (some: RawEntry[], most = SHORT) => some.map((e) => {
    // What the user wrote is what one looks for.
    const upTo = e.role === "user" ? SHORT : most;
    return e.text.length > upTo ? { ...e, text: e.text.slice(0, upTo) } : e;
  });
  const ofHelper = async (threadId: string, id: string) => {
    const helper = (await rawOf(store, told, threadId)).helpers.find((h) => h.id === id);
    if (!helper) throw new AppError("not_found", "What this helper did is not saved any more. Press Refresh.");
    const { entries, past } = await rawContext(helper, true);
    return [...entries.filter((e) => e.at === null), ...past, ...entries.filter((e) => e.at !== null)].map((e) => (e.what === "Put in by the app" ? { ...e, what: "Sent to the helper" } : e));
  };
  registry.register("thread.rawHelper", async (params) => {
    const { threadId, helper } = (params ?? {}) as { threadId?: unknown; helper?: unknown };
    return { entries: short(await ofHelper(text(threadId), text(helper)), VERY_SHORT * 2) };
  });
  registry.register("thread.raw", async (params) => {
    const all = await rawOf(store, told, text((params as { threadId?: unknown } | null)?.threadId));
    return { ...all, helpers: all.helpers.map(({ id, name, at }) => ({ id, name, at })), entries: short(all.entries), past: short(all.past, all.past.length > MANY ? VERY_SHORT : SHORT) };
  });
  registry.register("thread.rawText", async (params) => {
    const { threadId, id, helper } = (params ?? {}) as { threadId?: unknown; id?: unknown; helper?: unknown };
    const all = helper === undefined ? await rawOf(store, told, text(threadId)).then((a) => [...a.entries, ...a.past]) : await ofHelper(text(threadId), text(helper));
    const found = all.find((e) => e.id === text(id));
    if (!found) throw new AppError("not_found", "This part is not there any more. Press Refresh and open it again.");
    return { text: found.text };
  });
}
