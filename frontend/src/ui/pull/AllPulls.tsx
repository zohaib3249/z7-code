import { useState } from "react";
import type { FreeBranch, OpenPull } from "../../../../shared/team.ts";
import { rowsOf } from "../../logic/pages.ts";
import { age } from "../../logic/sidebar.ts";
import { visible } from "../../logic/tools.ts";
import { Bones, Button, ErrorText, IconButton, Pill, TextField } from "../bits.tsx";
import { useAction, useAnswer, useNow } from "../hooks.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { MorePages, usePages, useTyped } from "../pages.tsx";
import { type Part, State } from "./PullParts.tsx";

const WHERE: Record<FreeBranch["where"], string> = { here: "Only on this computer", github: "On GitHub", both: "Here and on GitHub" };
/** From so many rows on there is a field to search them. */
const SEARCH_FROM = 9;
/** Branches with each press. */
const STEP = 30;

export type PullKind = OpenPull["state"];
const KINDS: Record<PullKind, { title: string; none: string }> = {
  open: { title: "Open", none: "None is open in this repo." },
  merged: { title: "Merged", none: "None was merged in this repo yet." },
  closed: { title: "Closed", none: "None was closed without being merged." },
};
export const KindPick = ({ kind, pick }: { kind: PullKind; pick: (kind: PullKind) => void }) => (
  <div role="group" aria-label="Which pull requests to show" className="segments">
    {(Object.keys(KINDS) as PullKind[]).map((k) => (
      <button key={k} type="button" aria-pressed={kind === k} onClick={() => pick(k)}>
        {KINDS[k].title}
      </button>
    ))}
  </div>
);

/** The merged or the closed ones, the last changed first. */
export function PastPulls({ client, threadId, repo, kind, find = "", main, own, now, open }: { client: WsClient; threadId: string; repo: string; kind: PullKind; find?: string; main: string; own: number | null; now: number; open: (number: number) => void }) {
  const at = { threadId, repo, state: kind, find };
  const { data, error, refresh } = useAnswer(client, "pull.more", { ...at, after: null }, ["pulls"]);
  const first = data?.find === find && data.open.every((p) => p.state === kind) ? data : null;
  const list = usePages(JSON.stringify(at), first, (after) => client.request("pull.more", { ...at, after }), (p) => p.next);
  const pulls = rowsOf(list.pages, (p) => p.open, (p) => p.number);
  if (error !== null && list.pages.length === 0)
    return (
      <div className="flex flex-wrap items-center gap-2">
        <ErrorText>{error}</ErrorText>
        <Button look="quiet" onClick={refresh}>
          Try again
        </Button>
      </div>
    );
  if (list.pages.length === 0) return <Bones />;
  return (
    <>
      {pulls.length === 0 ? <p className="rows px-4 py-3 text-sm text-quiet">{find !== "" ? "None fits what you typed." : KINDS[kind].none}</p> : (
        <ul className="rows">
          {pulls.map((p) => (
            <PullRow key={p.number} p={p} main={main} own={p.number === own} now={now} open={() => open(p.number)} />
          ))}
        </ul>
      )}
      <MorePages of={list} className="-ml-3">Show more</MorePages>
    </>
  );
}

