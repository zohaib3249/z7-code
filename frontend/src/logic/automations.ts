import type { Automation, AutomationFields, AutomationRun, Connected, RepoName, RunState, Trigger, WatchedRow } from "../../../shared/protocol.ts";
import { clock } from "../../../shared/clock.ts";
import { STATE } from "../../../shared/states.ts";
import { titleOf } from "../../../shared/agentName.ts";
import type { PillTone } from "../ui/bits.tsx";
import { dayText } from "./day.ts";
import { sameRepo } from "./inbox.ts";
import { HREF } from "./route.ts";

export { DAYS, STARTS, STOPS, WEEK, whenText } from "../../../shared/automationText.ts";
import { DAYS } from "../../../shared/automationText.ts";

/** The first value of a start that needs more than its name. */
export function newTrigger(kind: Trigger["kind"]): Trigger {
  return kind === "label" ? { kind, label: "" } : kind === "waiting" ? { kind, days: 3 } : kind === "time" ? { kind, days: [1], at: "09:00" } : { kind };
}
/** What is still missing, in words. Null = it can be saved. */
export function missing(f: AutomationFields): string | null {
  if (f.title.trim() === "") return "Give it a name.";
  if (f.what.trim() === "") return "Write what it should do.";
  const t = f.trigger;
  if (t.kind === "label" && t.label.trim() === "") return "Write which label it waits for.";
  if (t.kind === "waiting" && !(Number.isInteger(t.days) && t.days >= 1 && t.days <= 60)) return "Write after how many days, from 1 to 60.";
  if (t.kind === "time" && t.days.length === 0) return "Pick at least one day.";
  if (t.kind === "time" && !/^\d\d:\d\d$/.test(t.at)) return "Pick a time.";
  if (t.kind === "time" && f.agent !== null && f.repo === null) return "Pick the repo it works in.";
  return null;
}

export const repoText = (r: RepoName | null) => (r === null ? "All repos" : r.name);
export const repoValue = (r: RepoName | null) => (r === null ? "" : `${r.host}/${r.owner}/${r.name}`);
/** Same names in two accounts get their owner. */
export const repoLabel = (r: RepoName, all: readonly RepoName[]) => (all.filter((x) => x.name.toLowerCase() === r.name.toLowerCase()).length > 1 ? `${r.owner}/${r.name}` : r.name);
export const whoText = (agent: string | null) => (agent === null ? "Reminds you" : titleOf(agent));

const big = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** "Today at 10:12", "Yesterday", "Monday". */
export function timeText(at: string, now = new Date()): string {
  const day = big(dayText(at, now));
  return day === "Today" ? `Today at ${clock(at)}` : day;
}
export const nextText = (at: string, now = new Date()) => {
  const d = new Date(at);
  const days = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() - new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) / 86_400_000);
  return `Next: ${days <= 0 ? "today" : days === 1 ? "tomorrow" : DAYS[d.getDay()]} at ${clock(at)}`;
};

export const RUN: Record<RunState, { words: string; tone: PillTone }> = {
  waiting: { words: STATE.waiting, tone: "quiet" },
  working: { words: STATE.working, tone: "busy" },
  needs: { words: STATE.needs, tone: "ask" },
  done: { words: STATE.finished, tone: "quiet" },
  failed: { words: STATE.failed, tone: "bad" },
  stopped: { words: STATE.stopped, tone: "quiet" },
};
/** Where a click on a run leads. */
export const runHref = (r: Pick<AutomationRun, "decisionId" | "href" | "threadId">): string | null => (r.decisionId !== null ? `${HREF.inbox}/${encodeURIComponent(r.decisionId)}` : (r.href ?? (r.threadId === null ? null : `/chat/${encodeURIComponent(r.threadId)}`)));

export const inRepo = (repo: RepoName | null, of: RepoName | null) => repo === null || of === null || sameRepo(repo, of);
export const onCount = (all: readonly Automation[]) => `${all.filter((a) => a.on).length} of ${all.length} on`;

/** All of the tree in the order it stands there. */
export const allRows = (c: Connected): WatchedRow[] => [...c.jira.tickets, ...c.opened, ...c.github.flatMap((a) => a.repos.flatMap((r) => r.pulls))];
/** What a wide page shows before the user picked something. A review fills the page, so that one is only opened by a click. */
export const firstRow = (c: Connected): WatchedRow | null => allRows(c).find((r) => r.state.tone === "ask" && r.review === null) ?? null;
export const needCount = (rows: readonly WatchedRow[]): number => new Set(rows.filter((r) => r.state.tone === "ask").map((r) => r.key)).size;
export const needText = (n: number) => (n === 1 ? "1 needs you" : `${n} need you`);
/** "GitHub / work-account / api-server" */
export const pathText = (r: WatchedRow) => (r.kind === "ticket" ? "Jira" : ["GitHub", r.account, r.repo?.name].filter(Boolean).join(" / "));

/** Folded or not, as the user left it. `usual` = how it is while they did not touch it. */
export const isOpen = (touched: ReadonlySet<string>, key: string, usual = true): boolean => (usual ? !touched.has(key) : touched.has(`${key}:open`));
/** What is remembered after a click on it. Both ways, so it stays as they left it when `usual` changes. */
export function toggled(touched: ReadonlySet<string>, key: string, usual = true): Set<string> {
  const next = new Set(touched);
  const open = isOpen(touched, key, usual);
  next.delete(open ? `${key}:open` : key);
  next.add(open ? key : `${key}:open`);
  return next;
}
