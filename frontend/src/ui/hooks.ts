import { createContext, use, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ChangedWhat, MethodName, MethodParams, MethodResult, Project, RepoSettingsView } from "../../../shared/protocol.ts";
import { Action, type ActionState } from "../logic/action.ts";
import { Answers as Memory } from "../logic/answers.ts";
import { Asker, chatOf, isAbout, type OnWay, sameOnWay } from "../logic/asking.ts";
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
const AGAIN: ReadonlySet<MethodName> = new Set<MethodName>(["agents.list", "agreed.get", "artifacts.list", "artifacts.writing", "auto.get", "automations.began", "automations.list", "automations.needs", "backups.get", "branches.list", "changes.file", "changes.get", "checklist.counts", "checklist.get", "clone.get", "code.commitFiles", "code.log", "code.review", "code.reviewFile", "code.state", "comments.list", "computer.get", "computer.use", "copies.list", "db.about", "db.databases", "db.logins", "docker.agents", "extensions.list", "guardrails.list", "guardrails.stopped", "helpers.get", "helpers.items", "helpers.list", "inbox.feed", "jira.ticket", "later.list", "limits.chat", "limits.get", "mac.apps", "memory.all", "memory.ofChat", "memory.places", "plans.get", "plugins.list", "preview.has", "programs.list", "providers.list", "pull.changes", "pull.commits", "pull.file", "pull.get", "pull.list", "pull.more", "pull.one", "pull.revisions", "repos.list", "repos.map", "repos.state", "reviews.file", "rules.list", "servers.commands", "servers.list", "sessions.list", "skills.list", "skillsRepo.look", "terminal.list", "thread.context", "thread.has", "thread.money", "thread.usage", "ticket.chats", "ticket.of", "tools.calls", "workflows.get", "workflows.run", "workflows.runs"]);
const answers = new Memory();
const heard = new WeakSet<WsClient>();
/** From the first question on, also for answers no page shows right now. */
function hear(client: WsClient): void {
  if (heard.has(client)) return;
  heard.add(client);
  client.onChanged((what, chats) => answers.changed(what, chats));
}
/** The left list, and what stands beside a chat, are drawn from these too: this device keeps the last ones. */
const LASTING: ReadonlySet<MethodName> = new Set<MethodName>(["auto.get", "checklist.counts", "helpers.list", "pull.get", "repos.list", "thread.has", "ticket.chats", "pull.list", "inbox.feed", "agents.list", "providers.list", "changes.get", "plans.get", "automations.began", "automations.needs", "memory.places", "rules.list", "repos.map"]);
export function lastAnswer<M extends MethodName>(method: M, params: MethodParams<M> | null): MethodResult<M> | undefined {
  const key = JSON.stringify([method, params]);
  if (!answers.has(key) && LASTING.has(method)) {
    const before = kept.answer(key);
    if (before !== undefined) answers.keep(key, before, [], "");
  }
  return answers.get(key, AGAIN.has(method)) as MethodResult<M> | undefined;
}

