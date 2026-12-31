import { useState } from "react";
import type { FreeBranch, OpenPull } from "../../../../shared/team.ts";
import { many } from "../../logic/pull.ts";
import { age } from "../../logic/sidebar.ts";
import { visible } from "../../logic/tools.ts";
import { Button, ErrorText, IconButton, Pill, TextField } from "../bits.tsx";
import { useAction, useAnswer, useNow } from "../hooks.ts";
import { type Part, State } from "./PullParts.tsx";

const WHERE: Record<FreeBranch["where"], string> = { here: "Only on this computer", github: "On GitHub", both: "Here and on GitHub" };
/** From so many rows on there is a field to search them. */
const SEARCH_FROM = 9;

/** The open pull requests of the repo and its branches without one. */
export function AllPulls({ client, threadId, repo, own, open, make }: Part & { /** The number of this chat's. */ own: number | null; open: (number: number) => void; make: (branch: string | null) => void }) {
  const { data, error, refresh } = useAnswer(client, "pull.list", { threadId, repo }, ["pulls"]);
  const [typed, setTyped] = useState("");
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
  const pulls = data.open.filter((p) => has(`${p.number} ${p.title} ${p.branch} ${p.author}`));
  const branches = data.branches.filter((b) => has(`${b.name} ${b.subject} ${b.by}`));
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
      {data.open.length + data.branches.length >= SEARCH_FROM && <TextField type="search" aria-label="Find a pull request or branch" placeholder="Find by title, branch or name" value={typed} onChange={(e) => setTyped(e.target.value)} />}
      <section aria-label="Open pull requests" className="flex flex-col gap-2">
        <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-medium">Open pull requests</h2>
          <span className="flex items-center gap-1.5">
            <IconButton icon="refresh" label="Get the newest from GitHub" disabled={again.phase !== "ready"} className={again.phase !== "ready" ? "motion-safe:animate-spin" : ""} onClick={() => void again.run(() => client.request("pull.again", { threadId, repo }).then(refresh))} />
            {data.mayPush !== false && <Button onClick={() => make(null)}>New pull request</Button>}
          </span>
        </div>
        {pulls.length === 0 ? <p className="rows px-4 py-3 text-sm text-quiet">{typed.trim() !== "" ? "None fits what you typed." : data.problem ? "They could not be loaded." : "None is open in this repo."}</p> : (
          <ul className="rows">
            {pulls.map((p) => (
              <PullRow key={p.number} p={p} main={data.main} own={p.number === own} now={now} open={() => open(p.number)} />
            ))}
          </ul>
        )}
        {data.more > 0 && <p className="text-sm text-quiet">{many(data.more, "older one")} {data.more === 1 ? "is" : "are"} not listed. Look at them on GitHub.</p>}
      </section>
      <section aria-label="Branches without a pull request" className="flex flex-col gap-2">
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
        {data.moreBranches > 0 && <p className="text-sm text-quiet">{many(data.moreBranches, "older branch", "older branches")} {data.moreBranches === 1 ? "is" : "are"} not listed.</p>}
        {data.mayPush === false && <p className="text-sm text-quiet">Your account may only read this repo, so it can't open a pull request from its branches.</p>}
      </section>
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
