// Types only: the frontend reads them through shared/team.ts.

/** For a notice of the browser. */
export interface Notice {
  /** The same thing keeps its id, so it is shown once. */
  id: string;
  title: string;
  text: string;
  /** Where a click on it leads. */
  open: { threadId: string } | { decisionId: string } | { page: "limits" | "computer" };
  at: string;
}
