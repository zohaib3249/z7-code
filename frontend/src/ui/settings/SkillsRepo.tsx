import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { SkillsRepoLook } from "../../../../shared/protocol.ts";
import { dayText } from "../../logic/day.ts";
import { HREF } from "../../logic/route.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, Dialog, ErrorText, Link, Pill, TextField } from "../bits.tsx";
import { FolderBrowser } from "../FolderPicker.tsx";
import { useAction, useAnswer, useShell } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { waitingText } from "../../logic/repoAge.ts";
import { AfterMergeRow } from "../repos/Upkeep.tsx";
import { Section } from "./bits.tsx";
import { TerminalPartOfSettings } from "./Terminal.tsx";

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
/** "23 repos, 14 skills, 9 agents and 3 rules for every repo", without what it has none of. */
function holds(l: SkillsRepoLook): string {
  const parts = [l.repos > 0 && plural(l.repos, "repo"), l.skills > 0 && plural(l.skills, "skill"), l.agents > 0 && plural(l.agents, "agent"), l.rules > 0 && `${plural(l.rules, "rule")} for every repo`].filter((p) => p !== false);
  return parts.length === 0 ? "no rules, skills or agents yet" : parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/** The part of Settings about it: what is set, how fresh it is, and how to change it. */
export function SkillsRepoSection({ client, onChange }: { client: WsClient; onChange: () => void }) {
  const look = useAnswer(client, "skillsRepo.look", { path: null }, ["settings", "rules", "agents"]);
  const loaded = look.data !== null || look.error !== null;
  // The answer is null when none is set, and before it is there; the settings tell which.
  const settings = useAnswer(client, "settings.get", {}, ["settings"]);
  const none = settings.data?.settings.teamRepo === null;
  const [leaving, setLeaving] = useState(false);
  const { run, phase, error } = useAction({ again: true });
  const busy = phase !== "ready";
  const now = none ? null : look.data;
  return (
    <>
    <Section title="Skills repo" alone>
      <div className="flex flex-col gap-2.5 py-3">
        <p className="text-sm text-quiet">Every chat gets what belongs to its repo, and knows which repo is connected to which.</p>
        {none ? (
          <div className="flex flex-wrap items-center gap-3">
            <p className="flex-[1_1_200px]">None is set. Everything works without one.</p>
            <Button look="main" onClick={onChange}>
              Choose a skills repo
            </Button>
          </div>
        ) : now === null ? (
          <>{loaded ? <ErrorText>{look.error}</ErrorText> : <p className="text-quiet">Loading…</p>}</>
        ) : (
          <>
            <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
              <div className="min-w-0 flex-[1_1_240px]">
                <p className="text-base font-medium [overflow-wrap:anywhere]">{now.name}</p>
                <p className="font-mono text-xs text-quiet [overflow-wrap:anywhere]">{now.path}</p>
                {now.there ? <p className="mt-1.5 text-sm">It has {holds(now)}.</p> : <p className="mt-1.5 text-sm text-ask">This folder is not there any more, so its rules, skills and agents are not used. Put it back or choose another one.</p>}
              </div>
              <span className="flex gap-1">
                <Button look="quiet" disabled={busy} onClick={() => setLeaving(true)}>
                  Use none
                </Button>
                <Button aria-label="Change the skills repo" onClick={onChange}>
                  Change
                </Button>
              </span>
            </div>
            {leaving && (
              <div className="flex flex-wrap items-center gap-2 border-y border-line py-2.5 text-sm">
                <p className="flex-[1_1_240px]">New chats then start without your team’s rules, skills and agents. The folder stays where it is.</p>
                <Button onClick={() => setLeaving(false)}>Keep it</Button>
                <Button className="text-bad!" disabled={busy} onClick={() => void run(async () => (await client.request("setup.rulesRepo", { repo: null }), setLeaving(false)))}>
                  Use none
                </Button>
              </div>
            )}
            <ErrorText>{error}</ErrorText>
            {now.there && <News client={client} />}
            {now.mapped > 0 && (
              <Link href={HREF.repos} className="inline-flex items-center gap-1.5 self-start text-accent underline-offset-2 hover:underline">
                See how the repos are connected
              </Link>
            )}
          </>
        )}
      </div>
      {now?.there && <AfterMergeRow client={client} />}
      {now?.there && <Waiting client={client} />}
    </Section>
    {loaded && <TerminalPartOfSettings client={client} />}
    </>
  );
}

function Waiting({ client }: { client: WsClient }) {
  const text = waitingText(useAnswer(client, "repos.state", {}, ["rules", "settings", "automations"]).data?.waiting ?? []);
  return text && <p className="pb-3 text-sm text-quiet [overflow-wrap:anywhere]">{text}</p>;
}

/** Do changes of colleagues reach this folder? */
function News({ client }: { client: WsClient }) {
  const news = useAnswer(client, "rules.newest", {}, ["rules"]);
  const { run, phase, error } = useAction({ again: true });
  const busy = phase !== "ready";
  const n = news.data;
  if (!n || (n.at !== null && n.state === "none")) return n && <p className="text-sm text-quiet">It is not on GitHub, so changes of colleagues can’t come in by themselves.</p>;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      <p className={`min-w-40 flex-1 [overflow-wrap:anywhere] ${n.state === "behind" || n.state === "failed" ? "text-ask" : "text-quiet"}`}>{n.at === null ? "Looking for changes of colleagues…" : n.state === "current" ? `Up to date: it has everything your colleagues changed. Looked ${dayText(n.at).toLowerCase()}.` : `${n.said}.`.replace(/\.\.$/, ".")}</p>
      <Button look="quiet" className="-mr-3" disabled={busy} onClick={() => void run(() => client.request("rules.getNewest", {}))}>
        {busy ? "Looking…" : "Look now"}
      </Button>
      <ErrorText>{error}</ErrorText>
    </div>
  );
}

