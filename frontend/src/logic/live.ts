import type { Item, Run, ToolPayload } from "../../../shared/protocol.ts";
import { visible } from "./tools.ts";
import { sourceOf, stepTitle } from "./used.ts";

/** What an agent does right now, for the line under a chat that is at work. */
export interface Live {
  /** "Changing orders.py" */
  words: string;
  /** Nothing else to say than that it thinks: `thinkingWord` has the words. */
  thinks: boolean;
  /** The command or the question, word for word. */
  detail: string | null;
  /** Commands that go on beside it, in words. */
  beside: string[];
  /** It does nothing itself until its agents or commands are done. */
  waits: boolean;
  /** What it did in this answer so far. */
  steps: number;
  since: string;
}

const FILES: Record<string, string> = { Read: "Reading", Edit: "Changing", NotebookEdit: "Changing", Write: "Writing" };
const base = (path: string) => visible(path).split(/[\\/]/).at(-1)!;
const line = (text: unknown) => (typeof text === "string" && text.trim() !== "" ? visible(text).replace(/\s+/g, " ").trim().slice(0, 200) : null);

function now({ type, payload }: Item, folder: string | null): Pick<Live, "words" | "detail"> {
  if (type === "assistant_message") return { words: "Writing the answer", detail: null };
  const { tool, input } = (payload ?? {}) as Partial<ToolPayload>;
  if (type === "reasoning" || tool === undefined || input === undefined) return { words: "Thinking", detail: null };
  const file = input.file_path ?? input.notebook_path;
  if (FILES[tool] && typeof file === "string") return { words: `${FILES[tool]} ${base(file)}`, detail: null };
  const source = sourceOf(tool);
  if (source) return { words: `Asking ${source.name}`, detail: stepTitle(tool, input, folder) };
  switch (tool) {
    case "Bash":
      return { words: line(input.description) ?? "Running a command", detail: line(input.command) };
    case "Grep":
    case "Glob":
      return { words: "Searching the code", detail: line(input.pattern) };
    case "WebSearch":
      return { words: "Searching the web", detail: line(input.query) };
    case "WebFetch":
      return { words: "Reading a web page", detail: line(input.url) };
    default:
      return { words: line(stepTitle(tool, input, folder)) ?? "Using a tool", detail: null };
  }
}

const STEPS: ReadonlySet<Item["type"]> = new Set(["tool_call", "command", "file_change"]);

const isBeside = ({ type, status, payload }: Item) => type === "command" && status === "running" && (payload as Partial<ToolPayload> | null)?.input?.run_in_background === true;
const commandWords = ({ payload }: Item) => line((payload as ToolPayload).input.description) ?? line((payload as ToolPayload).input.command) ?? "a command";

export function liveOf(items: readonly Item[], run: Pick<Run, "id" | "startedAt" | "requestedAt">, waitsFor: readonly string[] | undefined, folder: string | null): Live {
  const mine = items.filter((i) => i.runId === run.id && i.parentItemId === null);
  const agents = items.filter((i) => i.type === "subagent" && i.status === "running" && i.parentItemId === null).length;
  const beside = mine.filter(isBeside).map(commandWords);
  const waits = (waitsFor?.length ?? 0) > 0;
  // Several at once: the one that began last is the news. What goes on beside it is not what it does.
  const step = mine.findLast((i) => (i.status === "running" || i.status === "pending") && !isBeside(i) && (STEPS.has(i.type) || i.type === "reasoning" || i.type === "assistant_message"));
  const said = !waits ? (step ? now(step, folder) : { words: "Thinking", detail: null }) : agents > 0 || beside.length === 0 ? { words: agents > 1 ? `Waiting for ${agents} agents` : "Waiting for an agent", detail: null } : { words: beside.length === 1 ? `Waiting for: ${beside[0]}` : `Waiting for ${beside.length} commands`, detail: beside.length === 1 ? null : beside.join("\n") };
  return { ...said, thinks: said.words === "Thinking", beside, waits, steps: mine.filter((i) => STEPS.has(i.type)).length, since: run.startedAt ?? run.requestedAt };
}

const THINKS = ["Thinking", "Pondering", "Brewing", "Tinkering", "Puzzling", "Cooking", "Mulling it over", "Noodling", "Connecting the dots", "Crafting", "Percolating", "Untangling", "Musing", "Simmering", "Sketching", "Whisking", "Hatching a plan", "Weaving", "Marinating", "Conjuring", "Digging in", "Exploring", "Composing", "Polishing"];
const EACH = 6_000;

/** While it thinks: another word every few seconds, none twice before all had their turn. Each answer (`seed`) starts at another one. */
export function thinkingWord(seed: string, ms: number): string {
  let from = 0;
  for (const c of seed) from = (from * 31 + c.charCodeAt(0)) % 9973;
  // 7 steps on, so two answers in a row don't show them in the same obvious order.
  return THINKS[(from + Math.floor(Math.max(0, ms) / EACH) * 7) % THINKS.length]!;
}

/** "0:07", "12:40", "1:02:09" */
export function ranText(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const two = (n: number) => String(n).padStart(2, "0");
  return s < 3600 ? `${Math.floor(s / 60)}:${two(s % 60)}` : `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
}
