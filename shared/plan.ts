/** What Claude wants to do, before it does it. The fields stand in the order of the page: context, logic before, logic after, code changes, test cases, what is left. */
export interface Plan {
  title: string;
  /** Context: what is wanted and why. */
  summary: string;
  /** Where it lives now. */
  where: string;
  decided: string[];
  /** Other repos that use what changes. */
  repos: PlanRepo[];
  before: PlanMove[];
  after: PlanMove[];
  steps: PlanStep[];
  tests: PlanTest[];
  /** Runs the tests; more than one stand on lines of their own. */
  command: string;
  risks: string[];
  open: string[];
}
export interface PlanRepo {
  repo: string;
  uses: string;
  state: "works" | "changes" | "unchecked";
  why: string;
}
/** One thing that happens, in its order. */
export interface PlanMove {
  text: string;
  /** src/report.ts:42 */
  at: string | null;
}
export interface PlanStep {
  title: string;
  /** The other repo it is done in. Empty = the one of the chat. */
  repo: string;
  /** Which agent does it, and the rule or skill it follows. */
  who: string;
  follows: string;
  /** What whoever builds it has to know: they see only this step. */
  context: string;
  /** What belongs to no single file. */
  details: string;
  /** How one sees that it is done. */
  done: string;
  files: PlanFile[];
}
export interface PlanFile {
  path: string;
  how: "new" | "changed" | "deleted";
  changes: PlanChange[];
}
export interface PlanChange {
  /** The function or place in the file. */
  part: string;
  what: string;
  code: string;
}
export interface PlanTest {
  title: string;
  /** `stays` = what works today and must go on working. */
  kind: "new" | "edge" | "stays";
  setup: string;
  action: string;
  expect: string;
  /** The test file. Empty = looked at by hand. */
  file: string;
}

/** `open` = waits for the user. `replaced` = there is a newer version. */
export type PlanState = "open" | "started" | "refused" | "replaced";
export interface PlanVersion extends Plan {
  itemId: string;
  version: number;
  by: "claude" | "you";
  state: PlanState;
  createdAt: string;
}
/** Newest last. */
export interface Plans {
  versions: PlanVersion[];
  /** Files that are different now from when the newest one was written; those the plan is about first. Null = not known. */
  moved: { files: string[]; inPlan: number } | null;
}
export type PlanSaved = { state: "saved"; version: number } | { state: "newer" };

export const PLAN_LIMITS = { steps: 40, files: 60, line: 300, text: 4000, rows: 80 } as const;
export const REPO_STATES: Record<PlanRepo["state"], string> = { works: "Still works", changes: "Must change", unchecked: "Not checked" };
export const TEST_KINDS: Record<PlanTest["kind"], string> = { new: "New behaviour", edge: "Edge case", stays: "Must stay the same" };

/** A plan from before it had all these parts, as one of today. Nothing else that is kept with it comes along. */
export function planOnly(p: Partial<Omit<Plan, "steps">> & { steps?: (Pick<PlanStep, "title"> & Partial<Omit<PlanStep, "files">> & { files?: (Pick<PlanFile, "path" | "how"> & Partial<PlanFile>)[] })[]; risk?: string | null }): Plan {
  const steps = (p.steps ?? []).map((s) => ({ title: s.title, repo: s.repo ?? "", who: s.who ?? "", follows: s.follows ?? "", context: s.context ?? "", details: s.details ?? "", done: s.done ?? "", files: (s.files ?? []).map((f) => ({ path: f.path, how: f.how, changes: f.changes ?? [] })) }));
  return { title: p.title ?? "", summary: p.summary ?? "", where: p.where ?? "", decided: p.decided ?? [], repos: p.repos ?? [], before: p.before ?? [], after: p.after ?? [], steps, tests: p.tests ?? [], command: p.command ?? "", risks: p.risks ?? (p.risk ? [p.risk] : []), open: p.open ?? [] };
}

export const fileText = ({ path, how }: Pick<PlanFile, "path" | "how">): string => (how === "changed" ? path : `${path}, ${how}`);
export function readFileText(text: string): Pick<PlanFile, "path" | "how"> | null {
  const [, path = "", how = "changed"] = /^\s*(.*?)(?:\s*,\s*(new|deleted))?\s*$/i.exec(text) ?? [];
  return path === "" ? null : { path, how: how.toLowerCase() as PlanFile["how"] };
}

