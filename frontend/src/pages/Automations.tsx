import { useEffect, useRef, useState } from "react";
import type { RepoName } from "../../../shared/protocol.ts";
import { allRows, firstRow, inRepo, needCount, needText, onCount, repoLabel, repoValue } from "../logic/automations.ts";
import type { ChatDraft } from "../logic/newChat.ts";
import { readSpot, toReview } from "../logic/reviews.ts";
import { watchedHref, workflowsHref } from "../logic/route.ts";
import type { WsClient } from "../rpc/socket.ts";
import { AddOwn } from "../ui/automations/AddOwn.tsx";
import { AutomationCard, Edit } from "../ui/automations/AutomationCard.tsx";
import { Connected } from "../ui/automations/Connected.tsx";
import { PullCard, Room } from "../ui/automations/PullCard.tsx";
import { Runs } from "../ui/automations/Runs.tsx";
import { Blank, Button, Dialog, ErrorText, Link, PageHead, Pill } from "../ui/bits.tsx";
import { Select } from "../ui/Select.tsx";
import { goTo, useAnswer, useConnection, useQuery } from "../ui/hooks.ts";
import { Icon } from "../ui/icons.tsx";
import { TicketCard } from "../ui/jira/TicketCard.tsx";
import { Workflows } from "../ui/workflows/Workflows.tsx";

type Props = { client: WsClient; rest: string[]; draftOf: (about: string) => ChatDraft };

/** Two pages under one name: what agents do by themselves, and the workflows of the repos. */
export function Automations(props: Props) {
  const flows = props.rest[0] === "workflows";
  const counts = useAnswer(props.client, "workflows.counts", {}, ["workflows"]).data;
  const mark = counts?.failed ? { words: `${counts.failed} failed`, tone: "text-bad" } : counts?.running ? { words: `${counts.running} running`, tone: "text-accent" } : null;
  const tab = (on: boolean) => `flex min-h-10 items-center gap-2 border-b-2 px-1 ${on ? "border-accent font-medium" : "border-transparent text-quiet hover:text-ink"}`;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <nav aria-label="Automations and workflows" className="flex shrink-0 gap-5 border-b border-line px-5">
        <Link href={watchedHref(null)} aria-current={flows ? undefined : "page"} className={tab(!flows)}>
          Automations
        </Link>
        <Link href={workflowsHref()} aria-current={flows ? "page" : undefined} className={tab(flows)}>
          Workflows
          {mark && <span className={`text-xs font-normal ${mark.tone}`}>{mark.words}</span>}
        </Link>
      </nav>
      {flows ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <Workflows client={props.client} rest={props.rest.slice(1)} draftOf={props.draftOf} />
        </div>
      ) : (
        <Own {...props} />
      )}
    </div>
  );
}

