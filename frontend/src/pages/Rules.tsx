import { useState } from "react";
import type { RuleRef, RuleRow } from "../../../shared/protocol.ts";
import { ruleHref, rulesBase, whenText } from "../logic/ruleForm.ts";
import { HREF } from "../logic/route.ts";
import type { WsClient } from "../rpc/socket.ts";
import { Blank, Bones, ButtonLink, ErrorText } from "../ui/bits.tsx";
import { goTo, useAnswer } from "../ui/hooks.ts";
import { useSearched } from "../ui/long.tsx";
import { FIRST_PAGES, FirstPages, NoPagesYet } from "../ui/skills/FirstPages.tsx";
import { Columns, Group, NO_REPO, Pick, RepoTitle, SkillsFrame, useSkillsRepo } from "../ui/skills/frame.tsx";
import { NewRule, RuleEditor } from "../ui/skills/RuleEditor.tsx";
import { RuleWriter } from "../ui/skills/RuleWriter.tsx";

const WRITER = "writer";
const PLACES: readonly string[] = ["computer", "team", "teamRepo", "repo", "also"];

/** `rest`: the repo, then `new`, `writer`, `first-pages`, or the place and path of a file. */
export function Rules({ client, rest }: { client: WsClient; rest: string[] }) {
  const { repo, problem } = useSkillsRepo(client, "rules", rest[0]);
  const projectId = repo?.projectId ?? null;
  const list = useAnswer(client, "rules.list", { projectId }, ["rules", "settings", "repos"]);
  const agents = useAnswer(client, "agents.list", { projectId }, ["agents", "settings", "repos"]).data?.agents;
  const [said, setSaid] = useState<{ at: string; notes: string[] }>({ at: "", notes: [] });
  const base = rulesBase(projectId, NO_REPO);
  const [, what, path] = rest;
  const making = what === "new";
  const pages = what === FIRST_PAGES && repo?.projectId;
  const picked: RuleRef | null = what !== undefined && path !== undefined && PLACES.includes(what) ? { place: what as RuleRef["place"], path } : null;
  const all = list.data?.rules ?? [];
  /** On a wide screen something is always open. */
  const usable = all.filter((r) => r.broken === null);
  const shown = making || pages ? null : (picked ?? usable.find((r) => r.place === "repo") ?? usable[0] ?? null);
  const row = (r: RuleRow, title: string) => <Pick key={`${r.place}/${r.path}`} href={ruleHref(base, r)} title={title} about={r.broken ? `Not used. ${r.broken}` : whenText(r)} {...(r.broken || r.tooLong ? { tone: "ask" as const } : {})} on={shown?.place === r.place && shown.path === r.path} />;
  const of = (...places: RuleRef["place"][]) => all.filter((r) => places.includes(r.place));
  const added = (rule: RuleRef, notes: string[]) => {
    const href = ruleHref(base, rule);
    setSaid({ at: href, notes });
    list.refresh();
    goTo(href);
  };
  const at = (list: readonly RuleRow[]) => list.findIndex((r) => shown?.place === r.place && shown.path === r.path) + 1;
  const words = (r: RuleRow) => `${r.title} ${r.path}`;
  const wide = of("computer", "team");
  const team = of("teamRepo");
  const own = of("repo");
  const [wides, owns, teams] = [useSearched(wide, words, "Search these rules", base, at(wide)), useSearched(own, words, "Search these rules", base, at(own)), useSearched(team, words, "Search these rules", base, at(team))];
  const helpers = (agents ?? []).filter((a) => a.place === "repo");
  const also = of("also");

  return (
    <SkillsFrame
      tab="rules"
      repo={repo}
      problem={problem}
      action={
        repo && (
          <ButtonLink href={`${base}/new`}>New file</ButtonLink>
        )
      }
    >
      {repo && (
        <Columns
          open={what !== undefined}
          back={base}
          backText="All rules"
          narrow={!pages}
          list={
            <>
              {list.data?.note && <p className="px-3 text-sm text-ask">{list.data.note}</p>}
              <div className="px-3 empty:hidden">
                <ErrorText>{list.error}</ErrorText>
              </div>
              {!list.data && !list.error && <Bones lines={8} className="px-3" />}
              <div className="md:hidden">
                <Pick href={`${base}/${WRITER}`} title="Rule writer" about="Say what agents should do differently" on={false} />
              </div>
              {list.data && (
                <Group title="Global, every repo">
                  <div className="px-3 pb-2 empty:hidden">{wides.find}</div>
                  {wides.shown.map((r) => row(r, r.title))}
                  {wides.more}
                  {wide.length === 0 && <p className="px-3 py-1 text-sm text-quiet">None yet</p>}
                </Group>
              )}
              {list.data && projectId !== null && (
                <Group title={<RepoTitle tab="rules" repo={repo} />}>
                  <div className="px-3 pb-2 empty:hidden">{owns.find}</div>
                  {owns.shown.map((r) => row(r, r.path))}
                  {owns.more}
                  {helpers.map((a) => (
                    <Pick key={a.name} href={`${HREF.agents}/${encodeURIComponent(projectId)}/repo/${encodeURIComponent(a.name)}`} title={`agents/${a.name}`} about="An agent" on={false} />
                  ))}
                  {own.length + helpers.length === 0 && <p className="px-3 py-1 text-sm text-quiet">None in its .code folder yet</p>}
                </Group>
              )}
              {team.length > 0 && <Group title={`${repo.name}, from the skills repo`}><div className="px-3 pb-2 empty:hidden">{teams.find}</div>{teams.shown.map((r) => row(r, r.path))}{teams.more}</Group>}
              <NoPagesYet client={client} repo={repo} />
              {also.length > 0 && <Group title="Also read">{also.map((r) => row(r, r.path))}</Group>}
            </>
          }
        >
          {pages ? (
            <FirstPages key={base} client={client} repo={{ ...repo, projectId: pages }} />
          ) : (
            <div className="flex min-h-full flex-col xl:h-full xl:flex-row">
              <div className={`min-w-0 flex-[2_1_0] xl:overflow-y-auto ${what === WRITER ? "hidden md:block" : ""}`}>
                {making ? (
                  list.data && <NewRule key={base} client={client} repo={repo} list={list.data} onMade={added} />
                ) : shown ? (
                  <RuleEditor key={`${base}/${shown.place}/${shown.path}/${said.at === ruleHref(base, shown) ? said.notes.join() : ""}`} client={client} repo={repo} at={{ place: shown.place, path: shown.path }} list={list.data} firstNotes={said.at === ruleHref(base, shown) ? said.notes : []} onGone={() => goTo(base)} />
                ) : (
                  list.data && (
                    <Blank title="No rules yet">
                      <p className="text-quiet">Rules tell every agent how you work. Tell the rule writer what they should do, or make a file yourself.</p>
                    </Blank>
                  )
                )}
              </div>
              <div className="min-w-0 border-line xl:h-full xl:flex-[1.7_1_0] xl:border-l">
                <RuleWriter key={base} client={client} repo={repo} base={base} onAdded={added} />
              </div>
            </div>
          )}
        </Columns>
      )}
    </SkillsFrame>
  );
}
