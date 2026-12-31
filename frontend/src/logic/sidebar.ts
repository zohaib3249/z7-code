import { agentsText } from "../../../shared/agentNames.ts";
import { STATE } from "../../../shared/states.ts";
import { notHere } from "../../../shared/notHere.ts";
import type { Choice } from "./pick.ts";
import { WITHOUT_REPO } from "../../../shared/withoutRepo.ts";
import type { GitHubRepo, LocalRepo, Project, RepoList, RepoName, ShellSnapshot, Thread } from "../../../shared/protocol.ts";

export interface BranchRow {
  /** Null: chats that work in the repo's own folder, or whose branch is not made yet. */
  branch: string | null;
  title: string;
  chats: Thread[];
}

export interface RepoRow {
  project: Project;
  name: string;
  /** What tells it from another repo with the same name: the owner, or the folder. */
  extra: string | null;
  /** Its name on GitHub. */
  github: RepoName | null;
  missing: boolean;
  /** Its first chat gets it from GitHub. */
  coming: boolean;
  /** Newest activity first. */
  branches: BranchRow[];
  archived: Thread[];
}

/** The agent of a chat in another repo: a chat too, that stands behind the first one. */
export interface PartChat {
  chat: Thread;
  repo: string;
}

/** What the group of chats without a repo is called, wherever one of them is shown. */
export const NO_REPO = "No repo, just chat";
/** Chats that have no repo. */
export interface PlainChats {
  chats: Thread[];
  archived: Thread[];
}

export interface RemoteRow {
  repo: GitHubRepo;
  extra: string | null;
}

/** Made once: with every comparison it would be ten times slower. */
const { compare: byName } = new Intl.Collator("en", { sensitivity: "base", numeric: true });
/** Times are written so that the later one is also the later word. */
const newestFirst = (a: Thread, b: Thread) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0);

/** What the left bar shows. `account` = only repos this account can open. */
export function tree(projects: readonly Project[], threads: readonly Thread[], repos: RepoList | null, account: string | null): { local: RepoRow[]; plain: PlainChats; remote: RemoteRow[]; /** By the chat they belong to. */ parts: ReadonlyMap<string, PartChat[]> } {
  const known = new Map(repos?.local.map((l) => [l.projectId, l]));
  const nameOf = (p: Project) => known.get(p.id)?.github?.name ?? p.title;
  const names = count([...projects.map(nameOf), ...(repos?.remote.map((r) => r.name) ?? [])]);
  const full = (p: Project) => ownerAnd(known.get(p.id)) ?? "";
  const clones = count(projects.map(full));

  const chatsOf = new Map<string, Thread[]>();
  const parts = new Map<string, PartChat[]>();
  const ids = new Set(threads.map((t) => t.id));
  const repoOf = new Map(projects.map((p) => [p.id, nameOf(p)]));
  for (const t of threads) {
    // When the first one is gone it stands on its own.
    if (t.partOf !== null && ids.has(t.partOf)) {
      parts.set(t.partOf, [...(parts.get(t.partOf) ?? []), { chat: t, repo: repoOf.get(t.projectId) ?? t.title }]);
      continue;
    }
    const list = chatsOf.get(t.projectId);
    if (list) list.push(t);
    else chatsOf.set(t.projectId, [t]);
  }

  const local = projects
    .filter((p) => account === null || known.get(p.id)?.accounts.includes(account))
    .map((project): RepoRow => {
      const chats = (chatsOf.get(project.id) ?? []).sort(newestFirst);
      const github = known.get(project.id)?.github;
      const name = nameOf(project);
      const twice = (clones.get(full(project).toLowerCase()) ?? 0) > 1;
      const extra = (names.get(name.toLowerCase()) ?? 0) < 2 ? null : github && !twice ? github.owner : folderHint(project.rootPath);
      const branches = new Map<string, BranchRow>();
      for (const c of chats) {
        if (c.archivedAt) continue;
        const title = c.branch ?? (c.workspaceKind === "new" ? "New branch" : "In your folder");
        const key = `${c.branch === null}:${title}`;
        const row = branches.get(key) ?? { branch: c.branch, title, chats: [] };
        row.chats.push(c);
        branches.set(key, row);
      }
      return { project, name, extra, github: github ?? null, missing: known.get(project.id)?.missing ?? false, coming: known.get(project.id)?.coming ?? false, branches: [...branches.values()], archived: chats.filter((c) => c.archivedAt) };
    })
    .sort((a, b) => byName(a.name, b.name) || a.project.rootPath.localeCompare(b.project.rootPath));

  const remote = (repos?.remote ?? []).filter((r) => account === null || r.accounts.includes(account)).map((repo): RemoteRow => ({ repo, extra: (names.get(repo.name.toLowerCase()) ?? 0) > 1 ? repo.owner : null }));
  const plain = (chatsOf.get(WITHOUT_REPO) ?? []).sort(newestFirst);
  return { local, plain: { chats: plain.filter((c) => !c.archivedAt), archived: plain.filter((c) => c.archivedAt) }, remote, parts };
}

