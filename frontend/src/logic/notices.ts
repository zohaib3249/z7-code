import type { Notice } from "../../../shared/protocol.ts";

const KEY = "z7:told";
/** More than ever happen in the minutes the server looks back. */
const KEEP = 300;

/**
 * The ones that were not told yet, in this or another tab; from now on they are. Null = the first time in this
 * browser: what is there already is not news.
 */
export function takeNew(storage: Pick<Storage, "getItem" | "setItem">, notices: readonly Notice[]): Notice[] {
  let told: string[] | null = null;
  try {
    const kept: unknown = JSON.parse(storage.getItem(KEY) ?? "null");
    if (Array.isArray(kept)) told = kept.filter((x) => typeof x === "string");
  } catch {
    // unreadable: as if it was the first time
  }
  const fresh = notices.filter((n) => !told?.includes(n.id));
  if (told === null || fresh.length > 0) storage.setItem(KEY, JSON.stringify([...(told ?? []), ...fresh.map((n) => n.id)].slice(-KEEP)));
  return told === null ? [] : fresh;
}
