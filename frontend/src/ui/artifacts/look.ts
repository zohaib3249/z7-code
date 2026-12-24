import { useSyncExternalStore } from "react";
import { drawn, isDark, onTheme } from "../../logic/theme.ts";

export const useDark = (): boolean => useSyncExternalStore(onTheme, isDark);

const NAMES = ["page", "card", "ink", "quiet", "line", "accent", "raised", "edge"] as const;
const SERIES = Array.from({ length: 8 }, (_, i) => `--series-${i + 1}`);
/** The app's colours for a drawing, in light or in dark, whatever the app shows right now. */
export function coloursFor(dark: boolean): Record<string, string> & { series: string[] } {
  const read = (name: string) => drawn(name, 1, dark).slice(0, 7);
  const all: Record<string, string> = Object.fromEntries(NAMES.map((name) => [name, read(`--color-${name}`)]));
  return Object.assign(all, { fill: all.raised!, series: SERIES.map(read) });
}
