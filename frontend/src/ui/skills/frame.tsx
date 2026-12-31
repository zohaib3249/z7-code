import { useEffect, useState, type ReactNode } from "react";
import type { Project } from "../../../../shared/protocol.ts";
import { editsOf, type Edits } from "../../logic/agentForm.ts";
import { HREF } from "../../logic/route.ts";
import { recentProject } from "../../logic/sidebar.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Blank, Bones, Button, ErrorText, Link, PageBar } from "../bits.tsx";
import { goTo, useAnswer, useShell } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { Select } from "../Select.tsx";

export type SkillsTab = "agents" | "rules" | "guardrails";
const TABS: readonly { id: SkillsTab; text: string }[] = [
  { id: "agents", text: "Agents" },
  { id: "rules", text: "Rules" },
  { id: "guardrails", text: "Guardrails" },
];

/** In the address when no repo is on this computer yet. */
export const NO_REPO = "all";
const LAST = "skills:repo";

export interface SkillsRepo {
  /** Null = no repo is open yet; only what holds for every repo. */
  projectId: string | null;
  name: string;
  all: { project: Project; name: string }[];
}

/**
 * The repo the Skills pages are about, from the address. An address without one goes to the repo used last.
 * Null while loading; the text when the address names a repo that is not there.
 */
export function useSkillsRepo(client: WsClient, tab: SkillsTab, given: string | undefined): { repo: SkillsRepo | null; problem: string | null } {
  const shell = useShell(client);
  const repos = useAnswer(client, "repos.list", {}, ["repos"]).data;
  const { data } = shell;
  const known = data?.projects.find((p) => p.id === given);
  const last = readLast();
  const go = !data || given !== undefined ? null : ((last && data.projects.some((p) => p.id === last) ? last : recentProject(data)) ?? NO_REPO);
  useEffect(() => {
    if (go !== null) goTo(`${HREF[tab]}/${encodeURIComponent(go)}`, { replace: true });
  }, [go, tab]);
  useEffect(() => {
    if (known) keepLast(known.id);
  }, [known]);
  if (shell.status === "error") return { repo: null, problem: shell.message };
  if (!data || given === undefined) return { repo: null, problem: null };
  const nameOf = (p: Project) => repos?.local.find((l) => l.projectId === p.id)?.github?.name ?? p.title;
  const all = data.projects.map((project) => ({ project, name: nameOf(project) })).sort((a, b) => a.name.localeCompare(b.name));
  if (given === NO_REPO) return { repo: { projectId: null, name: "", all }, problem: null };
  if (!known) return { repo: null, problem: "This repo is not in the list any more." };
  return { repo: { projectId: known.id, name: nameOf(known), all }, problem: null };
}

const readLast = () => {
  try {
    return localStorage.getItem(LAST);
  } catch {
    return null;
  }
};
const keepLast = (id: string) => {
  try {
    localStorage.setItem(LAST, id);
  } catch {
    // only a convenience
  }
};

export function SkillsFrame({ tab, repo, problem, action, children }: { tab: SkillsTab; repo: SkillsRepo | null; problem: string | null; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageBar title="Agents and rules" end={action}>
        <nav aria-label="Agents and rules" className="tabs self-stretch border-b-0!">
          {TABS.map((t) => (
            <Link key={t.id} href={repo ? `${HREF[t.id]}/${encodeURIComponent(repo.projectId ?? NO_REPO)}` : HREF[t.id]} aria-current={t.id === tab ? "page" : undefined}>
              {t.text}
            </Link>
          ))}
        </nav>
      </PageBar>
      {repo ? (
        children
      ) : problem ? (
        <Blank title="This can’t be shown">
          <ErrorText>{problem}</ErrorText>
          <Button onClick={() => goTo(HREF[tab])}>Go to another repo</Button>
        </Blank>
      ) : (
        <Bones lines={8} className="max-w-[340px] p-5" />
      )}
    </div>
  );
}

/** The list on the left, what is picked on the right. On a small screen one at a time: `open` = something is picked. */
export function Columns({ list, open, back, backText, narrow = false, children }: { list: ReactNode; open: boolean; back: string; backText: string; /** There is a third column. */ narrow?: boolean; children: ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1">
      <div className={`${open ? "hidden md:flex" : "flex"} w-full shrink-0 flex-col gap-5 overflow-y-auto border-line px-2 py-4 md:border-r ${narrow ? "md:w-[270px]" : "md:w-[300px] xl:w-[340px]"}`}>{list}</div>
      <div className={`${open ? "block" : "hidden md:block"} min-w-0 flex-1 overflow-y-auto`}>
        <div className="px-4 pt-3 md:hidden">
          <Link href={back} className="inline-flex min-h-8 items-center gap-1.5 text-sm text-quiet hover:text-ink">
            <Icon name="right" size={14} className="rotate-180" />
            {backText}
          </Link>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Group({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-px">
      <h2 className="px-3 py-1 text-sm font-medium text-quiet">{title}</h2>
      {children}
    </section>
  );
}

/** "Only in web-app", with a way to look at another repo. */
export function RepoTitle({ tab, repo, before = "Only in" }: { tab: SkillsTab; repo: SkillsRepo; before?: string }) {
  if (repo.all.length < 2) return <>{before} {repo.name}</>;
  return (
    <label className="flex items-center gap-1.5">
      <span className="shrink-0">{before}</span>
      <Select aria-label="Repo" value={repo.projectId ?? ""} onPick={(v) => goTo(`${HREF[tab]}/${encodeURIComponent(v)}`)} options={[...(repo.projectId === null ? [{ value: "", label: "…" }] : []), ...repo.all.map((r) => ({ value: r.project.id, label: r.name }))]} className="min-h-6! max-w-full border-transparent! bg-transparent! px-1! font-medium text-ink!" />
    </label>
  );
}

export function Pick({ href, title, about, on, tone }: { href: string; title: string; about: string; on: boolean; tone?: "ask" }) {
  return (
    <Link href={href} aria-current={on ? "true" : undefined} className={`flex w-full flex-col rounded-md px-3 py-1.5 ${on ? "md:bg-picked" : "hover:bg-hover"}`}>
      <span className="[overflow-wrap:anywhere]">{title}</span>
      <span className={`line-clamp-2 text-xs [overflow-wrap:anywhere] ${tone === "ask" ? "text-ask" : "text-quiet"}`}>{about}</span>
    </Link>
  );
}

/** Changes that are not saved yet, kept in this tab. Use a `key` for another file. */
export function useEdits<F>(key: string): [Edits<F> | null, (edits: Edits<F> | null) => void] {
  const [keep] = useState(() => editsOf<F>(sessionStorage, key));
  const [edits, setEdits] = useState(keep.get);
  return [
    edits,
    (next) => {
      keep.set(next);
      setEdits(next);
    },
  ];
}

export const Label = ({ children, htmlFor }: { children: ReactNode; htmlFor?: string }) => (htmlFor ? <label htmlFor={htmlFor} className="font-medium">{children}</label> : <span className="font-medium">{children}</span>);
export const Hint = ({ children }: { children: ReactNode }) => <p className="text-sm text-quiet">{children}</p>;
export const Says = ({ notes }: { notes: readonly string[] }) =>
  notes.length === 0 ? null : (
    <ul role="status" className="flex flex-col gap-1 text-sm text-ask">
      {notes.map((n) => (
        <li key={n} className="[overflow-wrap:anywhere]">
          {n}
        </li>
      ))}
    </ul>
  );
export const AREA = "field w-full";