/** False = this part of the page is there, but something else stands in front of it: it asks for nothing that changes meanwhile. */
export const Seen = createContext(true);
/** Told about also while another window is in front: from these come the notices. */
const UNSEEN: ReadonlySet<MethodName> = new Set<MethodName>(["notices.list"]);
const inFront = () => document.visibilityState === "visible";
const onWay = new WeakMap<WsClient, ReturnType<typeof sameOnWay>>();
/** `own` = see `Asker`. */
function askFor<M extends MethodName>(client: WsClient, method: M, params: MethodParams<M>, topics: readonly ChangedWhat[], own: boolean): OnWay<MethodResult<M>> {
  hear(client);
  const same = onWay.get(client) ?? sameOnWay();
  onWay.set(client, same);
  return same(JSON.stringify([method, params, topics]), answers.mark(topics, chatOf(params)), own, () => client.request(method, params));
}
/** Tells a question when it is to be asked again. Returns how to stop. */
function keepAsking(client: WsClient, asker: Asker, topics: readonly ChangedWhat[], chat: string | null): () => void {
  const back = () => asker.back();
  const off = client.onChanged((what, chats) => isAbout(what, chats, topics, chat) && asker.changed());
  window.addEventListener("focus", back);
  return () => {
    asker.stop();
    off();
    window.removeEventListener("focus", back);
  };
}
/** Calls `tell` now and whenever somebody can see this, or no longer. `back` = the page came to the front again. */
export function useSeen(tell: (seen: boolean, back: boolean) => void, always = false): void {
  const here = use(Seen);
  useEffect(() => {
    const look = (e?: Event) => tell(always || (here && inFront()), e !== undefined && inFront());
    look();
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, [here, tell, always]);
}

/**
 * An answer from the server that is kept fresh: asked again when one of `about` changes, after a lost
 * connection and when the user comes back to the page; when and how often, see `Asker`. The old answer stays while a new
 * one is on its way. `params` null = nothing to ask yet. `refresh` = the user did something: it asks at once.
 */
export function useAnswer<M extends MethodName>(client: WsClient, method: M, params: MethodParams<M> | null, about: readonly ChangedWhat[]): { data: MethodResult<M> | null; error: string | null; refresh: () => void } {
  const key = JSON.stringify([method, params, about]);
  const [state, setState] = useState<{ data: MethodResult<M> | null; error: string | null }>(() => ({ data: lastAnswer(method, params) ?? null, error: null }));
  const latest = useRef(0);
  /** The newest question that was answered. A later one may still be on its way: with a slow answer, one always is. */
  const answered = useRef(0);
  const asker = useRef<Asker | null>(null);
  const seen = useRef(true);
  const connected = useConnection(client) === "open";
  const refresh = useCallback(() => asker.current?.now(), []);
  useEffect(() => {
    const [m, p, topics] = JSON.parse(key) as [M, MethodParams<M> | null, ChangedWhat[]];
    if (!connected || p === null) return;
    const mine = (asker.current = new Asker((own) => {
      const mine = ++latest.current;
      const { mark, answer } = askFor(client, m, p, topics, own);
      return answer.then(
        (data) => {
          if (mine <= answered.current) return true;
          answered.current = mine;
          const at = JSON.stringify([m, p]);
          if (topics.length > 0 || AGAIN.has(m)) answers.keep(at, data, topics, mark, chatOf(p));
          if (LASTING.has(m)) kept.saveAnswer(at, data);
          setState({ data, error: null });
          return true;
        },
        (err: unknown) => {
          if (mine === latest.current) setState((s) => ({ data: s.data, error: plainError(err) }));
          return false;
        },
      );
    }));
    mine.see(seen.current);
    mine.now();
    const stop = keepAsking(client, mine, topics, chatOf(p));
    return () => {
      answered.current = ++latest.current;
      stop();
      asker.current = null;
    };
  }, [client, key, connected]);
  useSeen(
    useCallback((is: boolean, back: boolean) => {
      seen.current = is;
      asker.current?.see(is);
      if (back) asker.current?.back();
    }, []),
    UNSEEN.has(method),
  );
  return { ...state, refresh };
}

export type Answers<R> = Readonly<Record<string, { data: R | null; error: string | null } | undefined>>;
/** `useAnswer` for several chats at once: the repos one chat works in. An old answer stays while a new one is on its way. */
export function useAnswers<M extends "code.review" | "changes.get" | "comments.list" | "pull.get">(client: WsClient, method: M, threadIds: readonly string[], about: readonly ChangedWhat[]): { of: Answers<MethodResult<M>>; refresh: (threadId?: string) => void } {
  const ids = threadIds.join(" ");
  const topics = about.join(" ");
  const keyOf = useCallback((threadId: string) => JSON.stringify([method, { threadId }]), [method]);
  const [of, setOf] = useState<Answers<MethodResult<M>>>(() => Object.fromEntries(threadIds.flatMap((id) => {
    const last = lastAnswer(method, { threadId: id } as MethodParams<M>);
    return last === undefined ? [] : [[id, { data: last, error: null }]];
  })));
  const latest = useRef(new Map<string, number>());
  const answered = useRef(new Map<string, number>());
  const askers = useRef(new Map<string, Asker>());
  const seen = useRef(true);
  const connected = useConnection(client) === "open";
  const refresh = useCallback((only?: string) => {
    for (const [id, asker] of askers.current) if (only === undefined || only === id) asker.now();
  }, []);
  useEffect(() => {
    if (!connected) return;
    const about = topics.split(" ").filter(Boolean) as ChangedWhat[];
    const stops = ids.split(" ").filter(Boolean).map((threadId) => {
      const asker = new Asker((own) => {
        const mine = (latest.current.get(threadId) ?? 0) + 1;
        latest.current.set(threadId, mine);
        const put = (next: (was: { data: MethodResult<M> | null; error: string | null }) => { data: MethodResult<M> | null; error: string | null }) => setOf((s) => ({ ...s, [threadId]: next(s[threadId] ?? { data: null, error: null }) }));
        return askFor(client, method, { threadId } as MethodParams<M>, about, own).answer.then(
          (data) => {
            if (mine <= (answered.current.get(threadId) ?? 0)) return true;
            answered.current.set(threadId, mine);
            answers.keep(keyOf(threadId), data, [], "");
            if (LASTING.has(method)) kept.saveAnswer(keyOf(threadId), data);
            put(() => ({ data, error: null }));
            return true;
          },
          (err: unknown) => {
            if (mine === latest.current.get(threadId)) put(({ data }) => ({ data, error: plainError(err) }));
            return false;
          },
        );
      });
      askers.current.set(threadId, asker);
      asker.see(seen.current);
      asker.now();
      return keepAsking(client, asker, about, threadId);
    });
    const [all, asked, had] = [askers.current, latest.current, answered.current];
    return () => {
      for (const [id, n] of asked) (asked.set(id, n + 1), had.set(id, n + 1));
      for (const stop of stops) stop();
      all.clear();
    };
  }, [client, connected, method, ids, keyOf, topics]);
  useSeen(
    useCallback((is: boolean, back: boolean) => {
      seen.current = is;
      for (const asker of askers.current.values()) {
        asker.see(is);
        if (back) asker.back();
      }
    }, []),
  );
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
    const tick = () => !document.hidden && setNow(Date.now());
    const timer = setInterval(tick, ms);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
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
