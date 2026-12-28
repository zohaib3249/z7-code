import type { RawContext, RawEntry } from "../../../shared/context.ts";
import { providerOf } from "../../../shared/providers.ts";
import { AppError } from "../lib/errors.ts";
import { findSession } from "../providers/claude/sessions/files.ts";
import { rawContext, readable } from "../providers/claude/sessions/raw.ts";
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

/** All a chat's model has in view, word for word, and what it had before. */
export async function rawOf(store: ChatStore, told: Told, threadId: string): Promise<RawContext> {
  const thread = store.getThread(threadId);
  if (!thread) throw new AppError("not_found", "This chat is gone. Reload the page.");
  if (providerOf(thread.model) === "claude" && thread.claudeSessionId && thread.claudeSessionReady) {
    const file = await findSession(thread.claudeSessionId);
    if (file) {
      const told = new SentPrompts(store.db).of(threadId, thread.claudeSessionId);
      const { entries, past } = await rawContext(file);
      if (told === null) return { entries, past, from: "sent" };
      const now = toldParts(told.now);
      const same = new Set(now.map((e) => e.text));
      const began = told.began === null ? [] : toldParts(told.began).filter((e) => !same.has(e.text)).map((e) => ({ ...e, id: `began:${e.id}`, what: `${e.what}, as it was at the start` }));
      return { entries: [...now, ...entries.filter((e) => !/^(prompt|app):/.test(e.id))], past: [...began, ...past], from: "sent" };
    }
  }
  const rows = store.db
    .prepare("SELECT id, position > COALESCE((SELECT MAX(position) FROM items WHERE thread_id = ? AND type = 'notice' AND id LIKE '%:shortened'), -1) AS now FROM items WHERE thread_id = ? AND parent_item_id IS NULL ORDER BY position")
    .all(threadId, threadId) as { id: string; now: number }[];
  const of = (now: boolean) => rows.filter((r) => (r.now === 1) === now).flatMap(({ id }) => store.getItem(id) ?? []);
  const items = of(true);
  const rules = items.length === 0 ? "" : told(threadId);
  return { entries: [...(rules === "" ? [] : [entry("told", "system", "Rules and instructions from the app", rules, null)]), ...items.flatMap(ofItem)], past: of(false).flatMap(ofItem), from: "app" };
}

/** Each part of what the app says is a line of its own, by its heading. Rules have headings too: those stay inside. */
const HEADINGS = /^# (Agent: .+|Mode: .+|How you work|Tools \(MCP\)|Skills|Agents you can start|Rules(?: and pages)?|What the rules ask of you|Where you work.*|Connected repos|The repos of the team|What you owe the other repos|You work in the user's own folder|Folders of this chat|Decisions|Checklist|When the user asks about the team's repos or data|In Z7 Code|What is open to you)$/;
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
  registry.register("thread.raw", async (params) => {
    const all = await rawOf(store, told, text((params as { threadId?: unknown } | null)?.threadId));
    const short = (some: RawEntry[], most = SHORT) => some.map((e) => (e.text.length > most ? { ...e, text: e.text.slice(0, most) } : e));
    return { ...all, entries: short(all.entries), past: short(all.past, all.past.length > MANY ? VERY_SHORT : SHORT) };
  });
  registry.register("thread.rawText", async (params) => {
    const { threadId, id } = (params ?? {}) as { threadId?: unknown; id?: unknown };
    const all = await rawOf(store, told, text(threadId));
    const found = [...all.entries, ...all.past].find((e) => e.id === text(id));
    if (!found) throw new AppError("not_found", "This part is not there any more. Press Refresh and open it again.");
    return { text: found.text };
  });
}
