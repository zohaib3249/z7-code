import { createContext, use, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ChangedWhat, MethodName, MethodParams, MethodResult, Project, RepoSettingsView } from "../../../shared/protocol.ts";
import { Action, type ActionState } from "../logic/action.ts";
import { Answers as Memory } from "../logic/answers.ts";
import { plainError } from "../logic/errors.ts";
import { readRoute, type Route } from "../logic/route.ts";
import { pastText } from "../logic/sidebar.ts";
import { kept, saveSoon } from "../rpc/kept.ts";
import { ShellStore, type ShellState } from "../rpc/shellStore.ts";
import type { ConnectionStatus, WsClient } from "../rpc/socket.ts";
import { ThreadStore, type ThreadState } from "../rpc/threadStore.ts";

/** One list for the whole page, there from the first drawing on. */
const shells = new WeakMap<WsClient, ShellStore>();
function shellOf(client: WsClient): ShellStore {
  let store = shells.get(client);
  if (!store) {
    const made = (store = new ShellStore(client, kept.list()));
    shells.set(client, made);
    saveSoon(made.onChange, () => {
      const now = made.toKeep();
      if (now) kept.saveList(now);
    });
  }
  return store;
}
export function useShell(client: WsClient): ShellState {
  const store = shellOf(client);
  return useSyncExternalStore(store.onChange, store.getState);
}
/** Chats that were looked at last stay open for a while, so going back to one shows it at once. */
const KEPT = 6;
type Warm = ThreadStore & { uses: number };
const warm = new WeakMap<WsClient, Map<string, Warm>>();
/** Also called when the pointer comes to rest on a chat: it is there when it is clicked. */
export function warmThread(client: WsClient, threadId: string): Warm {
  const all = warm.get(client) ?? new Map<string, Warm>();
  warm.set(client, all);
  const known = all.get(threadId);
  const store = known ?? Object.assign(new ThreadStore(client, threadId, known ? null : kept.chat(threadId)), { uses: 0 });
  // The one used last stands last.
  all.delete(threadId);
  all.set(threadId, store);
  if (!known) coolThreads(client, threadId);
  return store;
}
function coolThreads(client: WsClient, but?: string): void {
  const all = warm.get(client)!;
  const idle = [...all].filter(([id, s]) => s.uses === 0 && id !== but);
  idle.forEach(([id, s], i) => {
    const { status } = s.getState();
    if (i >= idle.length - KEPT && status !== "gone" && status !== "error") return;
    s.close();
    all.delete(id);
  });
}

/** `live` = it is connected and all that is shown is so now. Only then something in the chat can be pressed. */
export function useThread(client: WsClient, threadId: string): ThreadState & { live: boolean; older: () => Promise<void> } {
  const [store, setStore] = useState(() => warmThread(client, threadId));
  useEffect(() => {
    // It may have been put away between drawing and now.
    const warm = warmThread(client, threadId);
    setStore(warm);
    warm.uses += 1;
    kept.opened(threadId);
    const stop = saveSoon(warm.onChange, () => {
      const now = warm.toKeep();
      if (now) kept.saveChat(now);
      else if (warm.getState().status === "gone") kept.forget(threadId);
    });
    return () => {
      stop();
      warm.uses -= 1;
      coolThreads(client);
    };
  }, [client, threadId]);
  const state = useSyncExternalStore(store.onChange, store.getState);
  const connected = useConnection(client) === "open";
  return { ...state, live: connected && state.status === "live", older: store.older };
}

export function useConnection(client: WsClient): ConnectionStatus {
  return useSyncExternalStore(
    useCallback((listener) => client.onStatus(listener), [client]),
    () => client.status,
  );
}

/** Not connected for some seconds. */
export function useAway(client: WsClient): boolean {
  return useSyncExternalStore(
    useCallback((listener) => client.onStatus(listener), [client]),
    () => client.away,
  );
}
/** What is on the screen here is from before, and nobody knows if it is still so. */
export const Past = createContext(false);
/** The words of a mark, honest also when it is from before. */
export function useMarkText(): typeof pastText {
  return use(Past) ? pastText : ({ text }) => text;
}

const MOVED = "z7:moved"; // the browser only tells about Back and Forward itself
const onMove = (listener: () => void) => {
  window.addEventListener("popstate", listener);
  window.addEventListener(MOVED, listener);
  return () => {
    window.removeEventListener("popstate", listener);
    window.removeEventListener(MOVED, listener);
  };
};
/** Go to another page of the app without loading it again. `replace`: Back does not return here. */
export function goTo(href: string, { replace = false } = {}): void {
  if (href === location.pathname + location.search) return;
  history[replace ? "replaceState" : "pushState"](null, "", href);
  window.dispatchEvent(new Event(MOVED));
}
export function useRoute(): Route {
  const path = useSyncExternalStore(onMove, () => location.pathname);
  return useMemo(() => readRoute(path), [path]);
}

