// Types only: the frontend reads them through shared/team.ts.

/** Something of the skills repo that Claude Code gets in the terminal. */
export interface TerminalPart {
  /** The name of its script, or "connections" for the tool. */
  id: string;
  title: string;
  about: string;
  /** `hand` = the user put it into the settings of Claude Code without the app. */
  state: "on" | "off" | "hand";
  /** Why it can't be switched on, or doesn't work now. */
  problem: string | null;
}
export interface TerminalView {
  /** The settings of Claude Code, as a path the user knows. */
  settings: string;
  parts: TerminalPart[];
  /** Scripts in the skills repo that are not as they were when the user said yes. */
  changed: string[];
  /** The day the user said yes to them. */
  agreedAt: string | null;
  /** What is switched on looks in a folder that is not the skills repo any more. */
  moved: string | null;
}
/** What a click would do, exactly. */
export interface TerminalPlan {
  /** Of everything below; a click counts only for this. */
  version: string;
  /** Files of Claude Code: the lines that change. `before` null = the file is new. */
  files: { path: string; before: string | null; after: string | null }[];
  /** Code that would run on this computer from then on. */
  scripts: { name: string; before: string | null; after: string | null }[];
}
