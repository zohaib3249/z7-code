import { useMemo, useState } from "react";
import type { MapView, MappedRepo } from "../../../shared/protocol.ts";
import { bundlesOf, kindText, searchMap, sharedThings, shortAbout, shortName, sizeText } from "../logic/repoMap.ts";
import { ageShort, timeText, waitingText } from "../logic/repoAge.ts";
import { HREF } from "../logic/route.ts";
import type { WsClient } from "../rpc/socket.ts";
import { Blank, Button, ErrorText, Link, PageBar, TextField } from "../ui/bits.tsx";
import { BarBones } from "../ui/PageBones.tsx";
import { goTo, useAnswer, useQuery } from "../ui/hooks.ts";
import { Icon } from "../ui/icons.tsx";
import { useSteps } from "../ui/long.tsx";
import { focusOf, Graph, repoHref, thingHref } from "../ui/repos/Graph.tsx";
import { BundlePanel, RepoPanel, ThingPanel } from "../ui/repos/Panels.tsx";
import { AfterMergeOffer } from "../ui/repos/Upkeep.tsx";
import { SkillsRepoPicker } from "../ui/settings/SkillsRepo.tsx";
import { Group, Pick } from "../ui/skills/frame.tsx";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** How the repos hang together, from the skills repo. `rest` = a repo, or "-" and a shared thing or a bundle of them, and a repo that uses it. */
export function Repos({ client, rest }: { client: WsClient; rest: string[] }) {
  const { data, error } = useAnswer(client, "repos.map", {}, ["rules", "settings", "repos", "agents"]);
  const [picking, setPicking] = useState(false);
  const picker = picking && <SkillsRepoPicker client={client} onClose={() => setPicking(false)} />;
  if (!data) return error ? <Blank title="This can’t be shown"><ErrorText>{error}</ErrorText></Blank> : <BarBones title="Skills repo" />;
  if (data.folder === null || data.repos.length === 0) {
    return (
      <Blank title={data.folder === null ? "No skills repo is set" : "Your skills repo says nothing about repos yet"}>
        <p className="max-w-[52ch] text-quiet">{data.folder === null ? "Everything works without one. With one, agents know the rules of each repo, get its skills and helpers, and you see here which repos send data to each other." : "Add a file repo.yml for each repo in its “repos” folder. Then you see here what they share."}</p>
        <Button look={data.folder === null ? "main" : "plain"} onClick={() => setPicking(true)}>
          {data.folder === null ? "Choose a skills repo" : "Choose another one"}
        </Button>
        {data.broken.map((b) => <NotUsed key={b.path} {...b} />)}
        {picker}
      </Blank>
    );
  }
  return (
    <>
      <Connected client={client} data={data} rest={rest} onChange={() => setPicking(true)} />
      {picker}
    </>
  );
}

const NotUsed = ({ path, why }: { path: string; why: string }) => (
  <p className="px-3 text-sm text-ask [overflow-wrap:anywhere]">
    {path} can’t be read. {why}
  </p>
);

