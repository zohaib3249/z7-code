import { clock } from "../../../shared/clock.ts";
import type { RepoAge, TerminalPlan, WaitingNotes } from "../../../shared/protocol.ts";
import { dayText } from "./day.ts";

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/** "today 14:10" */
export const timeText = (at: string, now = new Date()): string => `${dayText(at, now)} ${clock(at)}`;

/** "14 commits since its pages, 2 touch files they name". Null = they are current, or it isn't known. */
export function ageShort(age: RepoAge | undefined): string | null {
  if (!age || age.unknown !== null || age.commits === 0) return null;
  return `${plural(age.commits, "commit")} since its pages${age.touching === 0 ? "" : `, ${age.touching} ${age.touching === 1 ? "touches" : "touch"} files they name`}`;
}

/** The same as whole sentences, for the page about the repo. */
export function ageLong(age: RepoAge, now = new Date()): string {
  const from = age.from === null ? "an older version of the code" : dayText(`${age.from}T12:00:00`, now);
  const since = `Its pages are from ${from}. Since then ${plural(age.commits, "commit")} came to ${age.line}`;
  const gone = age.files.filter((f) => f.gone).length;
  const named = age.touching === 0 ? ", none in a file the pages name for a connection." : `. ${age.touching === age.commits ? (age.commits === 1 ? "It touches" : "All of them touch") : `${age.touching} of them ${age.touching === 1 ? "touches" : "touch"}`} files the pages name for a connection.`;
  return `${since}${named}${gone === 0 ? "" : ` ${gone === 1 ? "One of these files is" : `${gone} of these files are`} gone.`}`;
}

/** "3 notes … are not in the pages yet: web-shop (feat-sales, fix-cart), api (main)" */
export function waitingText(waiting: readonly WaitingNotes[]): string | null {
  if (waiting.length === 0) return null;
  const count = waiting.reduce((n, w) => n + w.count, 0);
  const repos = [...new Set(waiting.map((w) => w.repo))];
  const named = repos.slice(0, 4).map((r) => {
    const branches = waiting.filter((w) => w.repo === r).map((w) => w.branch);
    return `${r} (${branches.slice(0, 3).join(", ")}${branches.length > 3 ? ` and ${branches.length - 3} more` : ""})`;
  });
  return `${plural(count, "note")} from work on branches ${count === 1 ? "is" : "are"} not in the pages yet: ${named.join(", ")}${repos.length > 4 ? ` and ${repos.length - 4} more repos` : ""}.`;
}

/** Nothing of Claude Code and no code would change, only where it looks. */
export const onlyPlace = (plan: TerminalPlan): boolean => plan.files.length === 0 && plan.scripts.length === 0;