/** One per line, the place in brackets at the end: for the user to write in. */
export const moveText = ({ text, at }: PlanMove): string => (at === null ? text : `${text} (${at})`);
export function readMove(text: string): PlanMove {
  const [, said, at] = /^(.*\S)\s+\((\w[^()\s]*(?::\d+(?:-\d+)?|\.[a-z]{1,5}))\)$/.exec(text.trim()) ?? [];
  return said === undefined ? { text: text.trim(), at: null } : { text: said, at: at! };
}
/** "part: what", with the code below it, moved in by four spaces. */
export const changesText = (changes: readonly PlanChange[]): string => changes.map(({ part, what, code }) => [part === "" ? what : `${part}: ${what}`, ...(code === "" ? [] : code.split("\n").map((l) => `    ${l}`))].join("\n")).join("\n");
export function readChanges(text: string): PlanChange[] {
  const out: PlanChange[] = [];
  for (const line of text.split("\n")) {
    const last = out.at(-1);
    if (last && (/^( {4}|\t)/.test(line) || line.trim() === "")) {
      last.code += `${last.code === "" ? "" : "\n"}${line.replace(/^( {4}|\t)/, "")}`;
      continue;
    }
    if (line.trim() === "") continue;
    const at = partEnd(line);
    out.push({ part: line.slice(0, Math.max(0, at)).trim(), what: line.slice(at < 0 ? 0 : at + 1).trim(), code: "" });
  }
  return out.map((c) => ({ ...c, code: c.code.trimEnd() }));
}
/** The colon after the part, not one in `save(id: string)`. */
function partEnd(line: string): number {
  let deep = 0;
  for (let i = 0; i < line.length; i++) {
    if ("([{<".includes(line[i]!)) deep += 1;
    else if (")]}>".includes(line[i]!)) deep = Math.max(0, deep - 1);
    else if (deep === 0 && line[i] === ":" && /\s/.test(line[i + 1] ?? "")) return i;
  }
  return -1;
}

export interface PlanLine {
  /** Where it stands, like "before.2", "file.0.1" or "change.0.1.3". */
  key: string;
  text: string;
}
/** Line by line, as it is shown; what a comment is on. */
export function planLines(p: Plan): PlanLine[] {
  const one = (key: string, text: string): PlanLine[] => (text === "" ? [] : [{ key, text }]);
  const all = <T>(name: string, rows: readonly T[], text: (row: T) => string) => rows.flatMap((r, i) => one(`${name}.${i}`, text(r)));
  return [
    ...one("title", p.title),
    ...one("summary", p.summary),
    ...one("where", p.where),
    ...all("decided", p.decided, (d) => d),
    ...all("repo", p.repos, repoText),
    ...all("before", p.before, moveText),
    ...all("after", p.after, moveText),
    ...p.steps.flatMap((s, i) => [
      ...one(`step.${i}`, s.title),
      ...one(`who.${i}`, whoText(s)),
      ...one(`context.${i}`, s.context),
      ...one(`details.${i}`, s.details),
      ...s.files.flatMap((f, j) => [...one(`file.${i}.${j}`, fileText(f)), ...f.changes.flatMap((c, k) => [...one(`change.${i}.${j}.${k}`, c.part === "" ? c.what : `${c.part}: ${c.what}`), ...one(`code.${i}.${j}.${k}`, c.code)])]),
      ...one(`done.${i}`, s.done),
    ]),
    ...all("test", p.tests, (t) => t.title),
    ...one("command", p.command),
    ...all("risk", p.risks, (r) => r),
    ...all("open", p.open, (o) => o),
  ];
}
export const whoText = ({ repo, who, follows }: Pick<PlanStep, "repo" | "who" | "follows">): string => [who, repo === "" ? "" : `in ${repo}`, follows === "" ? "" : `follows ${follows}`].filter(Boolean).join(", ");
const repoText = (r: PlanRepo) => `${r.repo}: ${r.uses} ${REPO_STATES[r.state]}${r.why === "" ? "." : `: ${r.why}`}`;

/** A comment on a line of a plan has this in place of a file. */
export const planPath = (version: number): string => `plan:${version}`;
export function planOf(path: string): number | null {
  const n = /^plan:(\d+)$/.exec(path)?.[1];
  return n === undefined ? null : Number(n);
}

