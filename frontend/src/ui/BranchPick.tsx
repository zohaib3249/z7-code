import { useCallback, useEffect, useMemo, useState } from "react";
import type { ChatFrom } from "../../../shared/protocol.ts";
import { branchChoices } from "../logic/newChat.ts";
import type { WsClient } from "../rpc/socket.ts";
import { Button, ErrorText } from "./bits.tsx";
import { useAnswer, useConnection } from "./hooks.ts";
import { useTyped } from "./pages.tsx";

const FEW = 5;

/** The branches of a repo, asked of GitHub again when somebody looks. `repoId` = what the server knows it by. */
export function useBranches(client: WsClient, repoId: string) {
  const [typed, setTyped] = useState("");
  // Each question starts git, so it waits for the last letter. Meanwhile the names that are here already are narrowed.
  const wanted = typed.trim().replace(/\s+/g, "-");
  const search = useTyped(wanted, 200);
  const { data, error } = useAnswer(client, "branches.list", { projectId: repoId, search }, ["branches", "repos"]);
  const list = useMemo(() => data && { ...data, rows: data.rows.filter((r) => r.name.toLowerCase().includes(wanted.toLowerCase())) }, [data, wanted]);
  const connected = useConnection(client) === "open";
  const [checking, setChecking] = useState(true);
  const check = useCallback(() => {
    setChecking(true);
    // What went wrong comes with the list.
    client.request("branches.refresh", { projectId: repoId }).then(
      () => setChecking(false),
      () => setChecking(false),
    );
  }, [client, repoId]);
  useEffect(() => {
    if (connected) check();
  }, [connected, check]);
  return { typed, setTyped, list, error, checking, check, connected, /** Nothing to start from. */ empty: list !== null && list.main === null && !list.plain };
}

/** Where to work: the user's own folder, a new branch, or one that is there. */
export function BranchPick({ branches: { typed, setTyped, list, error, checking, check, connected, empty }, from, onFrom }: { branches: ReturnType<typeof useBranches>; from: ChatFrom; onFrom: (from: ChatFrom) => void }) {
  const [all, setAll] = useState(false);
  const { choices, more, problem } = list && !empty ? branchChoices(list, typed, from, all ? Infinity : FEW) : { choices: [], more: 0, problem: null };
  return empty ? (
    <section aria-label="Branch" className="flex flex-col items-start gap-3 border-t border-line pt-4">
      <p>This repo is empty. Add a first file on GitHub, for example a README, or make a first commit in its folder.</p>
      <div className="flex flex-wrap gap-2">
        {list!.onGitHub && (
          <a href={`https://${list!.onGitHub.host}/${list!.onGitHub.owner}/${list!.onGitHub.name}`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-8 items-center rounded-md border border-edge bg-card px-3 text-sm hover:border-quiet hover:bg-hover">
            Open it on GitHub
          </a>
        )}
        <Button disabled={checking || !connected} onClick={check}>
          {checking ? "Checking…" : "Check again"}
        </Button>
      </div>
    </section>
    ) : (
    <section aria-label="Branch" className="mt-2 flex flex-col gap-1.5">
      <div className="flex items-center gap-3">
        <label htmlFor="branch" className="font-medium">
          Branch
        </label>
        <input
          id="branch"
          value={typed}
          autoComplete="off"
          spellCheck={false}
          placeholder="Search branches or type a new name"
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") setTyped("");
            if (e.key !== "Enter" || !choices[0]) return;
            onFrom(choices[0].from);
            setTyped("");
          }}
          className="field flex-1 text-sm!"
        />
        {checking && connected && <span className="text-xs text-quiet">Asking GitHub…</span>}
      </div>
      {!list && !error && <p className="animate-late py-2 text-sm text-quiet">{connected ? "Loading…" : "The branches show when Z7 Code is connected."}</p>}
      <ErrorText>{error}</ErrorText>
      {problem && <p className="text-sm text-ask">{problem}</p>}
      <div role="group" aria-label="Where to work" className={`rows ${all || typed !== "" ? "max-h-[45vh] overflow-y-auto!" : ""} empty:hidden`}>
        {choices.map((c) => (
          <button
            key={c.key}
            type="button"
            aria-pressed={c.picked}
            onClick={() => {
              onFrom(c.from);
              if (c.key === "typed") setTyped("");
            }}
            className={`grid min-h-9 w-full items-baseline gap-x-3 px-3.5! py-2 text-left sm:grid-cols-[minmax(0,220px)_1fr] ${c.picked ? "bg-picked" : "hover:bg-hover"}`}
          >
            <span className="max-w-full truncate" title={c.title}>
              {c.title}
            </span>
            <span className="text-xs text-quiet">{c.about}</span>
          </button>
        ))}
      </div>
      {list && choices.length === 0 && !problem && <p className="py-2 text-sm text-quiet">No branch with that name.</p>}
      {more > 0 && (
        <button type="button" onClick={() => setAll(true)} disabled={all} className="min-h-8 self-start px-1 text-sm text-quiet enabled:hover:text-ink">
          {all ? `${more} more. Type a part of the name to find them.` : `Show ${more} more`}
        </button>
      )}
    </section>
    );
}
