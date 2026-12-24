import type { DbCell, DbEdit, DbRows } from "../../../../shared/database.ts";
import { cellText, countText, isWhole } from "./grid.ts";

/** Changes in the grid that are not saved yet, in the order they were made, so the last can be taken back. */
export type Step =
  | { do: "set"; row: string; column: string; value: string | null; /** What the database has; undefined in a new row. */ was: DbCell | undefined; /** What the user saw, when somebody else changed it after that. */ before?: DbCell }
  | { do: "add"; row: string }
  | { do: "delete"; rows: string[]; /** What the database has in them, by row and column: only whole values. */ was?: Record<string, Record<string, string | null>>; before?: Record<string, Record<string, DbCell>>; now?: Record<string, Record<string, DbCell>> };

const NEW = "new:";
export const isNew = (row: string): boolean => row.startsWith(NEW);

/** How a row is known, also after the page is read again. Null = its key can't be told, so it can't be changed. */
export function rowId(columns: DbRows["columns"], cells: readonly DbCell[], key: readonly string[]): string | null {
  if (key.length === 0) return null;
  const out: Record<string, string | null> = {};
  for (const k of key) {
    const cell = cells[columns.findIndex((c) => c.name === k)];
    if (!isWhole(cell)) return null;
    out[k] = cell;
  }
  return JSON.stringify(out);
}

/** The whole values of a row, by column. A cut one can't be compared, so it is left out. */
export const wholeOf = (columns: DbRows["columns"], cells: readonly DbCell[]): Record<string, string | null> =>
  Object.fromEntries(columns.flatMap((c, i) => (isWhole(cells[i]) ? [[c.name, cells[i]]] : [])));

export interface Other { before: DbCell; now: DbCell }

export interface Changes {
  /** By row, then by column. */
  set: Map<string, Map<string, string | null>>;
  added: string[];
  deleted: Set<string>;
  /** Cells of these rows that somebody else changed meanwhile, by row and column. */
  others: Map<string, Map<string, Other>>;
  /** Rows that are touched. */
  count: number;
}

export function changesOf(steps: readonly Step[]): Changes {
  const set: Changes["set"] = new Map();
  let added: string[] = [];
  const deleted = new Set<string>();
  const others: Changes["others"] = new Map();
  for (const s of steps) {
    if (s.do === "add") added.push(s.row);
    else if (s.do === "delete") {
      for (const r of s.rows) isNew(r) ? (added = added.filter((a) => a !== r)) : deleted.add(r);
      for (const r of s.rows) {
        set.delete(r);
        const before = Object.entries(s.before?.[r] ?? {});
        before.length > 0 ? others.set(r, new Map(before.map(([c, v]) => [c, { before: v, now: s.now?.[r]?.[c] ?? null }]))) : others.delete(r);
      }
    } else {
      const row = set.get(s.row) ?? new Map<string, string | null>();
      // Written back to what it was: no change.
      if (s.was !== undefined && isWhole(s.was) && s.was === s.value) row.delete(s.column);
      else row.set(s.column, s.value);
      row.size > 0 ? set.set(s.row, row) : set.delete(s.row);
      const marks = others.get(s.row) ?? new Map<string, Other>();
      s.before !== undefined && s.was !== undefined && row.has(s.column) ? marks.set(s.column, { before: s.before, now: s.was }) : marks.delete(s.column);
      marks.size > 0 ? others.set(s.row, marks) : others.delete(s.row);
    }
  }
  return { set, added, deleted, others, count: added.length + deleted.size + [...set.keys()].filter((r) => !isNew(r)).length };
}

export const addRow = (steps: readonly Step[], number: number): Step[] => [...steps, { do: "add", row: `${NEW}${number}` }];

export function asEdits(steps: readonly Step[]): DbEdit[] {
  const { set, added, deleted } = changesOf(steps);
  const values = (m: Map<string, string | null> | undefined) => Object.fromEntries(m ?? []);
  // What the user saw when he made the change, so one of somebody else meanwhile is noticed. The last look counts.
  const seen = new Map<string, Record<string, string | null>>();
  const gone: Record<string, Record<string, string | null>> = {};
  for (const s of steps) {
    if (s.do === "delete") Object.assign(gone, s.was);
    else if (s.do === "set") {
      const { [s.column]: _, ...others } = seen.get(s.row) ?? {};
      seen.set(s.row, s.was !== undefined && isWhole(s.was) ? { ...others, [s.column]: s.was } : others);
    }
  }
  const was = (row: string, m: Map<string, string | null>) => Object.fromEntries(Object.entries(seen.get(row) ?? {}).filter(([c]) => m.has(c)));
  const key = (row: string) => JSON.parse(row) as Record<string, string | null>;
  return [
    ...[...deleted].map((r): DbEdit => ({ do: "delete", key: key(r), was: gone[r] ?? {} })),
    ...[...set].filter(([r]) => !isNew(r)).map(([r, m]): DbEdit => ({ do: "update", key: key(r), set: values(m), was: was(r, m) })),
    ...added.map((r): DbEdit => ({ do: "insert", set: values(set.get(r)) })),
  ];
}

