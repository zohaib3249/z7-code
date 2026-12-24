import type { AutomationFields, StopAt, Trigger } from "./types.ts";

export const BUILTIN = ["ticket", "check", "comment", "merged", "review"] as const;
export const MENTION = "mention";
type Builtin = (typeof BUILTIN)[number] | typeof MENTION;

const make = (title: string, what: string, agent: string, stop: StopAt, trigger: Trigger, opensPull = false): AutomationFields => ({ title, what, agent, repo: null, stop, trigger, opensPull });
/** As they come with the app. All off. */
export const BUILTINS: Record<Builtin, AutomationFields> = {
  ticket: make("When a Jira ticket is assigned to me", "Planner reads it and writes a plan. You decide whether to start", "planner", "change", { kind: "ticket" }, true),
  check: make("When a check fails on my pull request", "Coder reads the log, fixes it and pushes. Up to 3 tries", "coder", "needed", { kind: "check" }),
  comment: make("When someone comments on my pull request", "Coder answers, or changes the code if they are right", "coder", "needed", { kind: "comment" }),
  merged: make("When a pull request is merged", "Suggests changes to the rules, pages and skills of the repo, so agents know it next time", "rule-writer", "change", { kind: "merged" }),
  review: make("When someone asks for my review", "Reviewer reads it and drafts comments. You send them", "reviewer", "change", { kind: "review" }),
  mention: make("Draft a reply when someone mentions me", "Read what they ask, look it up in the code, and write a short reply", "planner", "change", { kind: "mention" }),
};

/** It prepares something and never does more, whatever the user picks under "Stop for me". */
export const onlyDrafts = (id: string, f: AutomationFields) => f.agent === null || f.trigger.kind === "review" || f.trigger.kind === "mention" || id === "merged";
/** It works in a repo that is not said by what happened. */
export const needsRepo = (t: Trigger) => t.kind === "time";

/** The next time after `from`, in the time of this computer. */
export function nextTime({ days, at }: Extract<Trigger, { kind: "time" }>, from: Date): Date {
  const [h, m] = at.split(":").map(Number) as [number, number];
  for (let n = 0; n <= 7; n++) {
    const next = new Date(from.getFullYear(), from.getMonth(), from.getDate() + n, h, m);
    if (next > from && days.includes(next.getDay())) return next;
  }
  throw new Error("a time without days");
}

/** A day of this computer, "2026-12-22". */
export const dayOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
