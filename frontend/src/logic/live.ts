import { fullName } from "../../../shared/agentNames.ts";
import type { HelperPayload, Item, Run, ToolPayload } from "../../../shared/protocol.ts";
import { visible } from "./tools.ts";
import { sourceOf, stepIcon, stepTitle } from "./used.ts";

/** What an agent does right now, for the card under a chat that is at work. */
export interface Live {
  /** "Changing orders.py" */
  words: string;
  /** Nothing else to say than that it thinks: `thinkingWord` has the words. */
  thinks: boolean;
  /** The command or the question, word for word. */
  detail: string | null;
  icon: ReturnType<typeof stepIcon>;
  /** Those it started that still work, the one started last at the end. */
  agents: { id: string; name: string; task: string; doing: string | null; since: string }[];
  /** It does nothing itself until they are done. */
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

export function liveOf(items: readonly Item[], run: Pick<Run, "id" | "startedAt" | "requestedAt">, waitsFor: readonly string[] | undefined, folder: string | null): Live {
  const mine = items.filter((i) => i.runId === run.id && i.parentItemId === null);
  const agents = (items.filter((i) => i.type === "subagent" && i.status === "running" && i.parentItemId === null) as Item<HelperPayload>[]).map(({ id, payload: p, createdAt }) => ({ id, name: fullName(p), task: line(p.task) ?? "", doing: line(p.lastAction), since: createdAt }));
  const waits = (waitsFor?.length ?? 0) > 0;
  // Several at once: the one that began last is the news.
  const step = mine.findLast((i) => (i.status === "running" || i.status === "pending") && (STEPS.has(i.type) || i.type === "reasoning" || i.type === "assistant_message"));
  const said = waits ? { words: agents.length > 1 ? `${agents.length} agents are at work` : "An agent is at work", detail: null } : step ? now(step, folder) : { words: "Thinking", detail: null };
  return {
    ...said,
    thinks: said.words === "Thinking",
    icon: waits ? "flows" : step?.type === "assistant_message" ? "code" : step && (step.payload as Partial<ToolPayload> | null)?.tool ? stepIcon({ item: step }) : "brainstorm",
    agents,
    waits,
    steps: mine.filter((i) => STEPS.has(i.type)).length,
    since: run.startedAt ?? run.requestedAt,
  };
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
