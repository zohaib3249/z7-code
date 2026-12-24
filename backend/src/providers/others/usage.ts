import type { ClaudeWindow } from "../../../../shared/limits.ts";

/** How much of a plan is used, as its program says. `problem` = why there is no number, in plain words. */
export interface ProgramUsage {
  windows: Omit<ClaudeWindow, "at">[];
  problem: string | null;
}
export const noUsage = (problem: string): ProgramUsage => ({ windows: [], problem });

interface CodexWindow {
  usedPercent?: number;
  resetsAt?: number | null;
  windowDurationMins?: number | null;
}
interface CodexSnapshot {
  primary?: CodexWindow | null;
  secondary?: CodexWindow | null;
  planType?: string | null;
  individualLimit?: { remainingPercent?: number; resetsAt?: number | null } | null;
}
export interface CodexLimits {
  rateLimits?: CodexSnapshot | null;
  rateLimitsByLimitId?: Record<string, CodexSnapshot | undefined> | null;
}

const DAY = 24 * 60;
const inWords = (mins: number): string => (mins >= 28 * DAY ? "Monthly limit" : mins >= 7 * DAY ? "Weekly limit" : mins % 60 === 0 ? `${mins / 60}-hour limit` : `${mins}-minute limit`);
const at = (seconds: number | null | undefined): string | null => (seconds ? new Date(seconds * 1000).toISOString() : null);

/** Answer of Codex to `account/rateLimits/read`. */
export function codexUsage({ rateLimits, rateLimitsByLimitId }: CodexLimits): ProgramUsage {
  const said = rateLimitsByLimitId?.codex ?? rateLimits;
  const monthly = said?.planType === "free" || said?.planType === "go";
  const windows = ([["primary", monthly ? 30 * DAY : 5 * 60], ["secondary", 7 * DAY]] as const).flatMap(([id, usual]) => {
    const w = said?.[id];
    return typeof w?.usedPercent === "number" ? [{ id, name: inWords(w.windowDurationMins ?? usual), percent: w.usedPercent, resetsAt: at(w.resetsAt) }] : [];
  });
  const own = said?.individualLimit;
  if (typeof own?.remainingPercent === "number") windows.push({ id: "own" as "primary", name: "Monthly limit of your team", percent: 100 - own.remainingPercent, resetsAt: at(own.resetsAt) });
  return windows.length === 0 ? noUsage("Codex gives no percent for this sign-in, as with an API key.") : { windows, problem: null };
}

interface Bucket {
  id?: string;
  name?: string;
  window?: string;
  remaining_fraction?: number;
  reset_time?: string;
}

/** What `agy usage --json` prints. Adapted from T3 Code (MIT, © 2026 T3 Tools Inc., docs/licences/t3code.txt): antigravityUsageLimits.ts. */
export function antigravityUsage(printed: string): ProgramUsage | null {
  let said: { status?: string; command?: { data?: { groups?: { name?: string; buckets?: Bucket[] }[] } } };
  try {
    said = JSON.parse(printed.trim());
  } catch {
    return null;
  }
  if (said?.status !== "SUCCESS") return null;
  const windows = (said.command?.data?.groups ?? []).flatMap((g) =>
    (g.buckets ?? []).flatMap((b, i) => {
      if (typeof b.remaining_fraction !== "number" || !Number.isFinite(b.remaining_fraction)) return [];
      const kind = b.window === "5h" ? "5-hour limit" : b.window === "weekly" ? "Weekly limit" : b.name?.trim() || "Limit";
      const models = g.name?.trim().replace(/\s+models$/i, "");
      const resets = Date.parse(b.reset_time ?? "");
      // One nothing was used of says the year 1970: it has not begun.
      return [{ id: b.id ?? `${g.name}-${i}`, name: models ? `${kind}, ${models}` : kind, percent: Math.min(100, Math.max(0, (1 - b.remaining_fraction) * 100)), resetsAt: resets > 0 ? new Date(resets).toISOString() : null }];
    }),
  );
  return windows.length === 0 ? null : { windows, problem: null };
}

