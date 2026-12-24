import type { SDKRateLimitInfo } from "@anthropic-ai/claude-agent-sdk";

/** What Claude said about one of its limits. */
export interface Seen {
  id: string;
  name: string;
  /** 0 to 100. */
  percent: number;
  /** ISO. Null = it did not say. */
  resetsAt: string | null;
}
/** `plan` false = this sign-in has none, like an API key. */
export type Reading = { plan: false } | { plan: true; windows: Seen[] };

const NAMES: Record<string, string> = { five_hour: "5-hour limit", seven_day: "Weekly limit", seven_day_opus: "Weekly limit for Opus", seven_day_sonnet: "Weekly limit for Sonnet" };

type Raw = Record<string, unknown>;
const isRaw = (v: unknown): v is Raw => typeof v === "object" && v !== null && !Array.isArray(v);
const percentOf = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v * 10) / 10 : null);
const isoOf = (ms: number): string | null => (Number.isFinite(ms) && Math.abs(ms) < 8.64e15 ? new Date(ms).toISOString() : null);

/** The answer to "how much is used": percent from 0 to 100, times as text. The call is not promised to stay, so nothing about it is taken for granted. Null = not readable. */
export function readUsage(raw: unknown): Reading | null {
  if (!isRaw(raw) || typeof raw.rate_limits_available !== "boolean") return null;
  if (!raw.rate_limits_available) return { plan: false };
  if (!isRaw(raw.rate_limits)) return null;
  const windows: Seen[] = [];
  const add = (id: string, name: string, w: unknown) => {
    const percent = isRaw(w) ? percentOf(w.utilization) : null;
    if (percent !== null) windows.push({ id, name, percent, resetsAt: typeof (w as Raw).resets_at === "string" ? isoOf(Date.parse((w as Raw).resets_at as string)) : null });
  };
  for (const [id, name] of Object.entries(NAMES)) add(id, name, raw.rate_limits[id]);
  const { model_scoped: models } = raw.rate_limits;
  for (const m of Array.isArray(models) ? (models as unknown[]) : []) if (isRaw(m) && typeof m.display_name === "string" && m.display_name !== "") add(`model:${m.display_name.toLowerCase()}`, `Weekly limit for ${m.display_name.slice(0, 40)}`, m);
  return windows.length === 0 ? null : { plan: true, windows };
}

/** What comes with an answer: a share from 0 to 1, times in seconds. */
export function readEvent(info: SDKRateLimitInfo): Seen[] {
  const out = new Map<string, Seen>();
  const add = (id: string | undefined, share: unknown, seconds: unknown, full: boolean) => {
    const name = id === undefined ? undefined : NAMES[id];
    const percent = percentOf(typeof share === "number" ? share * 100 : full ? 100 : null);
    if (name !== undefined && percent !== null) out.set(id!, { id: id!, name, percent: full ? Math.max(100, percent) : percent, resetsAt: typeof seconds === "number" ? isoOf(seconds * 1000) : null });
  };
  // Newer versions tell all of them at once; not in the types yet.
  const all = (info as { unifiedWindows?: unknown }).unifiedWindows;
  if (isRaw(all)) for (const [id, w] of Object.entries(all)) if (isRaw(w)) add(id, w.utilization, w.resetsAt, w.status === "rejected");
  add(info.rateLimitType, info.utilization, info.resetsAt, info.status === "rejected");
  return [...out.values()];
}
