/** What a guardrail can be about, as the page offers it. Together with the words typed it is what `readRule` reads. */
export interface GuardKind {
  start: string;
  label: string;
  /** An example of what comes after; null = nothing has to be written. */
  hint: string | null;
  /** It can be left empty. */
  optional?: boolean;
}
export const GUARD_KINDS: readonly GuardKind[] = [
  { start: "run", label: "Run a command", hint: "terraform apply" },
  { start: "change", label: "Change files", hint: "migrations/old or *.sql" },
  { start: "open", label: "Read files", hint: "private" },
  { start: "use", label: "Use a connected tool", hint: "slack" },
  { start: "open websites except", label: "Open websites outside a list", hint: "github.com, react.dev", optional: true },
  { start: "delete folders", label: "Delete folders", hint: null },
  { start: "publish packages", label: "Publish packages", hint: null },
  { start: "change the database", label: "Change the database", hint: null },
  { start: "install packages", label: "Install packages", hint: null },
];

/** The longest start that fits, so "open websites except" is not "open". */
export function readGuard(rule: string): { kind: GuardKind; rest: string } {
  const text = rule.trim();
  const kind = [...GUARD_KINDS].sort((a, b) => b.start.length - a.start.length).find((k) => text.toLowerCase() === k.start || text.toLowerCase().startsWith(`${k.start} `)) ?? GUARD_KINDS[0]!;
  return { kind, rest: text.slice(kind.start.length).trim() };
}
export const writeGuard = (kind: GuardKind, rest: string): string => (kind.hint === null ? kind.start : `${kind.start} ${rest.trim()}`.trim());
