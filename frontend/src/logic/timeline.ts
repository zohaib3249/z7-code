import { madeBy } from "./artifacts.ts";
import { untilText } from "./claudeSessions.ts";
import { type JobCard, jobCard, jobOf } from "./checked.ts";
import { isWhole } from "./loaded.ts";
import { type Letter, lettersOf } from "./letters.ts";
import { usedText } from "./tokens.ts";
import { temporary } from "./tools.ts";
import { sourceOf, sourcesOf } from "./used.ts";
import { switchedTo } from "./switch.ts";
import { AGREED, type AutoLine } from "../../../shared/auto.ts";
import { isQuiet, type LaterMark } from "../../../shared/later.ts";
import type { PlanVersion } from "../../../shared/plan.ts";
import { whoAnswers } from "../../../shared/providers.ts";
import type { DoView, ApprovalPayload, ChatMode, Checkpoint, HelperPayload, Item, QuestionPayload, Run, TodoListPayload, ToolPayload } from "../../../shared/protocol.ts";

/** For a tool Claude asked about: still waiting for the user, or refused. */
export type Asked = "waiting" | "refused" | null;
export interface Step {
  item: Item;
  asked: Asked;
}
export type Tone = "quiet" | "busy" | "bad";
/** `start` = the first thing of an answer; `again` = it never got to Claude. */
export type NoteAction = "stop-limit" | "start" | "again" | null;

export const WAY_TOOL = "mcp__user__way";
const SWITCH_TOOL = "mcp__user__suggest_switch";
const WAYS = ["answer", "brainstorm", "ask", "plan", "investigate", "debug", "code", "ui"] as const;
export type Way = (typeof WAYS)[number];

export type TimelineRow =
  | { kind: "user"; key: string; item: Item }
  | { kind: "text"; key: string; item: Item }
  /** What Claude did between two things it said. */
  | { kind: "work"; key: string; steps: Step[] }
  | { kind: "skill"; key: string; name: string; running: boolean }
  /** A rule or page of the team that Claude opened. */
  | { kind: "page"; key: string; name: string }
  /** A version of the plan, by Claude or the user. */
  | { kind: "plan"; key: string; plan: Omit<PlanVersion, "itemId" | "createdAt"> }
  /** Something Claude made to look at. `id` null = it is still being made. */
  | { kind: "artifact"; key: string; id: string | null; title: string; runId: string | null }
  /** On Auto: how it goes on, and why. */
  /** The agent suggested another agent or mode. `yes` = the user agreed. */
  | { kind: "switch"; key: string; to: string; yes: boolean; why: string }
  | { kind: "way"; key: string; way: Way; why: string; repos: string[] }
  /** Claude says the chat needs this repo. */
  | { kind: "offer"; key: string; repo: string; why: string }
  | { kind: "helper"; key: string; item: Item<HelperPayload>; steps: Step[] }
  /** Between the main agent and one it started. */
  /** What agents wrote to each other, one after the other. */
  | { kind: "talk"; key: string; letters: (Letter & { key: string })[] }
  | { kind: "steps"; key: string; todos: TodoListPayload["todos"]; live: boolean }
  | { kind: "ask"; key: string; item: Item<ApprovalPayload> }
  | { kind: "question"; key: string; item: Item<QuestionPayload> }
  /** What came out of a step of work that goes on by itself. */
  | { kind: "auto"; key: string; text: string; line: AutoLine }
  /** What Claude asks the app to do. `here` = asked in this chat, not in the one it goes on from. */
  | { kind: "do"; key: string; view: DoView; here: boolean }
  /** Claude was woken, as it planned. */
  | { kind: "woken"; key: string; mark: LaterMark; text: string; at: string }
  /** Woken several times, and nothing was new. */
  | { kind: "quiet"; key: string; count: number; last: string; rows: TimelineRow[] }
  /** Work that went to another repo: `part` = the chat there. */
  | { kind: "given"; key: string; text: string; part: string }
  /** Said by the app. */
  | { kind: "note"; key: string; tone: Tone; text: string; action: NoteAction }
  /** Brainstorm or Detail, once the chat went on in another way. */
  | { kind: "part"; key: string; mode: ChatMode; about: string; rows: TimelineRow[] }
  /** What one answer changed in the files. */
  | { kind: "changes"; key: string; run: Run; files: Checkpoint["files"]; /** At the end of the job: what was tested, and what was not. `coming` = its steps are not all here yet. */ card: JobCard | "coming" | null }
  /** Up to here it was written somewhere else. */
  | { kind: "until"; key: string; text: string }
  /** Under an answer that ended: its tokens, and what it said, to copy. */
  | { kind: "used"; key: string; run: Run; said: string[] };

