import type { DbKind, DbShown, DbShownNames } from "../../../shared/database.ts";

/**
 * What of these is shown. `first` = the one that is shown while nothing was picked. What was picked and is gone doesn't
 * count, and one that is new on the server stays off; one the user made here is shown.
 */
export function shownOf(picked: DbShownNames | undefined, all: readonly string[], first: string | null): string[] {
  const { only, made = [] } = picked ?? {};
  const there = only?.filter((n) => all.includes(n));
  const base = there && (there.length > 0 || only!.length === 0) ? there : first === null ? [] : [first];
  return all.filter((n) => base.includes(n) || made.includes(n));
}

const plus = (now: DbShownNames | undefined, name: string): DbShownNames => ({ ...now, made: [...new Set([...(now?.made ?? []), name])] });
export const withDatabase = (shown: DbShown, name: string): DbShown => ({ ...shown, databases: plus(shown.databases, name) });
export const withSchema = (shown: DbShown, database: string, name: string): DbShown => ({ ...shown, schemas: { ...shown.schemas, [database]: plus(shown.schemas?.[database], name) } });
/** It keeps its place, and what is shown in it. */
export function withRenamed(shown: DbShown, name: string, to: string): DbShown {
  const { only, made } = shown.databases ?? {};
  const { [name]: inside, ...others } = shown.schemas ?? {};
  const kept = { ...shown, schemas: inside ? { ...others, [to]: inside } : others };
  return only?.includes(name) ? { ...kept, databases: { only: only.map((n) => (n === name ? to : n)), ...(made && { made }) } } : withDatabase(kept, to);
}

const CREATES = /\bcreate\s+(database|schema)\s+(?:if\s+not\s+exists\s+)?(?!authorization\b)("(?:[^"]|"")+"|`(?:[^`]|``)+`|\[(?:[^\]]|\]\])+\]|[^\s;("'`]+)/gi;
/** The databases and schemas a text makes. One too many does no harm: what isn't there isn't shown. */
export function madeBy(sql: string, kind: DbKind): { what: "database" | "schema"; name: string }[] {
  return [...sql.matchAll(CREATES)].map(([, what, word]) => {
    const quote = word![0]!;
    const end = quote === "[" ? "]" : quote;
    const name = /["`[]/.test(quote) ? word!.slice(1, -1).replaceAll(end + end, end) : kind === "postgres" ? word!.toLowerCase() : word!;
    return { what: kind === "mysql" || what!.toLowerCase() === "database" ? "database" : "schema", name };
  });
}
