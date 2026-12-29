import { useState } from "react";
import type { RepoName } from "../../../shared/protocol.ts";
import { allRows, inRepo, needCount, onCount, repoLabel, repoValue } from "../logic/automations.ts";
import type { ChatDraft } from "../logic/newChat.ts";
import { toReview } from "../logic/reviews.ts";
import { AUTO_TABS, type AutoTab, autoTabHref, readAutoPlace } from "../logic/route.ts";
import type { WsClient } from "../rpc/socket.ts";
import { AddOwn } from "../ui/automations/AddOwn.tsx";
import { AutomationCard } from "../ui/automations/AutomationCard.tsx";
import { Connected } from "../ui/automations/Connected.tsx";
import { PullCard, Room } from "../ui/automations/PullCard.tsx";
import { Runs } from "../ui/automations/Runs.tsx";
import { Blank, Button, ErrorText, Link } from "../ui/bits.tsx";
import { Select } from "../ui/Select.tsx";
import { goTo, useAnswer, useConnection } from "../ui/hooks.ts";
import { Icon } from "../ui/icons.tsx";
import { TicketCard } from "../ui/jira/TicketCard.tsx";

type Props = { client: WsClient; rest: string[]; draftOf: (about: string) => ChatDraft };
const TAB: Record<AutoTab, string> = { rules: "Automations", activity: "Activity", pulls: "Pull requests", tickets: "Tickets" };
const PICK = {
  pulls: ["Pick a pull request", "You see what was said there, how its checks are, and you can let the Reviewer read it for you."],
  tickets: ["Pick a ticket", "You see what is asked and what was said, and you can start a chat that works on it."],
} as const;

/** What agents start by themselves, what they did, and the tickets and pull requests they and the user work on. */
export function Automations({ client, rest, draftOf }: Props) {
  const list = useAnswer(client, "automations.list", {}, ["automations", "decisions"]);
  const tree = useAnswer(client, "automations.connected", {}, ["automations", "decisions", "jira", "tickets", "repos"]);
  const repoList = useAnswer(client, "repos.list", {}, ["repos"]);
  const agents = useAnswer(client, "agents.list", { projectId: null }, ["agents"]).data?.agents ?? [];
  const connected = useConnection(client) === "open";
  const [repo, setRepo] = useState<RepoName | null>(null);
  const { tab, key } = readAutoPlace(rest);

  const known = new Map<string, RepoName>();
  for (const r of [...(repoList.data?.local.flatMap((l) => (l.github ? [l.github] : [])) ?? []), ...(tree.data?.github.flatMap((a) => a.repos.map((x) => x.repo)) ?? []), ...(repoList.data?.remote ?? [])]) if (!known.has(repoValue(r).toLowerCase())) known.set(repoValue(r).toLowerCase(), { host: r.host, owner: r.owner, name: r.name });
  const repos = [...known.values()];
  const lists = { repos, agents };
  const rows = tree.data ? allRows(tree.data) : [];
  const waits: Partial<Record<AutoTab, number>> = { pulls: needCount(rows.filter((r) => r.kind === "pull")), tickets: needCount(rows.filter((r) => r.kind === "ticket")) };
  const working = list.data?.runs.filter((r) => r.state === "working" || r.state === "waiting").length ?? 0;
  const next = tree.data ? (toReview(rows, tree.data.opened).find((r) => r.key !== key) ?? null) : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className={`${key ? "max-lg:hidden" : ""} shrink-0 border-b border-line px-4 md:px-6`}>
        <div className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1">
          <h1 className="flex-1 text-lg font-medium">Automations</h1>
          {tab !== "tickets" && repos.length > 1 && <Select aria-label="Which repo" value={repoValue(repo)} onPick={(v) => setRepo(repos.find((r) => repoValue(r) === v) ?? null)} options={[{ value: "", label: "All repos" }, ...repos.map((r) => ({ value: repoValue(r), label: repoLabel(r, repos) }))]} className="max-w-52" />}
        </div>
        <nav aria-label="Parts of this page" className="tabs -mb-px border-b-0!">
          {AUTO_TABS.map((t) => (
            <Link key={t} href={autoTabHref(t)} aria-current={t === tab ? "page" : undefined}>
              {TAB[t]}
              {(waits[t] ?? 0) > 0 && (
                <span title="Waits for you" className="text-xs text-ask tabular-nums">
                  {waits[t]}
                </span>
              )}
              {t === "activity" && working > 0 && <span className="text-xs text-good tabular-nums">{working}</span>}
            </Link>
          ))}
        </nav>
      </header>
      {tab === "rules" || tab === "activity" ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-[860px] flex-col gap-7 px-4 py-6 md:px-8">
            {!list.data ? (
              list.error ? (
                <div className="flex flex-col items-start gap-2">
                  <ErrorText>{list.error}</ErrorText>
                  <Button onClick={list.refresh}>Try again</Button>
                </div>
              ) : (
                <p className="text-quiet">Loading…</p>
              )
            ) : tab === "rules" ? (
              <>
                <AddOwn client={client} lists={lists} connected={connected} />
                <section aria-label="Automations" className="flex flex-col gap-2.5">
                  <div className="flex flex-wrap items-baseline gap-x-3 px-1">
                    <h2 className="font-medium">Start by themselves</h2>
                    <p className="text-sm text-quiet">{onCount([list.data.mention, ...list.data.automations])}. They never merge.</p>
                  </div>
                  <ul className="rows">
                    {[list.data.mention, ...list.data.automations]
                      .filter((a) => inRepo(repo, a.repo))
                      .map((a) => (
                        <AutomationCard key={a.id} client={client} a={a} lists={lists} connected={connected} />
                      ))}
                  </ul>
                </section>
              </>
            ) : (
              <Runs client={client} runs={list.data.runs.filter((r) => inRepo(repo, r.repo))} connected={connected} />
            )}
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          <section aria-label={TAB[tab]} className={`${key ? "hidden lg:block" : ""} w-full shrink-0 overflow-y-auto border-line px-2.5 py-3 lg:w-[340px] lg:border-r`}>
            {tree.data ? (
              <Connected client={client} all={tree.data} part={tab} repo={repo} picked={key} connected={connected} />
            ) : tree.error ? (
              <div className="flex flex-col items-start gap-2 px-2.5">
                <ErrorText>{tree.error}</ErrorText>
                <Button onClick={tree.refresh}>Try again</Button>
              </div>
            ) : (
              <p className="px-2.5 text-quiet">Loading…</p>
            )}
          </section>
          <section aria-label="Opened" className={`${key ? "" : "hidden lg:flex"} min-w-0 flex-1 flex-col overflow-y-auto [overflow-anchor:none]`}>
            {key === null ? (
              <Blank title={PICK[tab][0]}>
                <p className="max-w-sm text-balance text-quiet">{PICK[tab][1]}</p>
              </Blank>
            ) : (
              <>
                <Link href={autoTabHref(tab)} className="inline-flex min-h-10 items-center gap-1.5 self-start px-4 text-sm text-quiet hover:text-ink lg:hidden">
                  <Icon name="right" size={14} className="rotate-180" />
                  {TAB[tab]}
                </Link>
                {tab === "tickets" ? (
                  <Room key={key} alone>
                    <TicketCard client={client} id={key.slice("ticket:".length)} connected={connected} close={() => goTo(autoTabHref(tab))} />
                  </Room>
                ) : (
                  <PullCard key={key} client={client} id={key} alone connected={connected} close={() => goTo(autoTabHref(tab))} next={next} draftOf={draftOf} />
                )}
              </>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
