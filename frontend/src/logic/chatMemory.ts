// What was last looked at in a chat, per browser, so opening it again goes back to the same place.
// A small slice of ChatView — enough to restore Code, the side tab, which part, and a line in a file.

const PREFIX = "chat-view:";

/** The bits worth remembering. The rest (terminal, preview, etc.) resets. */
interface Saved {
  page?: "code";
  open?: string;
  at?: number;
  list?: string;
  diff?: string;
  tab?: string;
  part?: string;
}

const storage = (): Storage | null => {
  try {
    return localStorage;
  } catch {
    return null;
  }
};

/** The query string to append to `/chat/<id>`, without the leading `?`. Empty when nothing is remembered. */
export function rememberedQuery(threadId: string): string {
  const s = storage();
  if (!s) return "";
  const raw = s.getItem(PREFIX + threadId);
  if (!raw) return "";
  try {
    const parsed = JSON.parse(raw) as Saved;
    const q = new URLSearchParams();
    if (parsed.page === "code") q.set("page", "code");
    if (parsed.open) q.set("open", parsed.open);
    if (parsed.at) q.set("at", String(parsed.at));
    if (parsed.list && parsed.list !== "files") q.set("list", parsed.list);
    if (parsed.diff) q.set("diff", parsed.diff);
    if (parsed.tab) q.set("tab", parsed.tab);
    if (parsed.part) q.set("part", parsed.part);
    const str = q.toString();
    return str;
  } catch {
    return "";
  }
}

/** Keep what matters for next time the chat is opened. */
export function rememberView(threadId: string, view: { page: string; open: string | null; at: number | null; list: string; diff: string | null; tab: string | null; part: string | null }): void {
  const s = storage();
  if (!s) return;
  const next: Saved = {};
  if (view.page === "code") next.page = "code";
  if (view.open) next.open = view.open;
  if (view.at) next.at = view.at;
  if (view.list && view.list !== "files") next.list = view.list;
  if (view.diff) next.diff = view.diff;
  if (view.tab) next.tab = view.tab;
  if (view.part) next.part = view.part;
  try {
    if (Object.keys(next).length === 0) s.removeItem(PREFIX + threadId);
    else s.setItem(PREFIX + threadId, JSON.stringify(next));
  } catch {
    // Storage full or blocked: nothing to do.
  }
}

/** When a chat is gone, drop what was kept for it. */
export function forgetView(threadId: string): void {
  const s = storage();
  if (!s) return;
  try {
    s.removeItem(PREFIX + threadId);
  } catch {
    // ignore
  }
}