const PERIODS: Record<string, string> = { monthly: "Monthly limit", weekly: "Weekly limit", daily: "Daily limit" };
const parsed = (printed: string): Record<string, unknown> | null => {
  try {
    const said: unknown = JSON.parse(printed.trim());
    return typeof said === "object" && said !== null ? (said as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

/** What `grok usage --json` prints; newer Cursor programs have it too. */
export function grokUsage(printed: string): ProgramUsage | null {
  const said = parsed(printed) as { usedPercent?: unknown; period?: string; resetsAt?: string } | null;
  if (typeof said?.usedPercent !== "number") return null;
  return { windows: [{ id: "plan", name: PERIODS[said.period ?? ""] ?? "Limit of your plan", percent: said.usedPercent, resetsAt: day(Date.parse(said.resetsAt ?? "")) }], problem: null };
}
const day = (ms: number | undefined): string | null => (ms !== undefined && ms > 0 ? new Date(ms).toISOString() : null);

interface GoMeter {
  percent?: number;
  resetsAt?: number;
}
/** What OpenCode answers to `/api/experimental/usage/limits`. It has numbers only for its own Go plan and for budgets. */
export function openCodeUsage(printed: string): ProgramUsage | null {
  const said = parsed(printed) as { data?: { go?: Record<string, GoMeter | undefined>; budgets?: { id?: string; limit?: number; spent?: number; resetsAt?: number }[] } | null } | null;
  if (said === null || said.data === undefined) return null;
  const go = ([["rolling", "5-hour limit"], ["weekly", "Weekly limit"], ["monthly", "Monthly limit"]] as const).flatMap(([id, name]) => {
    const m = said.data?.go?.[id];
    return typeof m?.percent === "number" ? [{ id, name, percent: m.percent, resetsAt: day(m.resetsAt) }] : [];
  });
  const budgets = (said.data?.budgets ?? []).flatMap((b, i) => (typeof b.limit === "number" && b.limit > 0 && typeof b.spent === "number" ? [{ id: b.id ?? `budget-${i}`, name: "Budget of your workspace", percent: Math.min(100, (b.spent / b.limit) * 100), resetsAt: day(b.resetsAt) }] : []));
  const windows = [...go, ...budgets];
  if (windows.length > 0) return { windows, problem: null };
  return noUsage(said.data === null ? "OpenCode has limits only with its own Go plan, and you are not signed in to that." : "Your OpenCode account has no Go plan, so there is no limit to show.");
}

/** What the screen of Cursor shows after `/usage`. It names the day it starts anew without the year. */
export function cursorUsage(screen: string, now = Date.now()): ProgramUsage | null {
  if (/not logged in|(log|sign) in/i.test(screen)) return noUsage("Sign in to Cursor to see its limits.");
  if (/not available/i.test(screen)) return noUsage("Cursor shows no percent for your plan.");
  const last = screen.slice(screen.lastIndexOf("Usage •"));
  const [, month, date] = /Resets ([A-Z][a-z]{2}) (\d{1,2})/.exec(last) ?? [];
  const year = new Date(now).getUTCFullYear();
  const ends = month === undefined ? undefined : [year, year + 1].map((y) => Date.parse(`${date} ${month} ${y} 00:00 UTC`)).find((at) => at > now - 24 * 3600_000);
  const windows = ([["Included", "Monthly limit"], ["Auto", "Monthly limit, Auto"], ["API", "Monthly limit, picked models"]] as const).flatMap(([row, name]) => {
    const used = new RegExp(`^\\s*${row}\\s+(\\d+)% used`, "m").exec(last)?.[1];
    return used === undefined ? [] : [{ id: row, name, percent: Number(used), resetsAt: day(ends) }];
  });
  return windows.length === 0 ? null : { windows, problem: null };
}