/** Shown as what they ask, or in Decisions. */
const QUESTIONS = new Set(["AskUserQuestion", "mcp__user__ask", "mcp__user__agree", "mcp__user__leave_out", "mcp__user__do_directly", "mcp__user__report", "mcp__user__set_steps"]);

const LOOK = "mcp__user__look";
const USE_PAGE = "mcp__user__use_page";
const OFFER = "mcp__user__offer_repo";

export const isActive = (r: Pick<Run, "status">) => r.status === "starting" || r.status === "running" || r.status === "waiting";

/** A run's first message stands at its ordinal times this (backend `POSITION_STRIDE`). */
const POSITION_STRIDE = 1_000_000;

const STARTED_BY_US: Partial<Record<Run["source"], string>> = {
  pr_watch: "Started by a watch on a pull request",
  schedule: "Started by an automation",
  delegated_result: "From the chat in the other repo",
};

/** By the first step of a job. While an answer is written the jobs before it stay as they are, and reading what all their tests said takes long. */
const cards = new WeakMap<Item, { items: readonly Item[]; files: Checkpoint["files"]; card: JobCard | null }>();
const isSame = <T>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Everything in a chat, in reading order. Messages that wait are not in it: they stand above the message box. `whole` = from this position on no step is missing. */
export function timeline(items: readonly Item[], runs: readonly Run[], checkpoints: readonly Checkpoint[] = [], letters: ReadonlyMap<string, Letter> = lettersOf(items), whole = 0): TimelineRow[] {
  const byId = new Map(runs.map((r) => [r.id, r]));
  const filesBy = new Map(checkpoints.filter((c) => c.kind === "after").toReversed().map((c) => [c.runId, c.files]));
  const asked = new Map<string, Asked>();
  const below = new Map<string, Step[]>();
  const lastSteps = new Map<string | null, string>();
  const noticed = new Set<string | null>();
  for (const i of items) {
    if (i.type === "approval_request" && i.nativeId !== null) {
      if (i.status === "pending") asked.set(callKey(i), "waiting");
      else asked.set(callKey(i), (i.payload as ApprovalPayload).allowed === false ? "refused" : null);
    }
    if (i.type === "todo_list") lastSteps.set(i.runId, i.id);
    if (i.type === "notice" && !lineOf(i) && !doOf(i) && (i.payload as { progress?: boolean } | null)?.progress !== true) noticed.add(i.runId);
  }
  const stepOf = (item: Item): Step => ({ item, asked: item.type === "approval_request" ? null : (asked.get(callKey(item)) ?? null) });
  const top: Item[] = [];
  for (const i of items) {
    if (QUESTIONS.has((i.payload as Partial<ToolPayload> | null)?.tool ?? "")) continue;
    if (i.parentItemId === null || i.parentItemId === undefined || letters.has(i.id)) top.push(i);
    else if (i.type !== "approval_request") {
      const steps = below.get(i.parentItemId);
      if (steps) steps.push(stepOf(i));
      else below.set(i.parentItemId, [stepOf(i)]);
    }
  }
  let itemsBy: Map<string | null, Item[]> | undefined;
  let rows: TimelineRow[] = [];
  let parts: { from: number; run: Run }[] = [];
  const work = (item: Item) => {
    // The card below it says the same, with the buttons.
    if (asked.get(callKey(item)) === "waiting" && item.type !== "approval_request") return;
    const last = rows.at(-1);
    if (last?.kind === "work" && last.steps[0]!.item.runId === item.runId) last.steps.push(stepOf(item));
    else rows.push({ kind: "work", key: item.id, steps: [stepOf(item)] });
  };
  top.forEach((item, at) => {
    const run = item.runId === null ? undefined : byId.get(item.runId);
    if (run?.status === "queued") return;
    if (run && parts.at(-1)?.run !== run) parts.push({ from: rows.length, run });
    add(item, run);
    if (run && top[at + 1]?.runId !== item.runId) endOf(run);
  });
  foldQuiet();
  fold();
  return rows;

  function foldQuiet(): void {
    const all = parts.map(({ from, run }, i) => ({ run, rows: rows.slice(from, parts[i + 1]?.from) }));
    const planned = ({ run, rows: [first, ...rest] }: (typeof all)[number]): string | null => {
      const mark = first?.kind === "woken" ? first.mark : first?.kind === "user" ? (first.item.payload as { later?: LaterMark } | null)?.later : undefined;
      const said = rest.filter((r) => r.kind === "text");
      return mark && run.status === "completed" && said.length > 0 && isQuiet(said.at(-1)!.item.text) && rest.every((r) => ["text", "work", "way", "switch", "page", "skill", "used"].includes(r.kind)) ? mark.id : null;
    };
    if (!all.some((p) => planned(p) !== null)) return;
    const out = rows.slice(0, parts[0]!.from);
    const now: typeof parts = [];
    for (let i = 0; i < all.length; ) {
      const id = planned(all[i]!);
      let to = i + 1;
      while (id !== null && to < all.length && planned(all[to]!) === id) to++;
      const { run } = all[to - 1]!;
      now.push({ from: out.length, run });
      if (to - i > 1) out.push({ kind: "quiet", key: `${all[i]!.run.id}:quiet`, count: to - i, last: run.completedAt ?? run.requestedAt, rows: all.slice(i, to).flatMap((p) => p.rows) });
      else out.push(...all[i]!.rows);
      i = to;
    }
    rows = out;
    parts = now;
  }

  function fold(): void {
    const all = rows;
    // What the chat is about stays in sight.
    const out = all.slice(0, parts[0]?.from ?? all.length);
    parts.forEach(({ from, run }, i) => {
      const own = all.slice(from, parts[i + 1]?.from);
      const { mode } = run;
      const later = parts.slice(i).map((p) => p.run.mode);
      // What came of them stands in Decisions and Plan; what Investigate found stands only here.
      const isPast = (mode === "brainstorm" || mode === "plan") && later.some((m) => m !== mode);
      if (!isPast) return out.push(...own);
      if (i === 0 && whole === 0 && own[0]?.kind === "user") out.push(own.shift()!);
      const last = out.at(-1);
      if (last?.kind === "part" && last.mode === mode) last.rows.push(...own);
      else out.push({ kind: "part", key: `${run.id}:part`, mode: mode!, about: "", rows: own });
    });
    for (const p of out) if (p.kind === "part") p.about = partAbout(p.rows);
    rows = out;
  }

  function add(item: Item, run: Run | undefined): void {
    const { id: key } = item;
    switch (item.type) {
      case "user_message": {
        // Taken back before Claude got it.
        if (item.status === "cancelled") return;
        // Only the message a run starts with is the app's own; what the user sends while it works joins the same run.
        const opens = run !== undefined && item.position === run.ordinal * POSITION_STRIDE;
        // The notice before it says that it goes on.
        if (opens && (run.source === "restart_continue" || run.source === "auto")) return;
        const { later: mark } = (item.payload ?? {}) as { later?: LaterMark };
        if (mark?.by === "agent") {
          rows.push({ kind: "woken", key, mark, text: item.text ?? "", at: item.createdAt });
          return;
        }
        const words = opens && (run.source === "limit_resume" ? `${whoAnswers(run.model ?? "")} goes on` : STARTED_BY_US[run.source]);
        if (words) rows.push({ kind: "note", key, tone: "quiet", text: words, action: null });
        else rows.push({ kind: "user", key, item });
        return;
      }
      case "assistant_message":
        if (item.text) rows.push({ kind: "text", key, item });
        return;
      case "reasoning":
        if (item.text) work(item);
        return;
      case "approval_request":
        if (item.status === "pending") rows.push({ kind: "ask", key, item: item as Item<ApprovalPayload> });
        // Its step says that it was refused; one that has none is told here.
        else if (item.nativeId === null) work(item);
        return;
      case "user_input_request":
        rows.push({ kind: "question", key, item: item as Item<QuestionPayload> });
        return;
      case "todo_list": {
        const { todos } = item.payload as TodoListPayload;
        if (lastSteps.get(item.runId) === key && todos.length > 0) rows.push({ kind: "steps", key, todos, live: run !== undefined && isActive(run) });
        return;
      }
      case "proposed_plan":
        rows.push({ kind: "plan", key, plan: item.payload as Omit<PlanVersion, "itemId" | "createdAt"> });
        return;
      case "subagent":
        rows.push({ kind: "helper", key, item: item as Item<HelperPayload>, steps: below.get(key) ?? [] });
        // What a helper made is for the user too.
        for (const s of below.get(key) ?? []) if (s.item.type === "tool_call") artifact(s.item);
        return;
      case "tool_call": {
        const { tool, input, page } = item.payload as ToolPayload;
        const letter = letters.get(key);
        if (letter) {
          const one = { ...letter, key };
          const asked = letter.answers === null ? undefined : rows.slice(parts.at(-1)?.from ?? 0).find((r) => r.kind === "talk" && r.letters.some((l) => l.key === letter.answers));
          const last = rows.at(-1);
          if (asked?.kind === "talk") asked.letters.splice(asked.letters.findIndex((l) => l.key === letter.answers) + 1, 0, one);
          else if (last?.kind === "talk") last.letters.push(one);
          else rows.push({ kind: "talk", key, letters: [one] });
          return;
        }
        if (artifact(item)) return;
        if (tool === WAY_TOOL) {
          const way = WAYS.find((w) => w === input.way);
          if (way && item.status !== "failed") rows.push({ kind: "way", key, way, why: typeof input.why === "string" ? input.why : "", repos: Array.isArray(input.repos) ? input.repos.filter((r) => typeof r === "string") : [] });
          return;
        }
        if (tool === SWITCH_TOOL) {
          const { output } = item.payload as ToolPayload;
          if (item.status === "completed") rows.push({ kind: "switch", key, to: switchedTo(input.agent, input.mode), yes: output?.startsWith(AGREED) === true, why: typeof input.why === "string" ? input.why : "" });
          return;
        }
        if (tool === OFFER && typeof input.repo === "string") {
          if (item.status === "completed") rows.push({ kind: "offer", key, repo: input.repo, why: typeof input.why === "string" ? input.why : "" });
          return;
        }
        if (tool === "Skill" && typeof input.skill === "string") rows.push({ kind: "skill", key, name: skillName(input.skill), running: item.status === "running" });
        else if (page !== undefined && item.status !== "failed") rows.push({ kind: "page", key, name: page });
        else if (!QUESTIONS.has(tool)) work(item);
        return;
      }
      case "command":
      case "file_change":
        work(item);
        return;
      default: {
        const line = lineOf(item);
        const view = doOf(item);
        if (view) rows.push({ kind: "do", key, view, here: view.threadId === item.threadId });
        else if (line) rows.push({ kind: "auto", key, text: item.text ?? "", line });
        else if (item.text && partOf(item)) rows.push({ kind: "given", key, text: item.text, part: partOf(item)! });
        else if (item.text) rows.push({ kind: "note", key, tone: item.type === "error" ? "bad" : "quiet", text: item.text, action: null });
      }
    }
  }

  /** One card for all the changes of one answer, where the last one was made. */
  function artifact(item: Item): boolean {
    const { tool, input, output } = item.payload as ToolPayload;
    const made = madeBy(tool, input, output, item.status);
    if (!made) return false;
    const before = made.id === null ? undefined : rows.findIndex((r) => r.kind === "artifact" && r.id === made.id && r.runId === item.runId);
    const title = made.title || (before !== undefined && before >= 0 ? (rows[before] as { title: string }).title : "");
    if (before !== undefined && before >= 0) rows.splice(before, 1);
    rows.push({ kind: "artifact", key: item.id, id: made.id, title, runId: item.runId });
    return true;
  }

  function filesOf(run: Run): Checkpoint["files"] {
    return filesBy.get(run.id) ?? [];
  }
  /** Only under the last change of a job that is over, and only when all of it is loaded: else a test could be missed. */
  function cardOf(run: Run): JobCard | "coming" | null {
    const job = jobOf(runs, run);
    if (job.some((r) => isActive(r) || r.undoneAt) || job.findLast((r) => filesOf(r).length > 0) !== run) return null;
    if (!isWhole({ items, runs, whole }, job[0]!)) return "coming";
    if (!itemsBy) {
      itemsBy = new Map();
      for (const i of items) {
        const of = itemsBy.get(i.runId);
        if (of) of.push(i);
        else itemsBy.set(i.runId, [i]);
      }
    }
    const own = job.flatMap((r) => itemsBy!.get(r.id) ?? []);
    if (!own.some((i) => i.type === "user_message" && i.runId === job[0]!.id)) return null;
    const files = job.flatMap(filesOf);
    const known = cards.get(own[0]!);
    if (known && isSame(known.items, own) && isSame(known.files, files)) return known.card;
    const all = new Map<string, Checkpoint["files"][number]>();
    for (const f of files) {
      const before = all.get(f.path);
      all.set(f.path, before ? { ...f, additions: before.additions + f.additions, deletions: before.deletions + f.deletions } : f);
    }
    const card = jobCard(own, [...all.values()]);
    cards.set(own[0]!, { items: own, files, card });
    return card;
  }

  function endOf(run: Run): void {
    const files = filesOf(run);
    if (files.length > 0 && !isActive(run)) rows.push({ kind: "changes", key: `${run.id}:changes`, run, files, card: cardOf(run) });
    noteOf(run);
    const said = rows.slice(parts.at(-1)?.from ?? 0).flatMap((r) => (r.kind === "text" && r.item.runId === run.id ? [r.item.text!] : []));
    if (!isActive(run) && (said.length > 0 || usedText(run) !== "")) rows.push({ kind: "used", key: `${run.id}:used`, run, said });
    const until = untilText(runs, run);
    if (until !== null) rows.push({ kind: "until", key: `${run.id}:until`, text: until });
  }
  function noteOf(run: Run): void {
    // The line in the place of its message says it already.
    if (run.errorClass === "flagged" && items.some((i) => i.runId === run.id && (i.payload as { flagged?: boolean } | null)?.flagged === true)) return;
    const note = runNote(run, noticed.has(run.id), run.id === runs.at(-1)?.id);
    if (!note) return;
    const looking = run.status === "running" ? items.findLast((i) => i.runId === run.id && i.status === "running" && (i.payload as Partial<ToolPayload> | null)?.tool === LOOK) : undefined;
    if (looking) note.text = (looking.payload as ToolPayload).input.width === "phone" ? "Checking it on phone width" : "Checking how it looks";
    // Stopped again before anything came: once is enough.
    const before = rows.at(-1)?.kind === "used" ? rows.at(-2) : rows.at(-1);
    if (before?.kind === "note" && before.key.endsWith(":note") && before.text === note.text && note.action === null) return;
    rows.push({ kind: "note", key: `${run.id}:note`, ...note });
  }
}

