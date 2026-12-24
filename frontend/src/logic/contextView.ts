import type { ContextView } from "../../../shared/context.ts";
import { short } from "./tokens.ts";

/** In percent. Null = nobody knows how much fits. Never 0 when there is something. */
export const contextShare = ({ used, size }: Pick<ContextView, "used" | "size">): number | null => (size === null ? null : Math.max(1, Math.min(100, Math.round((used / size) * 100))));

/** For all chats, as the setting takes it. "" = the program decides. */
export const SHORTEN_CHOICES = [
  { value: "", label: "Nearly full" },
  ...[100_000, 200_000, 400_000, 700_000].map((n) => ({ value: String(n), label: `${short(n)} tokens` })),
];

/** What will happen by itself. */
export function shortenText({ shortensAt }: Pick<ContextView, "shortensAt">, name: string): string {
  const goes = "A summary takes the place of the older messages. You still see them all here.";
  return shortensAt === null ? `${name} decides when. ${goes}` : `Next time at about ${short(shortensAt)} tokens, in all chats. ${goes}`;
}
