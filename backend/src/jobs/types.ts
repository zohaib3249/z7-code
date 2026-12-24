// Types only: the frontend reads them through shared/team.ts.

/** Something Claude does for a page outside of any chat. It goes on when the page is closed. */
export interface Job<Asked = unknown, Result = unknown> {
  id: string;
  kind: JobKind;
  projectId: string | null;
  about: string;
  /** `stopped` = by the user. */
  status: "running" | "done" | "failed" | "stopped";
  asked: Asked;
  result: Result | null;
  /** Why it failed, for the user. */
  error: string | null;
  createdAt: string;
  endedAt: string | null;
}
export type JobKind = "agent" | "rule" | "automation" | "docs" | "comment" | "context" | "pull";