const partAbout = (rows: readonly TimelineRow[]): string => {
  const files = new Set(rows.flatMap((r) => (r.kind === "changes" ? r.files.map((f) => f.path) : []))).size;
  if (files > 0) return files === 1 ? "1 file changed" : `${files} files changed`;
  const plan = rows.findLast((r) => r.kind === "plan")?.plan;
  if (plan) return `${plan.state === "started" ? "Approved" : "Not used"}, ${plan.steps.length === 1 ? "1 step" : `${plan.steps.length} steps`}`;
  const n = rows.reduce((sum, r) => sum + (r.kind === "question" && r.item.payload.helper === null && r.item.payload.answers !== null ? r.item.payload.questions.length : 0), 0);
  return n === 0 ? "" : n === 1 ? "1 decision" : `${n} decisions`;
};

const lineOf = (i: Item): AutoLine | undefined => (i.type === "notice" ? (i.payload as { auto?: AutoLine } | null)?.auto : undefined);
const partOf = (i: Item): string | undefined => (i.type === "notice" ? (i.payload as { part?: string } | null)?.part : undefined);
const doOf = (i: Item): DoView | undefined => (i.type === "notice" ? (i.payload as { doing?: DoView } | null)?.doing : undefined);
/** A request and the tool it is about share Claude's id for the call. */
const callKey = (i: Item) => `${i.runId}:${i.nativeId}`;

