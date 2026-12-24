import { clock } from "../../../shared/clock.ts";
import type { Bringing, ClaudeSessionLine, ClaudeSessions, Run, SessionPlace, Thread } from "../../../shared/protocol.ts";
import { age } from "./sidebar.ts";

const WEEK_MS = 7 * 86_400_000;

const dayOf = (at: string, now: number) => new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(new Date(at).getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" }) });

/** "Ran in ~/code/shop, 2 h ago, 14 messages, on fix-login"; nothing about the folder when that is the one it stands under. */
export function sessionText(s: ClaudeSessionLine, now: number, under: string | null): string {
  const used = now - Date.parse(s.lastUsedAt) < WEEK_MS ? age(s.lastUsedAt, now) : dayOf(s.lastUsedAt, now);
  const inner = under !== null && s.folder.startsWith(`${under}/`) ? s.folder.slice(under.length + 1) : null;
  return [s.folder === under || inner !== null ? null : `Ran in ${s.folder}`, used, s.gone ? "its folder is gone" : null, s.messages === null ? null : s.messages === 1 ? "1 message" : `${s.messages} messages`, s.branch === null ? null : `on ${s.branch}`, inner === null ? null : `in ${inner}`].filter(Boolean).join(", ");
}

/** Every word that is typed is somewhere in it. */
export function sessionsWith(all: readonly ClaudeSessionLine[], typed: string): ClaudeSessionLine[] {
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
  return all.filter((s) => {
    const text = `${s.title} ${s.branch ?? ""} ${s.folder}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

export interface PlaceGroup extends SessionPlace {
  sessions: ClaudeSessionLine[];
}
/** By folder, the one that was used last first, as the sessions come. */
export function byPlace(sessions: readonly ClaudeSessionLine[], places: ClaudeSessions["places"]): PlaceGroup[] {
  const groups = new Map<string, PlaceGroup>();
  for (const s of sessions) {
    const group = groups.get(s.place) ?? { folder: s.place, repo: null, goes: "none" as const, ...places.find((p) => p.folder === s.place), sessions: [] };
    group.sessions.push(s);
    groups.set(s.place, group);
  }
  return [...groups.values()];
}

const many = (n: number) => (n === 1 ? "1 session" : `${n} sessions`);
/** How far it is, or how it ended. */
export function bringingText({ total, done, failed, running, stopped }: Bringing): string {
  if (running) return `Bringing in ${many(total)}: ${done + failed.length} done`;
  const left = total - done - failed.length;
  return [`${many(done)} ${done === 1 ? "is" : "are"} in the left bar now, sorted by when you last used ${done === 1 ? "it" : "them"}.`, stopped && left > 0 ? `You stopped before the other ${left}.` : null, failed.length > 0 ? `${many(failed.length)} could not be brought in:` : null].filter(Boolean).join(" ");
}

/** Goes on with this chat in the terminal. Null = Claude has not answered in it yet. */
export function terminalCommand({ claudeSessionId, claudeSessionReady, worktreePath }: Pick<Thread, "claudeSessionId" | "claudeSessionReady" | "worktreePath">): string | null {
  if (!claudeSessionReady || claudeSessionId === null || worktreePath === null) return null;
  return `cd '${worktreePath.replaceAll("'", `'\\''`)}' && claude --resume ${claudeSessionId}`;
}

/** Under the last message of each part that was not written here: "From Claude, until 21 Dec 14:02". */
export function untilText(runs: readonly Run[], run: Run): string | null {
  if (run.source !== "terminal") return null;
  const at = runs.findIndex((r) => r.id === run.id);
  if (runs[at + 1]?.source === "terminal") return null;
  const isStart = runs.slice(0, at).every((r) => r.source === "terminal");
  const end = run.completedAt ?? run.requestedAt;
  return `From ${isStart ? "Claude" : "the terminal"}, until ${dayOf(end, Date.now())} ${clock(end)}`;
}