/** Rows of the database that are changed or deleted here, wherever they are. */
export function touched(steps: readonly Step[]): string[] {
  const { set, deleted } = changesOf(steps);
  return [...deleted, ...[...set.keys()].filter((r) => !isNew(r))];
}

/** Rows as the database has them now, by column. Null = it is not there any more; missing = it was not looked at. */
export type Fresh = ReadonlyMap<string, Record<string, DbCell> | null>;
export interface Merged {
  steps: Step[];
  /** What is another one than when it was changed here: how many rows, and in which columns. */
  changed: { rows: number; columns: string[] };
  /** Rows that are not there any more. What was done to them is left out of `steps`. */
  gone: number;
}
const same = (a: DbCell | undefined, b: DbCell | undefined) => JSON.stringify(a) === JSON.stringify(b);

/** The changes that are not saved, on top of the rows as they are now. Nothing of the user is lost but what he did to rows that are gone. */
export function mergeInto(steps: readonly Step[], fresh: Fresh): Merged {
  const rows = new Set<string>();
  const columns = new Set<string>();
  const mine = changesOf(steps);
  const told = (row: string, column: string) => (rows.add(row), columns.add(column));
  /** What the user saw first; nothing when the database has just that again. */
  const beforeOf = (saw: DbCell, now: DbCell) => (same(saw, now) ? {} : { before: saw });
  const next = steps.flatMap((s): Step[] => {
    if (s.do === "add") return [s];
    if (s.do === "set") {
      const { before, ...step } = s;
      const now = fresh.get(s.row);
      if (now === null) return [];
      if (now === undefined || s.was === undefined || !(s.column in now)) return [s];
      const has = now[s.column]!;
      if (mine.set.get(s.row)?.has(s.column) && !same(s.was, has)) told(s.row, s.column);
      return [{ ...step, was: has, ...beforeOf(before !== undefined ? before : s.was, has) }];
    }
    const left = s.rows.filter((r) => fresh.get(r) !== null);
    if (left.length === 0) return [];
    const was = { ...s.was };
    const before = { ...s.before };
    const nowOf = { ...s.now };
    for (const r of left) {
      const now = fresh.get(r);
      if (!now) continue;
      for (const [c, v] of Object.entries(s.was?.[r] ?? {})) if (c in now && !same(v, now[c])) told(r, c);
      const saw = { ...s.was?.[r], ...s.before?.[r] };
      before[r] = Object.fromEntries(Object.entries(saw).filter(([c, v]) => c in now && !same(v, now[c])));
      nowOf[r] = Object.fromEntries(Object.keys(before[r]).map((c) => [c, now[c]!]));
      was[r] = Object.fromEntries(Object.entries(now).filter((e): e is [string, string | null] => isWhole(e[1])));
    }
    return [{ do: "delete", rows: left, was, before, now: nowOf }];
  });
  return { steps: next, changed: { rows: rows.size, columns: [...columns] }, gone: touched(steps).filter((r) => fresh.get(r) === null).length };
}

/** Why it was not saved and what to do. Null = the rows are as they were, so it was something else. */
export function staleText({ changed, gone }: Pick<Merged, "changed" | "gone">): string | null {
  if (changed.rows === 0 && gone === 0) return null;
  const what = [
    changed.rows > 0 && `${countText(changed.rows, "row")} changed in the database meanwhile (${changed.columns.slice(0, 10).join(", ")}${changed.columns.length > 10 ? " and more" : ""}).`,
    gone > 0 && `${countText(gone, "row")} ${gone === 1 ? "is" : "are"} not there any more.`,
  ];
  return `Nothing was saved: ${what.filter(Boolean).join(" ")} Load the table again, ${changed.rows > 0 ? "look at the marked cells, then press Save" : "then save what is left"}.`;
}
export const goneText = (gone: number): string => (gone === 1 ? "1 row is not in the database any more, so your change to it was dropped." : `${gone} rows are not in the database any more, so your changes to them were dropped.`);

const short = (cell: DbCell) => {
  const text = cell === null ? "NULL" : cell === "" ? "empty" : cellText(cell);
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
};
/** Marked cells that are not among these rows, each with its row, to find them. */
export const othersElsewhere = ({ others }: Changes, shown: readonly (string | null)[]): string[] =>
  [...others].flatMap(([row, cells]) => (shown.includes(row) ? [] : [...cells].map(([column, other]) => `${Object.entries(JSON.parse(row) as Record<string, string | null>).map(([k, v]) => `${k} ${v ?? "NULL"}`).join(", ")}, ${column}\n${otherText(other)}`)));
export const otherText = ({ before, now }: Other): string => `Somebody else changed this meanwhile.\nIn the database now: ${short(now)}\nBefore: ${short(before)}`;
