// Types only: the frontend reads them through shared/team.ts.
import type { MeetingLine, MeetingPart } from "../../../shared/meeting.ts";
import type { Job } from "../jobs/types.ts";

export type ContextKind = "slack" | "meeting";

/** What an added file is, when it is no file of the user. Goes along with it for good. */
export interface ContextAbout {
  kind: ContextKind;
  /** "#backend in Acme", "Google Meet", the name of a file. */
  place: string;
  /** When it was said. Null = not known. */
  at: string | null;
  people: string[];
  /** To the place in Slack or Google. */
  link: string | null;
  /** The part of it, in words. Null = all of it. */
  part: string | null;
}

/** Something from Slack or a meeting that was added before. */
export interface ContextRow {
  id: string;
  kind: ContextKind;
  title: string;
  place: string;
  at: string | null;
  people: string[];
  link: string | null;
  /** Letters. */
  size: number;
  hasSummary: boolean;
  addedAt: string;
}

export interface ContextView extends ContextRow {
  /** All of what was said in Slack. "" for a meeting: that has `lines`. */
  text: string;
  lines: MeetingLine[];
  /** What the user should know: something was left out. */
  note: string | null;
  summary: string | null;
  /** The summary is being written, or could not be. */
  job: Job<null, null> | null;
}

export type ContextWhat = "all" | "summary";
export interface ContextPick {
  title: string;
  part: MeetingPart;
  what: ContextWhat[];
}