/** The repo that was worked in last; before the first chat, the one added last. */
export function recentProject({ projects, threads }: ShellSnapshot): string | null {
  const known = new Set(projects.map((p) => p.id));
  const [chat] = threads.filter((t) => known.has(t.projectId)).sort(newestFirst);
  return chat?.projectId ?? [...projects].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]?.id ?? null;
}

/** To pick in place of somewhere a chat can start: the folder is not in the list yet. */
export const OPEN_FOLDER = "open-folder";
/** The one from before when nothing in it is another, so what is drawn from it stays as it is. */
export const sameChoices = (before: Choice[], now: Choice[]): Choice[] => (before.length === now.length && now.every((c, i) => c.value === before[i]!.value && c.label === before[i]!.label && c.note === before[i]!.note && c.icon === before[i]!.icon) ? before : now);
/** Every place a chat can start in: what was ever opened, used last first, then what is only on GitHub. */
export function startPlaces(data: ShellSnapshot, repos: RepoList | null): Choice[] {
  const used = new Map<string, string>();
  for (const t of data.threads) if ((used.get(t.projectId) ?? "") < t.updatedAt) used.set(t.projectId, t.updatedAt);
  const last = (p: Project) => used.get(p.id) ?? p.createdAt;
  const known = new Map(repos?.local.map((l) => [l.projectId, l]));
  const { local, remote } = tree(data.projects, [], repos, null);
  return [
    { value: OPEN_FOLDER, label: "Open a folder…", icon: "newFolder" },
    { value: WITHOUT_REPO, label: NO_REPO, icon: "comment" },
    ...local
      .filter((r) => !r.missing)
      .sort((a, b) => last(b.project).localeCompare(last(a.project)))
      .map((r): Choice => ({ value: r.coming && r.github ? notHere(r.github) : r.project.id, label: r.name, note: r.coming ? "On its way from GitHub" : folderHint(r.project.rootPath), icon: known.get(r.project.id)?.plain ? "folder" : "branch" })),
    ...remote.map(({ repo }): Choice => ({ value: notHere(repo), label: repo.name, note: `${repo.owner}, on GitHub`, icon: "branch" })),
  ];
}

/** Where the start page begins a chat: as the last one, in its repo or without. Nobody has to pick a repo first. */
export function startsIn({ projects, threads }: ShellSnapshot): string {
  const known = new Set([WITHOUT_REPO, ...projects.map((p) => p.id)]);
  return threads.filter((t) => known.has(t.projectId)).sort(newestFirst)[0]?.projectId ?? WITHOUT_REPO;
}

/** A chat with the name of its repo. */
export interface Card {
  chat: Thread;
  repo: string;
  /** What tells the repo from another one with the same name. */
  extra: string | null;
}