// ---------- the picker ----------

interface Choice {
  /** What the server is asked for: a path, or a repo on GitHub. */
  use: string;
  name: string;
  /** Null = it has to be fetched first. */
  path: string | null;
}
type Way = "github" | "folder";
const WAYS: { id: Way; text: string }[] = [
  { id: "github", text: "A repo from GitHub" },
  { id: "folder", text: "A folder on this computer" },
];

/** Without `onChoose` it is taken into use at once; with it, the page does that later. */
export function SkillsRepoPicker({ client, onClose, onChoose }: { client: WsClient; onClose: () => void; onChoose?: (use: string) => void }) {
  const [way, setWay] = useState<Way>("github");
  const [choice, setChoice] = useState<Choice | null>(null);
  const { run, phase, error: said } = useAction({ again: true });
  const busy = phase !== "ready";
  /** What was tried last: its error goes when another one is picked. */
  const [tried, setTried] = useState<string | null>(null);
  const error = choice && choice.use === tried && !busy ? said : null;
  const look = useLook(client, choice?.path ?? null);
  const go = (to: Way) => {
    setWay(to);
    setChoice(null);
  };
  const take = () =>
    void run(async () => {
      if (!choice) return;
      setTried(choice.use);
      if (onChoose) onChoose(choice.use);
      else await client.request("setup.rulesRepo", { repo: choice.use });
      onClose();
    });
  const anyway = look !== null && look.usable && look.missing.length > 0;
  return (
    <Dialog title="Choose a skills repo" onClose={onClose} className="h-[min(43rem,92dvh)] w-[min(40rem,94vw)]! text-left">
      <div role="group" aria-label="Where it is" className="tabs px-4">
        {WAYS.map((w) => (
          <button key={w.id} type="button" aria-pressed={w.id === way} disabled={busy} onClick={() => go(w.id)}>
            {w.text}
          </button>
        ))}
      </div>
      {way === "github" ? <RepoChoice client={client} choice={choice} disabled={busy} onPick={setChoice} /> : <FolderBrowser client={client} label="Folder of the skills repo" hint="Go into the folder that has “global” and “repos” in it, then use it." disabled={busy} onAt={(at) => setChoice(at && { use: at.path, name: at.path.split("/").at(-1) || at.path, path: at.path })} />}
      <footer className="flex flex-col gap-3 border-t border-line p-4">
        <div role="status" className="min-h-8 text-sm">
          {busy && !onChoose && choice?.path === null ? (
            <p className="flex items-start gap-2">
              <Icon name="refresh" className="mt-0.5 animate-spin text-quiet" /> Getting {choice.name} from GitHub. This takes a moment, for a big repo a few minutes.
            </p>
          ) : error ? null : (
            <Verdict choice={choice} look={look} later={onChoose !== undefined} />
          )}
        </div>
        <ErrorText>{error}</ErrorText>
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>{busy ? "Close" : "Cancel"}</Button>
          <Button look="main" disabled={busy || !choice || (choice.path !== null && !look?.usable)} onClick={take}>
            {busy ? (choice?.path === null ? "Getting it…" : "Saving…") : anyway ? "Use it anyway" : choice?.path === null && !onChoose ? "Get it and use it" : "Use this one"}
          </Button>
        </div>
      </footer>
    </Dialog>
  );
}

/** Says before saving if it is what it should be. */
function Verdict({ choice, look, later }: { choice: Choice | null; look: SkillsRepoLook | null; later: boolean }): ReactNode {
  if (!choice) return <p className="text-quiet">Pick one, and you see here what is in it.</p>;
  if (choice.path === null) return <p>{choice.name} is not on this computer yet. It is fetched into your working folder {later ? "when you open the workspace" : "first"}, and only used if it is a skills repo.</p>;
  if (!look) return <p className="text-quiet">Looking what is in it…</p>;
  if (!look.usable) return <p className="text-ask">{look.there ? `“${look.name}” is not a skills repo. It needs a folder “global” (rules and skills for every repo) or a folder “repos” (one folder about each repo), and has neither.` : "This folder is not there any more. Pick another one."}</p>;
  return (
    <>
      <p className="flex items-start gap-2">
        <Icon name="check" className="mt-0.5 text-good" />
        <span>
          “{look.name}” has {holds(look)}.
        </span>
      </p>
      {look.missing.map((m) => (
        <p key={m} className="mt-1 text-ask">
          {m === "repos" ? "It has no folder “repos”, so agents learn nothing about single repos and you can’t see how they are connected." : "It has no folder “global”, so there are no rules and skills for every repo."} You can add it later.
        </p>
      ))}
    </>
  );
}

