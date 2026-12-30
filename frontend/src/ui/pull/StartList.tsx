import { useCallback, useEffect, useRef, useState } from "react";
import type { InnerPull, PullView, RepoPulls } from "../../../../shared/team.ts";
import { plainError } from "../../logic/errors.ts";
import { groupsOf, many, type RepoGroup, reposOf } from "../../logic/pull.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText, Pill } from "../bits.tsx";
import { useConnection, useNow } from "../hooks.ts";
import { PullRow } from "./AllPulls.tsx";

const AGAIN_MS = 60_000;

/** All open pull requests of every repo in the chat's folder. Null = not known yet. */
export function useGroups(client: WsClient, threadId: string, view: PullView | null): { groups: RepoGroup[] | null; refresh: () => void } {
  const repos = view === null ? [] : view.inner.length === 0 ? [{ path: "", can: view.not === null, commits: view.here?.commits ?? 0, unsaved: view.here?.unsaved ?? 0, pull: view.pull }] : reposOf(view);
  const key = view === null ? null : JSON.stringify([threadId, repos.filter((r) => r.can).map((r) => r.path)]);
  const [got, setGot] = useState<{ key: string; lists: Record<string, RepoPulls>; problem: string | null } | null>(null);
  const connected = useConnection(client) === "open";
  const latest = useRef(0);
  const refresh = useCallback(() => {
    if (key === null) return;
    const mine = ++latest.current;
    const [id, paths] = JSON.parse(key) as [string, string[]];
    // One that can't be read doesn't hide the others.
    void Promise.all(paths.map((repo) => client.request("pull.list", { threadId: id, repo }).then((list) => [repo, list] as const, (err: unknown) => plainError(err)))).then((all) => {
      if (mine === latest.current) setGot({ key, lists: Object.fromEntries(all.filter((a) => typeof a !== "string")), problem: all.find((a) => typeof a === "string") ?? null });
    });
  }, [client, key]);
  useEffect(() => {
    if (!connected) return;
    refresh();
    const off = client.onChanged((what) => what === "pulls" && refresh());
    const timer = setInterval(() => document.visibilityState === "visible" && refresh(), AGAIN_MS);
    return () => {
      latest.current += 1;
      off();
      clearInterval(timer);
    };
  }, [client, connected, refresh]);
  if (got === null || got.key !== key) return { groups: null, refresh };
  const groups = groupsOf(repos, got.lists);
  return { groups: got.problem === null || groups.length === 0 ? groups : groups.map((g, i) => (i === 0 && g.problem === null ? { ...g, problem: got.problem } : g)), refresh };
}

export function StartList({ groups, repos, own, refresh, open, all }: { groups: readonly RepoGroup[]; repos: readonly InnerPull[]; /** The number of this chat's in the repo itself. */ own: number | null; refresh: () => void; /** Null = the one of this chat there. */ open: (path: string, number: number | null) => void; all: (path: string) => void }) {
  const now = useNow();
  const count = groups.reduce((n, g) => n + g.open.length + g.more, 0);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-5 py-5">
      <h2 role="status" className="text-base font-medium">
        {count === 0 ? "No pull request is open" : many(count, "open pull request")}
      </h2>
      {groups.map((g) => {
        const mine = g.path === "" ? own : (repos.find((r) => r.path === g.path)?.pull?.number ?? null);
        return (
          <section key={g.path} aria-label={g.name} className="flex flex-col gap-2">
            <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
              <h3 className="font-medium">{g.name}</h3>
              <Button look="quiet" aria-label={`Branches of ${g.name}, and a new pull request`} onClick={() => all(g.path)}>
                Branches and new
              </Button>
            </div>
            {g.problem && (
              <div className="flex flex-wrap items-center gap-2">
                <ErrorText>{g.problem}</ErrorText>
                <Button look="quiet" onClick={refresh}>
                  Try again
                </Button>
              </div>
            )}
            {g.own === null && g.open.length === 0 ? (
              <p className="rows px-4 py-3 text-sm text-quiet">None is open here.</p>
            ) : (
              <ul className="rows">
                {g.own && <OwnRow own={g.own} open={() => open(g.path, null)} />}
                {g.open.map((p) => (
                  <PullRow key={p.number} p={p} main={g.main} own={p.number === mine} now={now} open={() => open(g.path, p.number === mine ? null : p.number)} />
                ))}
              </ul>
            )}
            {g.more > 0 && <p className="text-sm text-quiet">{many(g.more, "older one")} {g.more === 1 ? "is" : "are"} not listed. Look at them on GitHub.</p>}
          </section>
        );
      })}
    </div>
  );
}

/** What this chat has there and is in no open pull request. */
const OwnRow = ({ own, open }: { own: InnerPull; open: () => void }) => (
  <li className="px-0!">
    <button type="button" onClick={open} className="mx-0! flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-hover">
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="font-medium">{own.pull ? `Pull request ${own.pull.number}` : "Create pull request"}</span>
        <span className="text-sm text-quiet">
          {own.pull ? "" : `${many(own.commits, "commit")} in no pull request yet. `}
          <Pill tone="busy">This chat</Pill>
        </span>
      </span>
      {own.pull && <Pill tone={own.pull.state === "merged" ? "good" : "quiet"}>{own.pull.state === "merged" ? "Merged" : own.pull.state === "closed" ? "Closed" : "Open"}</Pill>}
    </button>
  </li>
);
