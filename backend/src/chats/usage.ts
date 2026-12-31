import type { ModelTokens, Tokens } from "../providers/types.ts";
import { type ChatStore, threadNotFound } from "./store.ts";
import type { HelperPayload, Item, Run } from "./types.ts";

export interface Used extends Tokens {
  /** All four together. */
  tokens: number;
  dollars: number;
}
export interface AgentUsed {
  /** Null = the main agent. */
  name: string | null;
  title: string;
  /** How often it was called; for the main agent, how many answers. */
  times: number;
  used: Used;
}
/** One talk with Claude. A chat has a new one when Claude could not go on with the old. */
export interface SessionUsage {
  id: string;
  from: string;
  to: string;
  answers: number;
  used: Used;
  models: ModelTokens[];
  /** The main agent first, then the helper that used most. */
  agents: AgentUsed[];
}
export interface ThreadUsage {
  /** This chat, with its helpers and `parts`. */
  total: Used;
  models: ModelTokens[];
  agents: AgentUsed[];
  /** The newest first. */
  sessions: SessionUsage[];
  /** Ended answers for which Claude gave no numbers: from before they were counted, or cut off. What they cost is in `dollars` if known. */
  uncounted: number;
  /** Chats in other repos that do a part of this one's work. */
  parts: { threadId: string; title: string; used: Used }[];
}

const none = (): Used => ({ input: 0, output: 0, cacheWritten: 0, cacheRead: 0, tokens: 0, dollars: 0 });
function sum(all: readonly (Tokens & { dollars: number })[]): Used {
  const out = none();
  for (const t of all) {
    for (const k of ["input", "output", "cacheWritten", "cacheRead", "dollars"] as const) out[k] += t[k];
    out.tokens += t.input + t.output + t.cacheWritten + t.cacheRead;
  }
  return out;
}
/** Never below zero: a helper's numbers are counted reply by reply, the whole by Claude Code. */
function without(all: Used, part: Used): Used {
  const left = none();
  for (const k of ["input", "output", "cacheWritten", "cacheRead", "tokens", "dollars"] as const) left[k] = Math.max(0, all[k] - part[k]);
  return left;
}

function modelsOf(runs: readonly Run[]): ModelTokens[] {
  const by = new Map<string, ModelTokens[]>();
  for (const m of runs.flatMap((r) => r.usage?.used ?? [])) by.set(m.model, [...(by.get(m.model) ?? []), m]);
  return [...by].map(([model, all]) => {
    const { tokens: _, ...used } = sum(all);
    return { model, ...used };
  }).sort((a, b) => b.dollars - a.dollars);
}

function agentsOf(runs: readonly Run[], helpers: readonly Item<HelperPayload>[], used: Used): AgentUsed[] {
  const ids = new Set(runs.map((r) => r.id));
  const by = new Map<string, Item<HelperPayload>[]>();
  for (const h of helpers) if (h.runId !== null && ids.has(h.runId)) by.set(h.payload.name, [...(by.get(h.payload.name) ?? []), h]);
  const all = [...by].map(([name, items]): AgentUsed => ({ name, title: items.at(-1)!.payload.title, times: items.length, used: sum(items.flatMap((i) => (i.payload.tokens ?? (i.payload.dollars === null ? [] : [{ ...none(), dollars: i.payload.dollars }])) as Used[])) }));
  const main = without(used, sum(all.map((a) => a.used)));
  return [{ name: null, title: "Main agent", times: runs.length, used: main }, ...all.sort((a, b) => b.used.tokens - a.used.tokens)];
}

/** Answers without tokens still have what they cost. */
const usedBy = (runs: readonly Run[]): Used => {
  const used = sum(runs.flatMap((r) => r.usage?.used ?? []));
  return { ...used, dollars: runs.reduce((n, r) => n + (r.costUsd ?? 0), 0) };
};

export function threadUsage(store: ChatStore, threadId: string): ThreadUsage {
  if (!store.getThread(threadId)) throw threadNotFound();
  const runs = store.runsOf(threadId).filter((r) => r.source !== "terminal" && r.startedAt !== null && r.completedAt !== null);
  const helpers = store.allOfType(threadId, "subagent") as Item<HelperPayload>[];
  const bySession = new Map<string, Run[]>();
  for (const r of runs) if (r.claudeSessionId !== null) bySession.set(r.claudeSessionId, [...(bySession.get(r.claudeSessionId) ?? []), r]);
  const own = usedBy(runs);
  const there = store.partsOf(threadId).flatMap((id) => {
    const thread = store.getThread(id);
    return thread ? [{ thread, runs: store.runsOf(id) }] : [];
  });
  const parts = there.map((s) => ({ threadId: s.thread.id, title: `${store.getProject(s.thread.projectId)?.title ?? "Another repo"}: ${s.thread.title}`, used: usedBy(s.runs) }));
  return {
    total: sum([own, ...parts.map((p) => p.used)]),
    models: modelsOf([...runs, ...there.flatMap((s) => s.runs)]),
    agents: agentsOf(runs, helpers, own),
    sessions: [...bySession].map(([id, of]): SessionUsage => {
      const used = usedBy(of);
      return { id, from: of[0]!.startedAt!, to: of.at(-1)!.completedAt!, answers: of.length, used, models: modelsOf(of), agents: agentsOf(of, helpers, used) };
    }).reverse(),
    uncounted: runs.filter((r) => r.usage === null).length,
    parts,
  };
}