/** The chats of all repos in one list, newest first: those in use, or those that were put away. */
export function cards({ local, plain }: Pick<ReturnType<typeof tree>, "local" | "plain">, archived: boolean): Card[] {
  return [
    ...local.flatMap((r) => (archived ? r.archived : r.branches.flatMap((b) => b.chats)).map((chat) => ({ chat, repo: r.name, extra: r.extra }))),
    ...(archived ? plain.archived : plain.chats).map((chat) => ({ chat, repo: NO_REPO, extra: null })),
  ].sort((a, b) => newestFirst(a.chat, b.chat));
}

export interface Hits {
  local: RepoRow[];
  chats: Card[];
  remote: RemoteRow[];
}

/** The repo of a pasted address of GitHub, also of a page in it. Null = it is something else. */
export function repoIn(typed: string): RepoName | null {
  const m = /^(?:(?:https?|ssh):\/\/(?:[^/@\s]+@)?|git@)?(?:www\.)?(github\.com)(?::\d+)?[/:]([\w.-]+)\/([\w.-]+)(?:[/?#]\S*)?$/i.exec(typed.trim());
  const name = m?.[3]!.replace(/\.git$/i, "");
  return m && name ? { host: "github.com", owner: m[2]!, name } : null;
}

/** Every word must be in the name, its owner, its branch or the number of its ticket. Also finds chats that were put away. */
export function search(query: string, { local, plain, remote, parts }: ReturnType<typeof tree>, tickets: Readonly<Record<string, string>> = {}): Hits | null {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;
  const asked = repoIn(query);
  if (asked !== null) {
    const is = (r: RepoName | null) => r !== null && [r.host, r.owner, r.name].join("/").toLowerCase() === [asked.host, asked.owner, asked.name].join("/").toLowerCase();
    const here = local.filter((r) => is(r.github));
    const known = remote.filter(({ repo }) => is(repo));
    // One of nobody's accounts, like a public one, is got too.
    const other: RemoteRow = { repo: { ...asked, accounts: [], private: false, archived: false, fork: false, push: null, pushedAt: null }, extra: asked.owner };
    return { local: here, chats: [], remote: here.length > 0 ? [] : known.length > 0 ? known : [other] };
  }
  const has = (...texts: (string | null | undefined)[]) => {
    const text = texts.filter(Boolean).join(" ").toLowerCase();
    return words.every((w) => text.includes(w));
  };
  const inParts = (id: string) => (parts.get(id) ?? []).flatMap((p) => [p.repo, p.chat.branch, p.chat.title]);
  return {
    local: local.filter((r) => has(r.name, r.extra, r.project.title)),
    chats: [
      ...local.flatMap((r) => [...r.branches.flatMap((b) => b.chats), ...r.archived].filter((c) => has(c.title, c.branch, r.name, tickets[c.id], ...inParts(c.id))).map((chat) => ({ chat, repo: r.name, extra: r.extra }))),
      ...[...plain.chats, ...plain.archived].filter((c) => has(c.title, tickets[c.id], ...inParts(c.id))).map((chat) => ({ chat, repo: NO_REPO, extra: null })),
    ],
    remote: remote.filter(({ repo }) => has(repo.name, repo.owner)),
  };
}

export type Tone = "busy" | "done" | "ask" | "bad" | "quiet";

/** The mark next to a chat; null = nothing going on. */
export function chatMark({ runState: state, badge, waitsFor }: Pick<Thread, "runState"> & { badge?: Thread["badge"]; waitsFor?: Thread["waitsFor"] }): { text: string; tone: Tone } | null {
  if (badge === "question" && state !== "running" && state !== "queued") return { text: "Question", tone: "ask" };
  if (badge === "plan" && (state === "finished" || state === "idle")) return { text: "Plan ready", tone: "ask" };
  if (badge === "fixing" && (state === "running" || state === "queued")) return { text: "Fixing", tone: "busy" };
  if (badge === "ready" && (state === "finished" || state === "idle")) return { text: "Ready to merge", tone: "busy" };
  if (badge === "merged" && (state === "finished" || state === "idle")) return { text: "Merged", tone: "done" };
  // Between two answers of work that goes on by itself.
  if (badge === "auto" && (state === "finished" || state === "idle")) return { text: STATE.working, tone: "busy" };
  switch (state) {
    case "running":
      if (waitsFor?.length) return { text: `Waiting for ${waitsFor.length === 1 ? "an agent" : agentsText(waitsFor)}`, tone: "busy" };
      return { text: STATE.working, tone: "busy" };
    case "queued":
      return { text: STATE.waiting, tone: "quiet" };
    case "waiting":
      return { text: STATE.needs, tone: "ask" };
    case "finished":
      return { text: STATE.finished, tone: "done" };
    case "failed":
      return { text: STATE.failed, tone: "bad" };
    case "limited":
      // By a limit or the button on the page Limits. Nothing went wrong, and the chat says when it goes on.
      return { text: STATE.stopped, tone: "quiet" };
    default:
      return null;
  }
}

/** The same while nobody knows how it is now. */
export const pastText = ({ text, tone }: { text: string; tone: Tone }): string => (tone === "busy" && (text === STATE.working || text === "Fixing" || text.startsWith("Waiting for ")) ? "Was working" : tone === "ask" && text === STATE.needs ? "Needed you" : text);

/** Then a chat nobody touched stands small at the end. */
const RESTS_MS = 12 * 3_600_000;
/** Done with for now: the user said so, it is merged, or nothing happened in it for long. Never while it works or needs the user. */
export function isSettled(chat: Pick<Thread, "runState" | "settledAt" | "updatedAt">, mark: { text: string; tone: Tone } | null, now: number): boolean {
  if (["running", "queued", "waiting", "limited"].includes(chat.runState)) return false;
  if (chat.settledAt !== null) return true;
  if (mark?.tone === "ask" || mark?.tone === "busy") return false;
  return mark?.text === "Merged" || now - Date.parse(chat.updatedAt) > RESTS_MS;
}

/** "2 min ago" */
export function age(at: string, now: number): string {
  const minutes = Math.floor((now - Date.parse(at)) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
}

/** "now", "5m", "3h", "2d", "6w": beside a chat, where there is little room. */
export function shortAge(at: string, now: number): string {
  const minutes = Math.floor((now - Date.parse(at)) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  return days < 14 ? `${days}d` : `${Math.floor(days / 7)}w`;
}

/** What is wrong with the list from GitHub, and whether signing in helps. */
export function listProblem(repos: RepoList, now: number): { text: string; signIn: boolean } | null {
  if (repos.ghMissing) return { text: "Your repos on GitHub are not shown: this computer is not set up for GitHub yet.", signIn: true };
  const shown = repos.accounts.filter((a) => !a.hidden);
  if (repos.accounts.length === 0) return repos.refreshing ? null : { text: "Sign in to GitHub to see your repos there.", signIn: true };
  const out = shown.filter((a) => a.state === "signed-out");
  if (out.length > 0) return { text: `${out.map((a) => a.login).join(" and ")} ${out.length > 1 ? "have" : "has"} to sign in to GitHub again. Until then the list may be old.`, signIn: true };
  if (shown.some((a) => a.state === "unreachable")) return { text: repos.checkedAt ? `GitHub can't be reached. This list is from ${age(repos.checkedAt, now)}.` : "GitHub can't be reached. Check the internet connection, then refresh.", signIn: false };
  return null;
}

function count(names: string[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const n of names) if (n) out.set(n.toLowerCase(), (out.get(n.toLowerCase()) ?? 0) + 1);
  return out;
}
const ownerAnd = (l: LocalRepo | undefined) => (l?.github ? `${l.github.host}/${l.github.owner}/${l.github.name}` : null);
/** "…/work/web": enough to tell two folders apart. */
function folderHint(path: string): string {
  const parts = path.split("/").filter(Boolean);
  return parts.length > 2 ? `…/${parts.slice(-2).join("/")}` : path;
}

/** Two letters that stand for a name. */
export function letters(name: string): string {
  const words = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return (words.length > 1 ? [...words[0]!][0]! + [...words[1]!][0]! : [...(words[0] ?? "?")].slice(0, 2).join("")).toUpperCase();
}