/** What follows the "?" in the address. */
export const useQuery = (): string => useSyncExternalStore(onMove, () => location.search);

/** `again` = for something that can be done more than once. */
export function useAction(options?: { again: boolean }): ActionState & { run: Action["run"] } {
  const [action] = useState(() => new Action(options));
  const state = useSyncExternalStore(action.onChange, action.getState);
  return { ...state, run: (work) => action.run(work) };
}

/** One click, one id: a second click or a try after a lost connection is the same one. */
export function useOnce() {
  const action = useAction({ again: true });
  const id = useRef<string | null>(null);
  const fresh = useCallback(() => {
    id.current = null;
  }, []);
  return {
    busy: action.phase !== "ready",
    error: action.error,
    run: (work: (commandId: string) => Promise<unknown>) =>
      void action.run(async () => {
        id.current ??= crypto.randomUUID();
        await work(id.current);
        id.current = null;
      }),
    /** What is sent is something else now. */
    fresh,
  };
}

/** These show their last answer at once also when it may be old, while a new one is asked for; all others only when nothing changed since. Never for what is filled in or confirmed from it. */
const AGAIN: ReadonlySet<MethodName> = new Set<MethodName>(["agents.list", "agreed.get", "artifacts.list", "artifacts.writing", "auto.get", "automations.needs", "changes.file", "changes.get", "checklist.counts", "checklist.get", "clone.get", "code.commitFiles", "code.log", "code.review", "code.reviewFile", "code.state", "comments.list", "helpers.get", "helpers.list", "inbox.feed", "later.list", "limits.chat", "limits.get", "memory.ofChat", "plans.get", "preview.has", "providers.list", "pull.changes", "pull.commits", "pull.file", "pull.get", "pull.list", "pull.one", "pull.revisions", "repos.list", "reviews.file", "terminal.list", "thread.context", "thread.has", "thread.money", "thread.usage", "ticket.chats", "ticket.of", "tools.calls", "workflows.get", "workflows.run", "workflows.runs"]);
const answers = new Memory();
const heard = new WeakSet<WsClient>();
/** From the first question on, also for answers no page shows right now. */
function hear(client: WsClient): void {
  if (heard.has(client)) return;
  heard.add(client);
  client.onChanged((what) => answers.changed(what));
}
/** The left list, and what stands beside a chat, are drawn from these too: this device keeps the last ones. */
const LASTING: ReadonlySet<MethodName> = new Set<MethodName>(["auto.get", "checklist.counts", "helpers.list", "pull.get", "repos.list", "thread.has", "ticket.chats", "pull.list", "inbox.feed", "agents.list", "providers.list", "changes.get", "plans.get"]);
export function lastAnswer<M extends MethodName>(method: M, params: MethodParams<M> | null): MethodResult<M> | undefined {
  const key = JSON.stringify([method, params]);
  if (!answers.has(key) && LASTING.has(method)) {
    const before = kept.answer(key);
    if (before !== undefined) answers.keep(key, before, [], "");
  }
  return answers.get(key, AGAIN.has(method)) as MethodResult<M> | undefined;
}

/**
 * An answer from the server that is kept fresh: asked again when one of `about` changes, after a lost
 * connection and when the user comes back to the page. The old answer stays while a new one is on its way.
 * `params` null = nothing to ask yet.
 */
export function useAnswer<M extends MethodName>(client: WsClient, method: M, params: MethodParams<M> | null, about: readonly ChangedWhat[]): { data: MethodResult<M> | null; error: string | null; refresh: () => void } {
  const key = JSON.stringify([method, params, about]);
  const [state, setState] = useState<{ data: MethodResult<M> | null; error: string | null }>(() => ({ data: lastAnswer(method, params) ?? null, error: null }));
  const latest = useRef(0);
  /** The newest question that was answered. A later one may still be on its way: with a slow answer, one always is. */
  const answered = useRef(0);
  const connected = useConnection(client) === "open";
  const refresh = useCallback(() => {
    const [m, p, topics] = JSON.parse(key) as [M, MethodParams<M> | null, ChangedWhat[]];
    if (p === null) return;
    const mine = ++latest.current;
    hear(client);
    const mark = answers.mark(topics);
    client.request(m, p).then(
      (data) => {
        if (mine <= answered.current) return;
        answered.current = mine;
        const at = JSON.stringify([m, p]);
        if (topics.length > 0 || AGAIN.has(m)) answers.keep(at, data, topics, mark);
        if (LASTING.has(m)) kept.saveAnswer(at, data);
        setState({ data, error: null });
      },
      (err: unknown) => mine === latest.current && setState((s) => ({ data: s.data, error: plainError(err) })),
    );
  }, [client, key]);
  useEffect(() => {
    if (!connected) return;
    refresh();
    const topics = (JSON.parse(key) as [M, unknown, ChangedWhat[]])[2];
    const off = client.onChanged((what) => what !== null && topics.includes(what) && refresh());
    window.addEventListener("focus", refresh);
    return () => {
      answered.current = ++latest.current;
      off();
      window.removeEventListener("focus", refresh);
    };
  }, [client, key, connected, refresh]);
  return { ...state, refresh };
}

