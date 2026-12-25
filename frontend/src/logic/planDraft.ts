import { changesText, fileText, moveText, planOnly, readChanges, readFileText, readMove, type Plan, type PlanRepo, type PlanTest, type PlanVersion } from "../../../shared/plan.ts";

type Row<T> = T & { id: string };
/** The user's own version while it is written: what is a list is one line each. */
export interface PlanDraft {
  /** The version it was made from. */
  itemId: string;
  title: string;
  summary: string;
  where: string;
  decided: string;
  repos: Row<PlanRepo>[];
  before: string;
  after: string;
  steps: Row<{ title: string; repo: string; who: string; follows: string; context: string; details: string; done: string; files: Row<{ path: string; changes: string }>[] }>[];
  tests: Row<PlanTest>[];
  command: string;
  risks: string;
  open: string;
}

const id = () => crypto.randomUUID();
const joined = (rows: readonly string[]) => rows.map((r) => r.replace(/\s*\n\s*/g, " ")).join("\n");
const split = (text: string) => text.split("\n").map((l) => l.trim()).filter(Boolean);

export const draftOf = (p: Plan & Pick<PlanVersion, "itemId">): PlanDraft => ({
  itemId: p.itemId,
  title: p.title,
  summary: p.summary,
  where: p.where,
  decided: joined(p.decided),
  repos: p.repos.map((r) => ({ ...r, id: id() })),
  before: joined(p.before.map(moveText)),
  after: joined(p.after.map(moveText)),
  steps: p.steps.map(({ title, repo, who, follows, context, details, done, files }) => ({ id: id(), title, repo, who, follows, context, details, done, files: files.map((f) => ({ id: id(), path: fileText(f), changes: changesText(f.changes) })) })),
  tests: p.tests.map((t) => ({ ...t, id: id() })),
  command: p.command,
  risks: joined(p.risks),
  open: joined(p.open),
});

export const planOfDraft = (d: PlanDraft): Plan => ({
  title: d.title,
  summary: d.summary,
  where: d.where,
  decided: split(d.decided),
  repos: d.repos.filter((r) => r.repo.trim() !== "").map(({ id: _, ...r }) => r),
  before: split(d.before).map(readMove),
  after: split(d.after).map(readMove),
  steps: d.steps.map(({ title, repo, who, follows, context, details, done, files }) => ({
    title,
    repo: repo.trim(),
    who,
    follows,
    // `?? ""`: one that was begun before steps had these.
    context: context ?? "",
    details,
    done: done ?? "",
    files: files.flatMap((f) => {
      const file = readFileText(f.path);
      return file === null ? [] : [{ ...file, changes: readChanges(f.changes) }];
    }),
  })),
  tests: d.tests.filter((t) => t.title + t.setup + t.action + t.expect !== "").map(({ id: _, ...t }) => t),
  command: d.command,
  risks: split(d.risks),
  open: split(d.open),
});

/** One that was kept from before a plan had all these parts is one of today. */
export function readDraft(kept: string | null): PlanDraft | null {
  const d = JSON.parse(kept ?? "null") as PlanDraft | { itemId: string; title: string; summary: string; steps: { title: string; details: string; files: string }[]; risk: string } | null;
  if (d === null || "tests" in d) return d;
  return draftOf({ itemId: d.itemId, ...planOnly({ ...d, steps: d.steps.map((s) => ({ title: s.title, details: s.details, files: s.files.split("\n").flatMap((l) => readFileText(l) ?? []) })) }) });
}