/** What an agent can read by itself; each needs another part of it. */
export const PLAN_PARTS = ["context", "before", "after", "changes", "tests"] as const;
export type PlanPart = (typeof PLAN_PARTS)[number];

const moved = (text: string, by: string) => text.replaceAll("\n", `\n${by}`);
const list = (rows: readonly string[]) => rows.map((r) => `- ${moved(r, "  ")}`).join("\n");
const numbered = (rows: readonly string[]) => rows.map((r, i) => `${i + 1}. ${moved(r, "   ")}`).join("\n");

export function stepText(s: PlanStep, n: number): string {
  const files = s.files.map((f) => [`- ${fileText(f)}`, ...f.changes.map((c) => `  - ${c.part === "" ? "" : `${c.part}: `}${moved(c.what, "    ")}${c.code === "" ? "" : `\n    \`\`\`\n    ${moved(c.code, "    ")}\n    \`\`\``}`)].join("\n"));
  return `${n}. ${moved([`${s.title}${whoText(s) === "" ? "" : ` (${whoText(s)})`}`, ...(s.context === "" ? [] : [`Context: ${s.context}`]), ...(s.details === "" ? [] : [s.details]), ...files, ...(s.done === "" ? [] : [`Done when: ${s.done}`])].join("\n"), "   ")}`;
}
/** For Claude. Empty = the plan says nothing about it. */
export function planPart(p: Plan, part: PlanPart): string {
  switch (part) {
    case "context":
      return [p.summary, p.where && `Now: ${p.where}`, p.decided.length > 0 && `Decided:\n${list(p.decided)}`, p.repos.length > 0 && `Other repos that use it:\n${list(p.repos.map(repoText))}`].filter(Boolean).join("\n\n");
    case "before":
      return numbered(p.before.map(moveText));
    case "after":
      return numbered(p.after.map(moveText));
    case "changes":
      return p.steps.map((s, i) => stepText(s, i + 1)).join("\n");
    case "tests":
      return [numbered(p.tests.map((t) => [`${t.title} (${TEST_KINDS[t.kind].toLowerCase()}; ${t.file === "" ? "by hand" : t.file})`, t.setup && `Set up: ${t.setup}`, t.action && `Do: ${t.action}`, t.expect && `Must come out: ${t.expect}`].filter(Boolean).join("\n"))), p.command && `Run:\n${p.command}`].filter(Boolean).join("\n\n");
  }
}
const HEADINGS: Record<PlanPart, string> = { context: "Context", before: "Logic before", after: "Logic after", changes: "Code changes", tests: "Test cases" };
export function planText(p: Plan): string {
  const parts = PLAN_PARTS.flatMap((part) => (planPart(p, part) === "" ? [] : [`## ${HEADINGS[part]}\n${planPart(p, part)}`]));
  return [`# ${p.title}`, ...parts, ...(p.risks.length === 0 ? [] : [`## Risks\n${list(p.risks)}`]), ...(p.open.length === 0 ? [] : [`## Open\n${list(p.open)}`])].join("\n\n");
}

const line = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");
const text = (v: unknown) => (typeof v === "string" ? v.replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n").trim() : "");
/** Code keeps how far it is moved in. */
const code = (v: unknown) => (typeof v === "string" ? v.replace(/\r\n?/g, "\n").replace(/^```\w*\n|\n?```\s*$/g, "").replace(/^(?:[ \t]*\n)+/, "").trimEnd() : "");
const rows = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v : []).map((r) => (typeof r === "string" ? { title: r, text: r } : ((r ?? {}) as Record<string, unknown>)));
const lines = (v: unknown): string[] => (Array.isArray(v) ? v : [v]).map(text).filter(Boolean);
const oneOf = <T extends string>(v: unknown, all: readonly T[], other: T): T => all.find((a) => a === v) ?? other;

/** Clean, or what is wrong with it. Also takes one from before there were all these parts. */
export function readPlan(given: unknown, root: string | null = null): { plan: Plan } | { problem: "title" | "steps" | "step" | "long" | "file" } {
  const g = (typeof given === "object" && given !== null ? given : {}) as Record<string, unknown>;
  const title = line(g.title);
  if (title === "") return { problem: "title" };
  const here = (path: string): string => {
    let p = path.replaceAll("\\", "/");
    if (root !== null && p.startsWith(`${root}/`)) p = p.slice(root.length + 1);
    return p.replace(/^(\.\/)+/, "");
  };
  const steps: PlanStep[] = [];
  for (const s of rows(g.steps)) {
    const files: PlanFile[] = [];
    for (const f of Array.isArray(s.files) ? s.files : []) {
      const file = typeof f === "string" ? readFileText(f) : typeof f === "object" && f !== null ? { path: line((f as PlanFile).path), how: (f as PlanFile).how } : null;
      if (file === null || file.path === "") continue;
      const path = here(file.path);
      if (path.startsWith("/") || path.split("/").includes("..")) return { problem: "file" };
      const changes = rows((f as Partial<PlanFile>).changes).map((c) => ({ part: line(c.part), what: line(c.what ?? c.text), code: code(c.code) })).filter((c) => c.part + c.what + c.code !== "");
      const known = files.find((x) => x.path === path);
      if (known) known.changes.push(...changes);
      else files.push({ path, how: oneOf(file.how, ["new", "deleted"], "changed" as PlanFile["how"]), changes });
    }
    const step = { title: line(s.title), repo: line(s.repo), who: line(s.who), follows: line(s.follows), context: text(s.context), details: text(s.details), done: text(s.done), files };
    // Claude may leave an empty one at the end.
    if (step.title === "" && step.context + step.details + step.done === "" && files.length === 0) continue;
    if (step.title === "") return { problem: "step" };
    steps.push(step);
  }
  if (steps.length === 0) return { problem: "steps" };
  const moves = (v: unknown): PlanMove[] =>
    rows(v)
      .map((m) => ({ ...readMove(line(m.text)), ...(line(m.at) === "" ? {} : { at: here(line(m.at)) }) }))
      .filter((m) => m.text !== "");
  const plan: Plan = {
    title,
    summary: text(g.summary),
    where: text(g.where),
    decided: lines(g.decided),
    repos: rows(g.repos).map((r) => ({ repo: line(r.repo), uses: line(r.uses), state: oneOf(r.state, ["works", "changes"], "unchecked" as PlanRepo["state"]), why: line(r.why) })).filter((r) => r.repo !== ""),
    before: moves(g.before),
    after: moves(g.after),
    steps,
    tests: rows(g.tests).map((t) => ({ title: line(t.title), kind: oneOf(t.kind, ["edge", "stays"], "new" as PlanTest["kind"]), setup: text(t.setup), action: text(t.action), expect: text(t.expect), file: here(line(t.file)) })).filter((t) => t.title + t.setup + t.action + t.expect !== "").map((t) => ({ ...t, title: t.title || t.expect || t.action || t.setup })),
    command: text(g.command),
    risks: lines(g.risks ?? g.risk),
    open: lines(g.open),
  };
  const files = steps.flatMap((s) => s.files);
  const tooLong =
    [title, ...steps.flatMap((s) => [s.title, s.repo, s.who, s.follows]), ...files.map((f) => f.path), ...plan.repos.map((r) => r.repo)].some((l) => l.length > PLAN_LIMITS.line) ||
    [plan.summary, plan.where, ...plan.decided, ...plan.risks, ...plan.open, plan.command, ...steps.flatMap((s) => [s.context, s.details, s.done]), ...files.flatMap((f) => f.changes.flatMap((c) => [c.part, c.what, c.code])), ...plan.tests.flatMap((t) => [t.title, t.setup, t.action, t.expect]), ...[...plan.before, ...plan.after].map((m) => m.text), ...plan.repos.flatMap((r) => [r.uses, r.why])].some((l) => l.length > PLAN_LIMITS.text);
  const tooMany = steps.length > PLAN_LIMITS.steps || steps.some((s) => s.files.length > PLAN_LIMITS.files) || files.some((f) => f.changes.length > PLAN_LIMITS.rows) || [plan.decided, plan.repos, plan.before, plan.after, plan.tests, plan.risks, plan.open].some((r) => r.length > PLAN_LIMITS.rows);
  return tooLong || tooMany ? { problem: "long" } : { plan };
}

/** It says that something changes, not what. */
const isEmptyTalk = ({ part, what }: PlanChange) =>
  `${part} ${what}`.split(/\s+/).filter(Boolean).length < 3 || /^(update|change|adjust|modify|edit|fix|extend|refactor|improve)\s+(the\s+|this\s+)?(file|code|logic|component|function|method|class|tests?|types?|page|styles?)\.?$/i.test(what) || /\b(tbd|as needed|if needed|where necessary|accordingly)\W*$/i.test(what);

/** What is missing before the user should see it, each as a sentence for Claude. The user's own version may leave out what it likes. */
export function planGaps(p: Plan): string[] {
  const files = p.steps.flatMap((s) => s.files);
  const touches = files.some((f) => f.how !== "new");
  const names = (all: readonly string[]) => all.slice(0, 6).join(", ");
  const vague = files.filter((f) => f.changes.length === 0 || f.changes.some((c) => c.what === "" || isEmptyTalk(c)));
  const thin = p.tests.filter((t) => t.setup === "" || t.action === "" || t.expect === "");
  const lonely = p.steps.flatMap((s, i) => (s.who === "" ? [String(i + 1)] : []));
  const without = (what: (s: PlanStep) => string) => p.steps.flatMap((s, i) => (what(s) === "" ? [String(i + 1)] : []));
  const [bare, endless] = [without((s) => s.context), without((s) => s.done)];
  const idle = p.steps.flatMap((s, i) => (s.files.length === 0 && s.details === "" ? [String(i + 1)] : []));
  // Not in what changes in a file: there it can be meant.
  const spoken = [p.summary, p.where, ...p.decided, ...p.repos.flatMap((r) => [r.uses, r.why]), ...[...p.before, ...p.after].map(moveText), ...p.steps.flatMap((s) => [s.context, s.details, s.done]), ...p.tests.map((t) => t.file), p.command, ...p.risks, ...p.open];
  const folders = [...new Set(spoken.flatMap((t) => t.match(/(?:\/Users|\/home)\/[^\s"'`),;]+/g) ?? []))];
  const said = (moves: readonly PlanMove[]) => moves.map((m) => m.text).join("\n");
  return [
    ...(p.summary === "" ? ["summary: say what is wanted and why."] : []),
    ...(p.where === "" ? ["where: say where this lives now, or that nothing like it exists yet."] : []),
    ...p.repos.filter((r) => r.uses === "" || r.why === "").map((r) => `repos: for ${r.repo} say what it uses and why it ${r.state === "works" ? "still works" : r.state === "changes" ? "must change" : "was not checked"}.`),
    ...(touches && p.before.length === 0 ? ["before: files change that exist already, so say step by step how it works today."] : []),
    ...(p.before.length > 0 && touches && !p.before.some((m) => m.at !== null && /:\d+/.test(m.at)) ? ["before: give file and line for the steps, like src/report.ts:42, so the user can look."] : []),
    ...(p.after.length === 0 ? ["after: say step by step how it works once this is done."] : p.before.length > 0 && said(p.before) === said(p.after) ? ["after: this says the same as before. Show what is different."] : []),
    ...(lonely.length > 0 ? [`steps: say who does step ${names(lonely)}.`] : []),
    ...(bare.length > 0 ? [`steps: give step ${names(bare)} its context: the place in the repo it follows, what it uses from earlier steps, what must stay as it is. Whoever builds it sees only that step.`] : []),
    ...(endless.length > 0 ? [`steps: say for step ${names(endless)} how one sees that it is done: a command and what comes out, or what is seen.`] : []),
    ...(idle.length > 0 ? [`steps: step ${names(idle)} names no file and nothing else to do. Say what happens there.`] : []),
    ...(vague.length > 0 ? [`changes: say for ${names(vague.map((f) => f.path))} which function or part changes, from what to what.`] : []),
    ...(p.tests.length === 0 ? ["tests: there is no test case. Give at least one: what is set up, what is done, what must come out."] : []),
    ...(thin.length > 0 ? [`tests: say what is set up, what is done and what must come out for ${names(thin.map((t) => `“${t.title}”`))}.`] : []),
    ...(touches && p.tests.length > 0 && !p.tests.some((t) => t.kind === "stays") ? ["tests: something that exists changes, so add a case of the kind stays: what works today and must still work."] : []),
    ...(folders.length > 0 ? [`places: ${names(folders)} is a folder of this computer. Write the name of the repo and the path from its top.`] : []),
    ...(p.tests.some((t) => t.file !== "") && p.command === "" ? ["command: give the command that runs these tests."] : []),
  ];
}