/** The pull requests of the repo and its branches without one. */
export function AllPulls({ client, threadId, repo, kind, setKind, own, open, make }: Part & { kind: PullKind; setKind: (kind: PullKind) => void; /** The number of this chat's. */ own: number | null; open: (number: number) => void; make: (branch: string | null) => void }) {
  const { data, error, refresh } = useAnswer(client, "pull.list", { threadId, repo }, ["pulls"]);
  const [typed, setTyped] = useState("");
  const find = useTyped(typed.trim(), 300);
  const list = usePages(JSON.stringify([threadId, repo]), data, (after) => client.request("pull.more", { threadId, repo, find: "", after }).then(({ open, next }) => ({ ...data!, open, next })), (p) => p.next ?? null);
  // All are here: then there is nothing to look for on GitHub.
  const away = typed.trim() !== "" && find !== "" && list.more;
  const search = useAnswer(client, "pull.more", away ? { threadId, repo, find, after: null } : null, ["pulls"]);
  const answer = away && search.data?.find === find ? search.data : null;
  const found = usePages(find, answer, (after) => client.request("pull.more", { threadId, repo, find, after }), (p) => p.next);
  const [most, setMost] = useState(STEP);
  const further = most > STEP || (find !== "" && (data?.moreBranches ?? 0) > 0);
  const wide = useAnswer(client, "pull.branches", further ? { threadId, repo, find, most } : null, ["pulls"]);
  const now = useNow();
  const again = useAction({ again: true });
  if (!data) {
    return error ? (
      <div className="flex flex-col items-start gap-2 px-5 py-5">
        <ErrorText>{error}</ErrorText>
        <Button onClick={refresh}>Try again</Button>
      </div>
    ) : (
      <p className="px-5 py-5 text-quiet">Loading…</p>
    );
  }
  const has = (words: string) => typed.trim().toLowerCase().split(/\s+/).every((w) => words.toLowerCase().includes(w));
  const here = rowsOf(list.pages, (p) => p.open, (p) => p.number);
  // GitHub finds other forms of a word too, so what it says is not looked through again.
  const pulls = rowsOf([here.filter((p) => has(`${p.number} ${p.title} ${p.branch} ${p.author}`)), ...(answer && find === typed.trim() ? found.pages.map((p) => p.open) : [])], (p) => p, (p) => p.number);
  const looking = typed.trim() !== "" && list.more && (find !== typed.trim() || (answer === null && search.error === null));
  const { moreBranches } = (further ? wide.data : null) ?? data;
  const branches = rowsOf([data, ...(further && wide.data ? [wide.data] : [])], (p) => p.branches, (b) => b.name).filter((b) => has(`${b.name} ${b.subject} ${b.by}`));
  return (
    <div className="flex flex-col gap-6 px-5 py-5">
      <ErrorText>{again.error}</ErrorText>
      {data.problem && (
        <div className="flex flex-wrap items-center gap-2">
          <ErrorText>{data.problem}</ErrorText>
          <Button look="quiet" onClick={refresh}>
            Try again
          </Button>
        </div>
      )}
      <section aria-label={`${KINDS[kind].title} pull requests`} className="flex flex-col gap-2">
        <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
          <span className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <h2 className="text-base font-medium">Pull requests</h2>
            <KindPick kind={kind} pick={setKind} />
          </span>
          <span className="flex items-center gap-1.5">
            <IconButton icon="refresh" label="Get the newest from GitHub" disabled={again.phase !== "ready"} className={again.phase !== "ready" ? "motion-safe:animate-spin" : ""} onClick={() => void again.run(() => client.request("pull.again", { threadId, repo }).then(() => (list.restart(), found.restart(), refresh())))} />
            {data.mayPush !== false && <Button onClick={() => make(null)}>New pull request</Button>}
          </span>
        </div>
        {(kind !== "open" || typed !== "" || data.open.length + data.branches.length >= SEARCH_FROM) && <TextField type="search" aria-label="Find a pull request or branch" placeholder="Find by title, branch or name" value={typed} onChange={(e) => (setTyped(e.target.value), setMost(STEP))} />}
        {kind !== "open" ? <PastPulls key={again.phase} client={client} threadId={threadId} repo={repo} kind={kind} find={find} main={data.main} own={own} now={now} open={open} /> : pulls.length === 0 ? <p className="rows px-4 py-3 text-sm text-quiet">{looking ? "Looking on GitHub…" : away && search.error ? "None of those that are loaded fits what you typed." : typed.trim() !== "" ? "None fits what you typed." : data.problem ? "They could not be loaded." : "None is open in this repo."}</p> : (
          <ul className="rows">
            {pulls.map((p) => (
              <PullRow key={p.number} p={p} main={data.main} own={p.number === own} now={now} open={() => open(p.number)} />
            ))}
          </ul>
        )}
        {kind !== "open" ? null : typed.trim() === "" ? (
          <MorePages of={list} className="-ml-3">{`Show more (${Math.max(1, data.open.length + data.more - here.length).toLocaleString("en")} left)`}</MorePages>
        ) : (
          <>
            {looking && pulls.length > 0 && <p className="text-sm text-quiet">Looking on GitHub for more…</p>}
            {away && <ErrorText>{search.error}</ErrorText>}
            {answer && !looking && <MorePages of={found} className="-ml-3">Show more</MorePages>}
          </>
        )}
      </section>
      {kind === "open" && <section aria-label="Branches without a pull request" className="flex flex-col gap-2">
        <h2 className="text-base font-medium">Branches without a pull request</h2>
        {branches.length === 0 ? <p className="rows px-4 py-3 text-sm text-quiet">{typed.trim() !== "" ? "None fits what you typed." : `No other branch has work that ${data.main} doesn't have.`}</p> : (
          <ul className="rows">
            {branches.map((b) => (
              <li key={b.name} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2.5">
                <div className="min-w-[12rem] flex-1">
                  <p className="font-mono text-sm [overflow-wrap:anywhere]">{visible(b.name)}</p>
                  <p className="text-sm text-quiet [overflow-wrap:anywhere]">{visible(b.subject)}</p>
                  <p className="text-sm text-quiet">
                    {visible(b.by)}, {age(b.at, now)}. {WHERE[b.where]}
                  </p>
                </div>
                {data.mayPush !== false && (
                  <Button aria-label={`Create a pull request from ${b.name}`} onClick={() => make(b.name)}>
                    Create pull request
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        {further && <ErrorText>{wide.error}</ErrorText>}
        {moreBranches > 0 && (
          <Button look="quiet" className="-ml-3 self-start" onClick={() => setMost(most + STEP)}>
            Show more ({moreBranches.toLocaleString("en")} left)
          </Button>
        )}
        {data.mayPush === false && <p className="text-sm text-quiet">Your account may only read this repo, so it can't open a pull request from its branches.</p>}
      </section>}
    </div>
  );
}

export const PullRow = ({ p, main, own, now, open }: { p: OpenPull; main: string; own: boolean; now: number; open: () => void }) => (
  <li className="px-0!">
    <button type="button" onClick={open} className="mx-0! flex w-full flex-col gap-0.5 px-4 py-2.5 text-left hover:bg-hover">
      <span className="flex w-full items-start gap-3">
        <span className="min-w-0 flex-1 font-medium [overflow-wrap:anywhere]">{visible(p.title)}</span>
        <State pull={p} />
      </span>
      <span className="text-sm text-quiet [overflow-wrap:anywhere]">
        {p.number}, by {p.mine ? "you" : visible(p.author)}, {age(p.updatedAt, now)}
        {own && (
          <>
            . <Pill tone="busy">This chat</Pill>
          </>
        )}
      </span>
      <span className="font-mono text-xs text-quiet [overflow-wrap:anywhere]">
        {visible(p.branch)}
        {p.base !== main && ` into ${visible(p.base)}`}
        {p.fork && <span className="font-sans"> (in {visible(p.author)}’s copy)</span>}
      </span>
    </button>
  </li>
);