export type Answers<R> = Readonly<Record<string, { data: R | null; error: string | null } | undefined>>;
/** `useAnswer` for several chats at once: the repos one chat works in. An old answer stays while a new one is on its way. */
export function useAnswers<M extends "code.review" | "changes.get" | "comments.list">(client: WsClient, method: M, threadIds: readonly string[], about: readonly ChangedWhat[]): { of: Answers<MethodResult<M>>; refresh: (threadId?: string) => void } {
  const ids = threadIds.join(" ");
  const topics = about.join(" ");
  const keyOf = useCallback((threadId: string) => JSON.stringify([method, { threadId }]), [method]);
  const [of, setOf] = useState<Answers<MethodResult<M>>>(() => Object.fromEntries(threadIds.flatMap((id) => (answers.has(keyOf(id)) ? [[id, { data: answers.get(keyOf(id), true) as MethodResult<M>, error: null }]] : []))));
  const latest = useRef(new Map<string, number>());
  const answered = useRef(new Map<string, number>());
  const connected = useConnection(client) === "open";
  const refresh = useCallback((only?: string) => {
    for (const threadId of only === undefined ? ids.split(" ").filter(Boolean) : [only]) {
      const mine = (latest.current.get(threadId) ?? 0) + 1;
      latest.current.set(threadId, mine);
      const put = (next: (was: { data: MethodResult<M> | null; error: string | null }) => { data: MethodResult<M> | null; error: string | null }) => setOf((s) => ({ ...s, [threadId]: next(s[threadId] ?? { data: null, error: null }) }));
      client.request(method, { threadId } as MethodParams<M>).then(
        (data) => {
          if (mine <= (answered.current.get(threadId) ?? 0)) return;
          answered.current.set(threadId, mine);
          answers.keep(keyOf(threadId), data, [], "");
          put(() => ({ data, error: null }));
        },
        (err: unknown) => mine === latest.current.get(threadId) && put(({ data }) => ({ data, error: plainError(err) })),
      );
    }
  }, [client, method, ids, keyOf]);
  useEffect(() => {
    if (!connected) return;
    const all = () => refresh();
    all();
    const off = client.onChanged((what) => what !== null && topics.split(" ").includes(what) && all());
    window.addEventListener("focus", all);
    const [asked, had] = [latest.current, answered.current];
    return () => {
      for (const [id, n] of asked) (asked.set(id, n + 1), had.set(id, n + 1));
      off();
      window.removeEventListener("focus", all);
    };
  }, [client, connected, refresh, topics]);
  return { of, refresh };
}

/** How wide something is, as it changes. The last width counts while it is not on the screen. */
export function useWidth(el: HTMLElement | null): number {
  const [width, setWidth] = useState(() => innerWidth);
  useEffect(() => {
    if (!el) return;
    const watcher = new ResizeObserver(() => el.clientWidth > 0 && setWidth(el.clientWidth));
    watcher.observe(el);
    return () => watcher.disconnect();
  }, [el]);
  return width;
}

/** The time, moving on twice a minute for "2 min ago", or every `ms`. */
export function useNow(ms = 30_000): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(timer);
  }, [ms]);
  return now;
}

/** What the server says about the repo's own Claude settings. Looks again when the user comes back: the files may have changed. */
export function useRepoSettings(client: WsClient, project: Project | undefined): { view: RepoSettingsView | null; error: string | null; refresh: () => void; show: (view: RepoSettingsView) => void } {
  const [state, setState] = useState<{ view: RepoSettingsView | null; error: string | null }>({ view: null, error: null });
  const latest = useRef(0);
  const projectId = project?.id;
  const connected = useConnection(client) === "open";
  const show = useCallback((view: RepoSettingsView) => {
    latest.current += 1;
    setState({ view, error: null });
  }, []);
  const refresh = useCallback(() => {
    if (projectId === undefined || !connected) return;
    const mine = ++latest.current;
    client.request("project.settings", { projectId }).then(
      (view) => mine === latest.current && setState({ view, error: null }),
      (err: unknown) => mine === latest.current && setState({ view: null, error: plainError(err) }),
    );
  }, [client, projectId, connected]);
  useEffect(() => {
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      latest.current += 1; // an answer that is still on its way is about another repo
      window.removeEventListener("focus", refresh);
    };
  }, [refresh, project?.updatedAt]);
  return { ...state, refresh, show };
}