/** "z7:data-rules" → "Data rules" */
export function skillName(skill: string): string {
  const words = (skill.split(":").at(-1) ?? skill).replace(/[-_]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The rules, pages and skills an agent really had in front of it, from its steps. Those that are always in view are not among them. */
export function wentBy(steps: readonly Step[]): string[] {
  const names = steps.flatMap(({ item }) => {
    if (item.type !== "tool_call" && item.type !== "command" && item.type !== "file_change") return [];
    if (item.status === "failed") return [];
    const { tool, input, page, rules = [] } = item.payload as ToolPayload;
    return [...(tool === "Skill" && typeof input.skill === "string" ? [skillName(input.skill)] : []), ...(page === undefined ? [] : page.split(", ")), ...rules];
  });
  return [...new Set(names)];
}

function runNote(run: Run, noticed: boolean, last: boolean): { tone: Tone; text: string; action: NoteAction } | null {
  const note = (tone: Tone, text: string, action: NoteAction = null) => ({ tone, text, action });
  const who = whoAnswers(run.model ?? "");
  switch (run.status) {
    case "starting":
      return note("busy", `${who} is starting…`, "start");
    case "running":
      return note("busy", `${who} is working…`);
    case "failed": {
      const text = run.errorText ?? `${who} could not finish this. Send your message again.`;
      if (run.errorClass === "startup" && last) return note("bad", text, "again");
      if (run.errorClass !== "usage_limit") return note("bad", text);
      // Nothing went wrong: it was stopped and goes on. When stands beside the newest one.
      if (!last || (run.usageLimitResetAt !== null && Date.parse(run.usageLimitResetAt) < Date.now())) return note("quiet", text);
      return run.stopRequestedAt === null ? note("quiet", text, "stop-limit") : note("quiet", run.usageLimitResetAt === null ? `${text} Send a message when you want to go on.` : text);
    }
    case "interrupted":
      if (run.stopRequestedAt !== null) return note("quiet", "You stopped this answer.");
      // Else a line of the app says why, or the user sent the next message right away.
      return noticed ? null : note("quiet", "This answer was cut off.");
    default:
      return null;
  }
}

/** "Read 3 files, changed 2, ran a command". Its sources (`sourcesOf`) stand beside it by name. */
export function workSummary(steps: readonly Step[]): string {
  const count = (test: (s: Step) => boolean) => steps.filter(test).length;
  const tool = (s: Step) => (s.item.payload as Partial<ToolPayload> | null)?.tool;
  const files = (tools: string[], thrown?: boolean) => new Set(steps.filter((s) => s.asked !== "refused" && tools.includes(tool(s) ?? "")).map((s) => fileOf(s.item)).filter((f) => thrown === undefined || (temporary(f) !== null) === thrown)).size;
  const [read, changed, ran, looked, web] = [files(["Read"]), files(["Edit", "Write", "NotebookEdit"], false), count((s) => s.item.type === "command" && s.asked !== "refused"), count((s) => tool(s) === "Grep" || tool(s) === "Glob"), count((s) => tool(s) === "WebFetch" || tool(s) === "WebSearch")];
  const known = new Set(["Read", "Edit", "Write", "NotebookEdit", "Bash", "Grep", "Glob", "WebFetch", "WebSearch", "ToolSearch", LOOK, USE_PAGE]);
  const others = count((s) => s.item.type === "tool_call" && s.asked !== "refused" && !known.has(tool(s) ?? "") && sourceOf(tool(s) ?? "") === null);
  const many = (n: number, one: string, more: string) => (n === 0 ? [] : [n === 1 ? one : more.replace("#", String(n))]);
  const parts = [
    ...many(read, "read a file", "read # files"),
    ...many(looked, "searched", "searched # times"),
    ...many(changed, "changed a file", "changed # files"),
    ...many(files(["Edit", "Write"], true), "made a temporary file", "made # temporary files"),
    ...many(ran, "ran a command", "ran # commands"),
    ...many(web, "looked on the web", "looked on the web # times"),
    ...many(count((s) => tool(s) === LOOK), "looked at the page", "looked at the page # times"),
    ...many(count((s) => tool(s) === USE_PAGE), "tried the page", "tried the page # times"),
    ...many(others, "used a tool", "used # tools"),
  ];
  const text = parts.join(", ") || (sourcesOf(steps).length > 0 ? "looked things up" : steps.some((s) => tool(s) === "ToolSearch") ? "got a tool ready" : steps.some((s) => s.asked === "refused") ? "did not get to do something" : "thought about it");
  return text.charAt(0).toUpperCase() + text.slice(1);
}
const fileOf = (i: Item) => ((i.payload as ToolPayload).input.file_path ?? (i.payload as ToolPayload).input.notebook_path ?? i.id) as string;
