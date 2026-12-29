// Several things picked to be started together, as one `PreviewCommand.entry`.
const SOME = "some:";

/** `ids` = `PreviewOffer.id`s; one that is itself a set counts as what is in it. */
export const setOf = (ids: readonly string[]): string => `${SOME}${JSON.stringify([...new Set(ids.flatMap((id) => idsOf(id) ?? [id]))])}`;

/** Null = it is not a set. */
export function idsOf(entry: string | undefined): string[] | null {
  if (!entry?.startsWith(SOME)) return null;
  try {
    const ids: unknown = JSON.parse(entry.slice(SOME.length));
    return Array.isArray(ids) && ids.length > 0 && ids.length <= 24 && ids.every((x) => typeof x === "string") ? ids : null;
  } catch {
    return null;
  }
}

/** What a command is called among the offers. */
export const idOf = (c: { command: string; folder: string; entry?: string }): string => c.entry ?? `app:${c.folder}:${c.command}`;
