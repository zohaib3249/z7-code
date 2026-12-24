// Automations in words, one for all places.
import type { StopAt, Trigger } from "../backend/src/automations/types.ts";
import { clockAt } from "./clock.ts";

/** What starts one: what it is called where one is picked. */
export const STARTS: Record<Trigger["kind"], string> = {
  ticket: "A Jira ticket is assigned to me",
  label: "A ticket of mine gets a label",
  check: "A check fails on my pull request",
  comment: "Someone comments on my pull request",
  conflict: "My pull request has a conflict",
  commits: "Someone else pushes to my pull request",
  approved: "My pull request is approved",
  merged: "My pull request is merged",
  closed: "My pull request is closed without a merge",
  waiting: "My pull request waits too long",
  review: "Someone asks for my review",
  mention: "Someone mentions me",
  time: "On days of the week",
};
export const STOPS: Record<StopAt, string> = { needed: "Only when needed", change: "Before anything changes", push: "Before it pushes" };
export const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
/** As a week is read here. */
export const WEEK = [1, 2, 3, 4, 5, 6, 0] as const;

export function whenText(t: Trigger): string {
  switch (t.kind) {
    case "time": {
      const days = WEEK.filter((d) => t.days.includes(d));
      const which = days.length === 7 ? "day" : days.join() === "1,2,3,4,5" ? "weekday" : list(days.map((d) => DAYS[d]));
      return `Every ${which} at ${clockAt(t.at)}`;
    }
    case "waiting":
      return `My pull request waits ${t.days} ${t.days === 1 ? "day" : "days"}`;
    case "label":
      return `A ticket of mine gets the label “${t.label}”`;
    default:
      return STARTS[t.kind];
  }
}
const list = (words: string[]) => (words.length < 2 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`);
