import type { IconName } from "../ui/icons.tsx";

/** One thing to pick in a dropdown. */
export interface Choice<V extends string = string> {
  value: V;
  label: string;
  icon?: IconName;
  /** More about it, in small letters under it. It is searched too. */
  note?: string | null;
}

/** With more than this many there is a search field. */
export const SEARCH_FROM = 6;

/** Every word that was typed is somewhere in it, in any order. What begins with it comes first. */
export function searched<C extends Choice>(all: readonly C[], typed: string): C[] {
  const asked = typed.trim().toLowerCase();
  if (asked === "") return [...all];
  const words = asked.split(/\s+/);
  const found = all.filter((c) => {
    const text = `${c.label} ${c.note ?? ""}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
  const first = (c: C) => (c.label.toLowerCase().startsWith(asked) ? 0 : c.label.toLowerCase().includes(asked) ? 1 : 2);
  return found.sort((a, b) => first(a) - first(b));
}

/** Words by value, as things to pick. */
export const choices = <V extends string>(words: Readonly<Record<V, string>>): Choice<V>[] => (Object.keys(words) as V[]).map((value) => ({ value, label: words[value] }));
