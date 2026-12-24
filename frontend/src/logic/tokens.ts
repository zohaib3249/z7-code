import type { Run, Used } from "../../../shared/protocol.ts";
import { tookText } from "./pull.ts";

/** "950", "12.4k", "1.2M" */
export function short(n: number): string {
  if (n < 1000) return String(Math.round(n));
  const [value, unit] = n < 999_500 ? [n / 1000, "k"] : [n / 1_000_000, "M"];
  return `${value < 99.95 ? value.toFixed(1).replace(/\.0$/, "") : Math.round(value)}${unit}`;
}
export const tokensText = (n: number): string => `${short(n)} ${n === 1 ? "token" : "tokens"}`;
/** An estimate, so never more exact than cents. */
export const costText = (dollars: number): string => (dollars === 0 ? "$0" : dollars < 0.01 ? "under $0.01" : `$${dollars.toFixed(2)}`);
/** "48k tokens, about $0.21, 1 min 12 s": one answer with its helpers. "" = Claude gave no numbers. */
export function usedText({ usage, costUsd, startedAt, completedAt }: Pick<Run, "usage" | "costUsd" | "startedAt" | "completedAt">): string {
  const all = usage?.used ?? [];
  const tokens = all.reduce((n, t) => n + t.input + t.output + t.cacheWritten + t.cacheRead, 0);
  if (tokens === 0) return "";
  const dollars = costUsd ?? all.reduce((n, t) => n + t.dollars, 0);
  const cost = dollars <= 0 ? "" : dollars < 0.01 ? costText(dollars) : `about ${costText(dollars)}`;
  return [tokensText(tokens), cost, startedAt && completedAt ? tookText(Date.parse(completedAt) - Date.parse(startedAt)) : ""].filter(Boolean).join(", ");
}
/** Read again from what Claude already knew: cheap, and most of a long chat. */
export const fromMemory = (u: Pick<Used, "tokens" | "cacheRead">): number => (u.tokens === 0 ? 0 : Math.round((u.cacheRead / u.tokens) * 100));
/** "claude-opus-5-5" → "Opus 5.5" */
export function modelName(id: string): string {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?!\d)/.exec(id);
  return m ? `${m[1]!.charAt(0).toUpperCase()}${m[1]!.slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ""}` : id;
}