function useLook(client: WsClient, path: string | null): SkillsRepoLook | null {
  const [state, setState] = useState<{ path: string; look: SkillsRepoLook | null } | null>(null);
  useEffect(() => {
    if (path === null) return;
    let gone = false;
    client.request("skillsRepo.look", { path }).then(
      (look) => !gone && setState({ path, look }),
      () => !gone && setState({ path, look: null }),
    );
    return () => {
      gone = true;
    };
  }, [client, path]);
  return state?.path === path ? state.look : null;
}

const MANY = 80;

function RepoChoice({ client, choice, disabled, onPick }: { client: WsClient; choice: Choice | null; disabled: boolean; onPick: (choice: Choice) => void }) {
  const list = useAnswer(client, "repos.list", {}, ["repos"]);
  const shell = useShell(client);
  const [typed, setTyped] = useState("");
  const [skills, setSkills] = useState<ReadonlySet<string>>(new Set());
  const here = useMemo(
    () =>
      (list.data?.local ?? []).flatMap((l) => {
        const path = shell.data?.projects.find((p) => p.id === l.projectId)?.rootPath;
        return !path || l.missing || l.coming ? [] : [{ use: path, path, name: l.github?.name ?? path.split("/").at(-1)!, owner: l.github?.owner ?? null }];
      }),
    [list.data, shell.data?.projects],
  );
  const paths = here.map((r) => r.path).join("\n");
  // The ones that are skills repos already stand first.
  useEffect(() => {
    let gone = false;
    const all = paths === "" ? [] : paths.split("\n");
    void Promise.all(all.map((path) => client.request("skillsRepo.look", { path }).catch(() => null))).then((looks) => !gone && setSkills(new Set(all.filter((_, i) => looks[i]?.usable))));
    return () => {
      gone = true;
    };
  }, [client, paths]);
  const away = (list.data?.remote ?? []).map((r) => ({ use: r.host === "github.com" ? `${r.owner}/${r.name}` : `https://${r.host}/${r.owner}/${r.name}`, path: null, name: r.name, owner: r.owner }));
  const fits = (r: { name: string; owner: string | null }) => `${r.owner ?? ""}/${r.name}`.toLowerCase().includes(typed.trim().toLowerCase());
  const near = here.filter(fits).sort((a, b) => Number(skills.has(b.path)) - Number(skills.has(a.path)) || a.name.localeCompare(b.name));
  const far = away.filter(fits);
  const row = (r: (typeof here)[number] | (typeof away)[number]) => (
    <li key={r.use}>
      <button type="button" aria-pressed={choice?.use === r.use} disabled={disabled} onClick={() => onPick(r)} className={`flex min-h-8 w-full items-center gap-2 rounded-md px-3 py-1.5 text-left ${choice?.use === r.use ? "bg-picked" : "hover:bg-hover"}`}>
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          {r.name} {r.owner && <span className="text-xs text-quiet">{r.owner}</span>}
        </span>
        {r.path !== null && skills.has(r.path) && <Pill tone="good">Skills repo</Pill>}
        {choice?.use === r.use && <Icon name="check" className="text-accent" />}
      </button>
    </li>
  );
  return (
    <>
      <div className="px-4 pt-3.5 pb-2">
        <TextField type="search" autoFocus aria-label="Find a repo" placeholder="Find a repo" value={typed} disabled={disabled} onChange={(e) => setTyped(e.target.value)} className="w-full" />
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-2 pb-3">
        {!list.data && <p className="px-3 text-quiet">{list.error ? <ErrorText>{list.error}</ErrorText> : "Loading…"}</p>}
        {near.length > 0 && (
          <section aria-label="On this computer">
            <h3 className="px-3 py-1 text-sm font-medium text-quiet">On this computer</h3>
            <ul>{near.slice(0, MANY).map(row)}</ul>
            {near.length > MANY && <p className="px-3 py-1 text-sm text-quiet">And {near.length - MANY} more. Type a part of the name to find them.</p>}
          </section>
        )}
        {far.length > 0 && (
          <section aria-label="On GitHub">
            <h3 className="px-3 py-1 text-sm font-medium text-quiet">On GitHub, not on this computer yet</h3>
            <ul>{far.slice(0, MANY).map(row)}</ul>
            {far.length > MANY && <p className="px-3 py-1 text-sm text-quiet">And {far.length - MANY} more. Type a part of the name to find them.</p>}
          </section>
        )}
        {list.data && near.length + far.length === 0 && <p className="px-3 text-quiet">{typed.trim() === "" ? "No repos yet." : "No repo with that name."} If it is on this computer, use “A folder on this computer”.</p>}
        {list.data && (list.data.ghMissing || list.data.accounts.length === 0) && <p className="px-3 text-sm text-quiet">Sign in to GitHub under “GitHub accounts” to see your repos there too.</p>}
      </div>
    </>
  );
}

