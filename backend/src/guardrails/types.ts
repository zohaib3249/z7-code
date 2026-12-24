// Types only: the frontend reads them through shared/team.ts.

export type GuardLevel = "never" | "ask";
/** Who set it. `builtin` can't be changed; the others only add to what is above them. */
export type GuardScope = "builtin" | "global" | "repo" | "agent";

export interface Guardrail {
  id: string;
  level: GuardLevel;
  scope: GuardScope;
  /** "Built in", "Every repo", the repo's or the agent's name. */
  where: string;
  title: string;
  note: string | null;
  /** The rule as it is written, for editing; null for built-in ones. One of an agent is changed on the agent's page. */
  rule: string | null;
  /** The page of the agent it belongs to. */
  href?: string;
}

export interface GuardrailList {
  guardrails: Guardrail[];
  /** The repo's own file can't be read; until it is fixed everything that changes something asks first. */
  broken: { path: string; why: string } | null;
}

export interface GuardVerdict {
  decision: "allow" | "ask" | "block";
  /** The guardrail that decided. */
  title: string | null;
  scope: GuardScope | null;
  /** For the user, and for Claude when it is refused. */
  reason: string;
  /** What it is about to do, in plain words, passwords left out. */
  words: string;
  /** It starts a script; the check can't see what that does inside. */
  hidden: boolean;
  /** For the card: why the app can't tell if the agent may do this. */
  unsure?: string;
  /** Set when it asks because a limit is reached. */
  limit?: { what: "time"; limit: number; used: number };
}

export interface StoppedAction {
  id: number;
  at: string;
  agent: string;
  words: string;
  guardrail: string;
  repo: string | null;
  chat: { id: string; title: string } | null;
  times: number;
}
