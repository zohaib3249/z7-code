import { useCallback, useEffect, useState } from "react";
import type { InnerPull, PullView, RepoPulls } from "../../../../shared/team.ts";
import { plainError } from "../../logic/errors.ts";
import { groupsOf, isSeveral, many, type RepoGroup, reposOf } from "../../logic/pull.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText, Pill } from "../bits.tsx";
import { useConnection, useNow } from "../hooks.ts";
import { KindPick, PastPulls, type PullKind, PullRow } from "./AllPulls.tsx";

const AGAIN_MS = 60_000;
interface Got {
  key: string;
  lists: Record<string, RepoPulls>;
  problems: Record<string, string>;
}

/** All open pull requests of every repo in the chat's folder. Null = not known yet. */
export function useGroups(client: WsClient, threadId: string, view: PullView | null): { groups: RepoGroup[] | null; /** Repos that are still being asked. */ left: number; problem: string | null; refresh: () => void } {
  const repos = view === null ? [] : view.inner.length === 0 ? [{ path: "", can: view.not === null, commits: view.here?.commits ?? 0, unsaved: view.here?.unsaved ?? 0, pull: view.pull }] : reposOf(view);
  const key = view === null ? null : JSON.stringify([threadId, repos.filter((r) => r.can).map((r) => r.path)]);
  const [got, setGot] = useState<Got | null>(null);
  const connected = useConnection(client) === "open";
  const refresh = useCallback(() => {
    if (key === null) return;
    const [id, paths] = JSON.parse(key) as [string, string[]];
    // Each shows as soon as it is there: a slow one, or one that can't be read, doesn't hold up the others.
    const put = (repo: string, list: RepoPulls | null, problem: string | null) =>
      setGot((was) => {
        const { lists, problems }: Got = was?.key === key ? was : { key, lists: {}, problems: {} };
        const { [repo]: _, ...rest } = problems;
        return { key, lists: list ? { ...lists, [repo]: list } : lists, problems: problem === null ? rest : { ...rest, [repo]: problem } };
      });
    for (const repo of paths) client.request("pull.list", { threadId: id, repo }).then((list) => put(repo, list, null), (err: unknown) => put(repo, null, plainError(err)));
  }, [client, key]);
  useEffect(() => {
    if (!connected) return;
    refresh();
    const off = client.onChanged((what) => what === "pulls" && refresh());
    const timer = setInterval(() => document.visibilityState === "visible" && refresh(), AGAIN_MS);
    return () => {
      off();
      clearInterval(timer);
    };
  }, [client, connected, refresh]);
  const mine: Got = got !== null && got.key === key ? got : { key: "", lists: {}, problems: {} };
  const groups = groupsOf(repos, mine.lists);
  const left = repos.filter((r) => r.can && !mine.lists[r.path] && mine.problems[r.path] === undefined).length;
  // Whether there are several is only known when all are there, or when there are already.
  return { groups: key === null || (left > 0 && !isSeveral(groups)) ? null : groups, left, problem: Object.values(mine.problems)[0] ?? null, refresh };
}

export function StartList({ client, threadId, kind, setKind, groups, left, problem, repos, own, refresh, open, all }: { client: WsClient; threadId: string; kind: PullKind; setKind: (kind: PullKind) => void; groups: readonly RepoGroup[]; left: number; problem: string | null; repos: readonly InnerPull[]; /** The number of this chat's in the repo itself. */ own: number | null; refresh: () => void; /** Null = the one of this chat there. */ open: (path: string, number: number | null) => void; all: (path: string) => void }) {
  const now = useNow();
  const count = groups.reduce((n, g) => n + g.open.length + g.more, 0);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-5 py-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 role="status" className="text-base font-medium">
          {kind !== "open" ? "Pull requests" : count === 0 ? "No pull request is open" : many(count, "open pull request")}
        </h2>
        <KindPick kind={kind} pick={setKind} />
      </div>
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
            {kind !== "open" ? (
              <PastPulls client={client} threadId={threadId} repo={g.path} kind={kind} main={g.main} own={mine} now={now} open={(n) => open(g.path, n === mine ? null : n)} />
            ) : g.own === null && g.open.length === 0 ? (
              <p className="rows px-4 py-3 text-sm text-quiet">None is open here.</p>
            ) : (
              <ul className="rows">
                {g.own && <OwnRow own={g.own} open={() => open(g.path, null)} />}
                {g.open.map((p) => (
                  <PullRow key={p.number} p={p} main={g.main} own={p.number === mine} now={now} open={() => open(g.path, p.number === mine ? null : p.number)} />
                ))}
              </ul>
            )}
            {kind === "open" && g.more > 0 && (
              <Button look="quiet" className="-ml-3 self-start" aria-label={`Show all open pull requests of ${g.name}`} onClick={() => all(g.path)}>
                Show all ({g.more.toLocaleString("en")} more)
              </Button>
            )}
          </section>
        );
      })}
      {left > 0 && <p className="text-sm text-quiet">Looking at {many(left, "more repo")}…</p>}
      {problem && (
        <div className="flex flex-wrap items-center gap-2">
          <ErrorText>{problem}</ErrorText>
          <Button look="quiet" onClick={refresh}>
            Try again
          </Button>
        </div>
      )}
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