function Connected({ client, data, rest, onChange }: { client: WsClient; data: MapView; rest: string[]; onChange: () => void }) {
  const { repos, broken, folder } = data;
  const [typed, setTyped] = useState("");
  const state = useAnswer(client, "repos.state", {}, ["rules", "settings", "repos", "jobs", "automations"]).data;
  const waiting = waitingText(state?.waiting ?? []);
  // On a small screen the list comes first, and the picture has the screen for itself.
  const graph = new URLSearchParams(useQuery()).has("graph");
  const suffix = graph ? "?graph" : "";
  const things = useMemo(() => sharedThings(repos), [repos]);
  const bundles = useMemo(() => bundlesOf(things), [things]);
  const found = useMemo(() => searchMap(repos, things, typed), [repos, things, typed]);
  const rows = useSteps(found.repos, typed);
  const ages = useMemo(() => new Map(state?.ages.map((a) => [a.name, a])), [state]);
  const searched = useMemo(() => (typed.trim() === "" ? null : { repos: found.repos.map((r) => r.name), things: found.things.map((t) => t.id) }), [found, typed]);
  const given = rest.join("/");
  const focus = useMemo(() => focusOf(given === "" ? [] : rest), [given]); // eslint-disable-line react-hooks/exhaustive-deps
  const repo = focus && !("bundle" in focus) && "repo" in focus ? repos.find((r) => r.name === focus.repo) : undefined;
  const bundle = focus && "bundle" in focus ? bundles.find((b) => b.id === focus.bundle) : undefined;
  const thing = focus && "thing" in focus ? things.find((t) => t.id === focus.thing) : undefined;
  const only = bundle && focus && "bundle" in focus && repos.some((r) => r.name === focus.repo) ? focus.repo! : null;
  const known = repo ?? bundle ?? thing;
  const here = location.pathname;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageBar
        title="Skills repo"
        end={
          <Button look="quiet" className="-mr-3" onClick={onChange}>
            Change<span className="sr-only"> the skills repo</span>
          </Button>
        }
      >
        <span className="min-w-0 truncate font-mono text-xs text-quiet max-md:hidden">{folder}</span>
      </PageBar>
      <div className="flex min-h-0 flex-1">
        <div className={`${graph ? "hidden lg:flex" : "flex"} w-full shrink-0 flex-col gap-3 overflow-y-auto border-line pt-3 lg:w-[300px] lg:border-r xl:w-[340px]`}>
          <div className="flex flex-col gap-2 px-3">
            <TextField type="search" aria-label="Find a repo, stream or table" placeholder="Find a repo, stream or table" value={typed} onChange={(e) => (setTyped(e.target.value), focus && goTo(HREF.repos + suffix))} onKeyDown={(e) => e.key === "Escape" && setTyped("")} className="w-full" />
            <Button className="lg:hidden" onClick={() => goTo(`${here}?graph`)}>
              {known ? "Show it in the picture" : "Show the picture"}
            </Button>
            {focus === null && (
              <p className="px-2 text-xs text-quiet">
                Read from the repo.yml files, {plural(repos.length, "repo")}
                {data.changedAt !== null && `, changed ${timeText(data.changedAt)}`}
              </p>
            )}
          </div>
          {focus !== null ? (
            <>
              <Link href={HREF.repos + suffix} className="mx-2 inline-flex min-h-8 items-center gap-1.5 self-start rounded-md px-2 text-sm text-quiet hover:text-ink">
                <Icon name="back" size={14} />
                All repos
              </Link>
              {repo ? (
                <RepoPanel key={repo.name} client={client} state={state} broken={broken} repo={repo} all={repos} bundles={bundles} suffix={suffix} />
              ) : bundle ? (
                <BundlePanel key={given} bundle={bundle} only={only} all={repos} suffix={suffix} />
              ) : thing ? (
                <ThingPanel key={thing.id} thing={thing} all={repos} suffix={suffix} />
              ) : (
                <p className="px-4 text-quiet">This is not in the skills repo any more.</p>
              )}
            </>
          ) : (
            <div className="flex flex-col gap-4 px-2 pb-6">
              {found.things.length > 0 && (
                <Group title="Shared by repos">
                  {found.things.slice(0, 30).map((t) => (
                    <Pick key={t.id} href={thingHref(t.id) + suffix} title={thingName(t.name)} about={`${cap(kindText(t.kind, 1))}${place(t.name)}, used by ${plural(new Set([...t.writers, ...t.readers]).size, "repo")}`} on={false} />
                  ))}
                </Group>
              )}
              {(found.repos.length > 0 || found.things.length === 0) && <Group title={typed === "" ? plural(repos.length, "repo") : "Repos"}>
                {rows.shown.map((r) => (
                  <Pick key={r.name} href={repoHref(r.name) + suffix} title={shortName(r.name)} about={r.old ? "Its file can’t be read now. This is how it was before." : [aboutOf(r), ageShort(ages.get(r.name))].filter(Boolean).join(". ")} {...(r.old ? { tone: "ask" as const } : {})} on={false} />
                ))}
                {rows.more}
                {found.repos.length + found.things.length === 0 && <p className="px-3 py-1 text-sm text-quiet">Nothing with that name.</p>}
              </Group>}
              {broken.map((b) => <NotUsed key={b.path} {...b} />)}
              {typed === "" && waiting && <p className="px-3 text-sm text-quiet [overflow-wrap:anywhere]">{waiting}</p>}
              {typed === "" && <AfterMergeOffer client={client} />}
            </div>
          )}
        </div>
        <div className={`${graph ? "flex" : "hidden lg:flex"} min-w-0 flex-1 flex-col`}>
          <div className="flex items-center gap-2 border-b border-line px-3 py-1.5 lg:hidden">
            <Link href={here} className="inline-flex min-h-8 items-center gap-1.5 px-1 text-sm text-quiet hover:text-ink">
              <Icon name="back" size={14} /> {known ? "Read about it" : "List"}
            </Link>
          </div>
          <Graph repos={repos} bundles={bundles} picked={known ? focus : null} searched={searched} suffix={suffix}>
            {known && (
              <div className="absolute inset-x-3 bottom-16 flex items-center gap-3 rounded-lg border border-line bg-float px-3 py-2.5 shadow-float lg:hidden">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{repo ? shortName(repo.name) : (bundle?.name ?? thing!.name)}</p>
                  <p className="line-clamp-2 text-xs text-quiet">{repo ? shortAbout(repo.summary) : bundle ? sizeText(bundle) : cap(thing!.kind)}</p>
                </div>
                <Button onClick={() => goTo(here)}>Read more</Button>
              </div>
            )}
          </Graph>
        </div>
      </div>
    </div>
  );
}

/** "reddit.comments" of "demo-bronze-{env}.reddit.comments", and " in demo-bronze". */
const parts = (name: string) => name.replace(/[-_.]?\{[^}]*\}/g, "").split(".");
const thingName = (name: string) => parts(name).slice(-2).join(".");
const place = (name: string) => (parts(name).length > 2 ? ` in ${parts(name).slice(0, -2).join(".")}` : "");

function aboutOf(r: MappedRepo): string {
  const to = r.near.filter((n) => n.gives.length > 0).length;
  const from = r.near.filter((n) => n.takes.length > 0).length;
  if (to + from === 0) return r.near.length === 0 ? "Not connected" : `Uses the same data as ${plural(r.near.length, "repo")}`;
  return [to > 0 && `Sends to ${to}`, from > 0 && `${to > 0 ? "gets" : "Gets"} from ${from}`].filter(Boolean).join(", ");
}