/** Everything the user is part of, and the work agents start because of it. */
function Own({ client, rest, draftOf }: Props) {
  const list = useAnswer(client, "automations.list", {}, ["automations", "decisions"]);
  const tree = useAnswer(client, "automations.connected", {}, ["automations", "decisions", "jira", "tickets", "repos"]);
  const repoList = useAnswer(client, "repos.list", {}, ["repos"]);
  const agents = useAnswer(client, "agents.list", { projectId: null }, ["agents"]).data?.agents ?? [];
  const connected = useConnection(client) === "open";
  const inCode = readSpot(useQuery()) !== null;
  const [repo, setRepo] = useState<RepoName | null>(null);
  const [closed, setClosed] = useState(false);
  /** Shown without a click. It stays when the user has answered it, so they see what became of it. */
  const [first, setFirst] = useState<string | null>(null);
  /** On a phone the tree is folded once something is picked, or when nothing in it waits. `on` = what was picked when the user folded it. */
  const [unfolded, setUnfolded] = useState<{ on: string | undefined; tall: boolean } | null>(null);
  /** Under an open review the automations are folded: it is what the page is about. */
  const [below, setBelow] = useState(false);
  const [mention, setMention] = useState(false);

  const known = new Map<string, RepoName>();
  for (const r of [...(repoList.data?.local.flatMap((l) => (l.github ? [l.github] : [])) ?? []), ...(tree.data?.github.flatMap((a) => a.repos.map((x) => x.repo)) ?? []), ...(repoList.data?.remote ?? [])]) if (!known.has(repoValue(r).toLowerCase())) known.set(repoValue(r).toLowerCase(), { host: r.host, owner: r.owner, name: r.name });
  const repos = [...known.values()];
  const lists = { repos, agents };
  const isPicked = rest[0] !== undefined;
  const waits = tree.data && !isPicked && !closed ? (firstRow(tree.data)?.key ?? null) : null;
  if (first === null && waits !== null) setFirst(waits);
  const picked = rest[0] ?? (closed ? null : (first ?? waits));

  const rows = tree.data ? allRows(tree.data) : [];
  const isReview = isPicked && (inCode || rows.some((r) => r.key === picked && r.review === "ready"));
  const next = tree.data ? (toReview(rows, tree.data.opened).find((r) => r.key !== picked) ?? null) : null;

  // Picked far down the page, it would open out of sight.
  const top = useRef<HTMLDivElement>(null);
  const ready = list.data !== null && list.data !== undefined;
  useEffect(() => {
    if (rest[0] !== undefined && ready) top.current?.scrollIntoView({ block: "start" });
  }, [rest[0], ready]);

  if (!list.data) {
    return (
      <Blank title={list.error ? "The automations can’t be shown" : "Loading…"}>
        <ErrorText>{list.error}</ErrorText>
        {list.error && <Button onClick={list.refresh}>Try again</Button>}
      </Blank>
    );
  }
  const { automations, runs } = list.data;
  const needs = tree.data?.needYou ?? 0;
  const inTree = needCount(rows);
  const tall = unfolded && unfolded.on === rest[0] ? unfolded.tall : !isPicked && inTree > 0;
  const close = () => {
    setClosed(true);
    if (rest[0] !== undefined) goTo(watchedHref(null));
  };
  const folded = isReview && !below;
  /** `alone` = it stands above everything and has its own edges. */
  const one = (key: string, alone: boolean) =>
    key.startsWith("ticket:") ? (
      <Room key={key} alone={alone}>
        <TicketCard client={client} id={key.slice("ticket:".length)} connected={connected} close={close} />
      </Room>
    ) : (
      <PullCard key={key} client={client} id={key} alone={alone} connected={connected} close={close} next={next} draftOf={draftOf} />
    );
  // Not anchored: else the browser holds on to what stands below while the picked one loads, and its beginning is out of sight.
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto [overflow-anchor:none] lg:flex-row lg:overflow-hidden">
      <section aria-label="Connected" className="flex shrink-0 flex-col gap-2.5 border-line px-2.5 py-3 max-lg:border-b lg:w-[320px] lg:overflow-y-auto lg:border-r lg:py-4 xl:w-[340px]">
        <div className="flex items-center gap-2 px-2.5">
          <button type="button" aria-expanded={tall} onClick={() => setUnfolded({ on: rest[0], tall: !tall })} className="flex min-h-8 flex-1 items-center gap-2 text-left text-base font-medium lg:hidden">
            <Icon name="right" size={12} className={`text-quiet transition-transform ${tall ? "rotate-90" : ""}`} />
            Connected
          </button>
          <h2 className="flex-1 text-base font-medium max-lg:hidden">Connected</h2>
        </div>
        <div className={`flex flex-col gap-2.5 ${tall ? "" : "max-lg:hidden"}`}>
          {tree.data ? (
            <Connected client={client} all={tree.data} mention={list.data.mention} onEditMention={() => setMention(true)} repo={repo} picked={picked} connected={connected} />
          ) : tree.error ? (
            <div className="flex flex-col items-start gap-2 px-2.5">
              <ErrorText>{tree.error}</ErrorText>
              <Button onClick={tree.refresh}>Try again</Button>
            </div>
          ) : (
            <p className="px-2.5 text-quiet">Loading…</p>
          )}
        </div>
      </section>
      <div className="min-w-0 flex-1 [overflow-anchor:none] lg:overflow-y-auto">
        <div ref={top} />
        {isPicked && picked !== null && one(picked, true)}
        <div className={`mx-auto flex w-full max-w-[860px] flex-col gap-7 px-4 pt-5 pb-10 md:px-8 ${isPicked ? "md:pt-7" : "md:pt-10"}`}>
          <PageHead title="Automations" about="Work that agents start without you. They never merge.">
            {isReview && (
              <Button aria-expanded={below} onClick={() => setBelow(!below)}>
                <Icon name="right" size={12} className={`transition-transform ${below ? "rotate-90" : ""}`} />
                {below ? "Hide them" : "Show them"}
              </Button>
            )}
            {!folded && <Select aria-label="Which repo" value={repoValue(repo)} onPick={(v) => setRepo(repos.find((r) => repoValue(r) === v) ?? null)} options={[{ value: "", label: "All repos" }, ...repos.map((r) => ({ value: repoValue(r), label: repoLabel(r, repos) }))]} className="max-w-52" />}
            {needs > 0 && <Pill tone="ask">{needText(needs)}</Pill>}
            <Pill tone={automations.some((a) => a.on) ? "good" : "quiet"}>{onCount(automations)}</Pill>
          </PageHead>
          {!isPicked && picked !== null && one(picked, false)}
          {!folded && (
            <>
              <section aria-label="Automations" className="flex flex-col gap-3">
                {automations.every((a) => !a.on) && <p className="px-1 text-sm text-quiet">Everything is off. Agents that you turn on start by themselves and use up your limits; what they do stands below and in the Inbox.</p>}
                <ul className="rows">
                  {automations
                    .filter((a) => inRepo(repo, a.repo))
                    .map((a) => (
                      <AutomationCard key={a.id} client={client} a={a} lists={lists} connected={connected} />
                    ))}
                </ul>
              </section>
              <Runs client={client} runs={runs.filter((r) => inRepo(repo, r.repo))} connected={connected} />
              <AddOwn client={client} lists={lists} connected={connected} />
            </>
          )}
        </div>
      </div>
      {mention && (
        <Dialog title={list.data.mention.title} onClose={() => setMention(false)}>
          <div className="overflow-y-auto p-4">
            <Edit client={client} a={list.data.mention} lists={lists} connected={connected} done={() => setMention(false)} />
          </div>
        </Dialog>
      )}
    </div>
  );
}
