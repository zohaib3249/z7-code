import type { Item, ToolPayload } from "./types.ts";

/** This much of a long answer goes along when a chat is opened. */
const START = 300;
/** Below this there is nothing to win. */
const LONG = 1_000;
const READS = new Set(["Read", "Grep", "Glob", "WebFetch"]);
/** The page looks in what these said to tell if the tests passed. Rather one too many. */
const MAY_CHECK = /test|spec|e2e|check|tsc|types|lint|build|mypy|pyright|vet|ruff|biome|flake8|clippy|cypress|jest|mocha|ava|tox|nox|verify/i;

/**
 * What a tool gave back is most of a long chat (12 of 14 MB in one with many agents) and is only seen when its step is
 * opened. So the page gets the beginning, marked with `more`, and asks for the rest then (`thread.step`).
 */
export function shortStep(item: Item): Item {
  if (item.status === "running" || (item.type !== "tool_call" && item.type !== "command")) return item;
  const p = item.payload as ToolPayload;
  if (typeof p.output !== "string" || p.output.length <= LONG) return item;
  if (!READS.has(p.tool) && (p.tool !== "Bash" || MAY_CHECK.test(String(p.input.command ?? "")))) return item;
  return { ...item, payload: { ...p, output: p.output.slice(0, START), more: true } satisfies ToolPayload };
}
