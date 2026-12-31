import { useState } from "react";
import type { AgentRef, AgentRow, SkillPlace } from "../../../shared/protocol.ts";
import { HREF } from "../logic/route.ts";
import type { WsClient } from "../rpc/socket.ts";
import { Bones, ButtonLink, ErrorText } from "../ui/bits.tsx";
import { goTo, useAnswer } from "../ui/hooks.ts";
import { useSearched } from "../ui/long.tsx";
import { AgentEditor } from "../ui/skills/AgentEditor.tsx";
import { Columns, Group, NO_REPO, Pick, RepoTitle, SkillsFrame, useSkillsRepo } from "../ui/skills/frame.tsx";
import { NoPagesYet } from "../ui/skills/FirstPages.tsx";
import { MakeAgent } from "../ui/skills/MakeAgent.tsx";

const LOCAL: readonly SkillPlace[] = ["teamRepo", "repo"];

/** `rest`: the repo, then `new` or the place and name of an agent. */
export function Agents({ client, rest }: { client: WsClient; rest: string[] }) {
  const { repo, problem } = useSkillsRepo(client, "agents", rest[0]);
  const list = useAnswer(client, "agents.list", { projectId: repo?.projectId ?? null }, ["agents", "settings", "repos"]);
  const [said, setSaid] = useState<{ at: string; notes: string[] }>({ at: "", notes: [] });
  const base = `${HREF.agents}/${encodeURIComponent(repo?.projectId ?? NO_REPO)}`;
  const hrefOf = (a: AgentRef) => `${base}/${a.place}/${encodeURIComponent(a.name)}`;
  const making = rest[1] === "new";
  const picked: AgentRef | null = rest[1] !== undefined && rest[2] !== undefined ? { place: rest[1] as SkillPlace, name: rest[2] } : null;
  const all = list.data?.agents ?? [];
  /** On a wide screen something is always open. */
  const shown = making ? null : (picked ?? all.find((a) => a.used && a.name === "lead") ?? null);
  const row = (a: AgentRow) => <Pick key={hrefOf(a)} href={hrefOf(a)} title={a.title} about={a.used ? a.description : "Not used here: replaced by one with the same name"} on={shown?.place === a.place && shown.name === a.name} />;
  const brokenIn = (local: boolean) =>
    (list.data?.broken ?? [])
      .filter((b) => LOCAL.includes(b.place) === local)
      .map((b) => (
        <div key={b.path} className="flex flex-col gap-px px-3 py-1.5 [overflow-wrap:anywhere]">
          <span className="text-ask">Can’t be used</span>
          <span className="font-mono text-xs text-quiet">{b.path}</span>
          <span className="text-xs text-quiet">{b.why}</span>
        </div>
      ));
  const local = all.filter((a) => LOCAL.includes(a.place));
  const at = (list: readonly AgentRow[]) => list.findIndex((a) => shown?.place === a.place && shown.name === a.name) + 1;
  const wide = all.filter((a) => !LOCAL.includes(a.place));
  const words = (a: AgentRow) => `${a.title} ${a.name} ${a.description}`;
  const global = useSearched(wide, words, "Search these agents", base, at(wide));
  const own = useSearched(local, words, "Search these agents", base, at(local));
  const moved = (to: AgentRef | null, notes: string[]) => {
    const href = to ? hrefOf(to) : base;
    setSaid({ at: href, notes: to ? (notes.length > 0 ? notes : ["Saved."]) : [] });
    list.refresh();
    goTo(href);
  };

  return (
    <SkillsFrame
      tab="agents"
      repo={repo}
      problem={problem}
      action={
        repo && (
          <ButtonLink look="main" href={`${base}/new`}>
            Make an agent
          </ButtonLink>
        )
      }
    >
      {repo && (
        <Columns
          open={making || picked !== null}
          back={base}
          backText="All agents"
          list={
            <>
              {list.data?.note && <p className="px-3 text-sm text-ask">{list.data.note}</p>}
              <div className="px-3 empty:hidden">
                <ErrorText>{list.error}</ErrorText>
              </div>
              {!list.data && !list.error && <Bones lines={8} className="px-3" />}
              <Group title="Global">
                <div className="px-3 pb-2 empty:hidden">{global.find}</div>
                {global.shown.map(row)}
                {global.more}
                {brokenIn(false)}
              </Group>
              {repo.projectId !== null && (
                <Group title={<RepoTitle tab="agents" repo={repo} />}>
                  <div className="px-3 pb-2 empty:hidden">{own.find}</div>
                  {own.shown.map(row)}
                  {own.more}
                  {brokenIn(true)}
                  {list.data && local.length === 0 && brokenIn(true).length === 0 && <p className="px-3 py-1 text-sm text-quiet">None yet</p>}
                </Group>
              )}
              <NoPagesYet client={client} repo={repo} />
              <p className="px-3 text-sm text-quiet">The agent you pick in a chat answers every message there. It can start helpers, and a helper can start its own for a part of its work. It ends there.</p>
            </>
          }
        >
          {making ? (
            <MakeAgent key={base} client={client} repo={repo} list={list.data} onSaved={moved} />
          ) : (
            shown && <AgentEditor key={`${base}/${shown.place}/${shown.name}`} client={client} repo={repo} at={{ place: shown.place, name: shown.name }} list={list.data} firstNotes={said.at === hrefOf(shown) ? said.notes : []} onMoved={moved} />
          )}
        </Columns>
      )}
    </SkillsFrame>
  );
}
