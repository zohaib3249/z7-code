// Types only: the frontend reads them through shared/team.ts.

export type AddKind = "plugin" | "skill" | "tool";

/** Something the user added: a plugin with all its skills, or one skill. It is a copy, so it stays as it was looked at. */
export interface PluginRow {
  id: string;
  kind: "plugin" | "skill";
  title: string;
  about: string;
  version: string | null;
  /** Where it came from, as it is shown. */
  from: string;
  on: boolean;
  skills: { name: string; about: string }[];
  /** Names of the tool servers that came with it. */
  tools: string[];
  /** What it also has and the app does not use, in words. */
  left: string[];
  addedAt: string;
}

/** One thing in what the user pointed to. */
export interface LookItem {
  key: string;
  kind: AddKind;
  title: string;
  about: string;
  /** Null = known when it is added: it lies somewhere else. */
  skills: string[] | null;
  tools: string[];
  left: string[];
  /** It was added before. */
  here: boolean;
}
export interface Looked {
  id: string;
  from: string;
  items: LookItem[];
}

/** In the user's own Claude Code, and not here yet. */
export interface FoundInClaude {
  key: string;
  kind: AddKind;
  title: string;
  about: string;
}
export interface PluginList {
  plugins: PluginRow[];
  found: FoundInClaude[];
}
/** `notes` = what the user should know or do now. */
export interface Added {
  added: string[];
  notes: string[];
  /** Tool servers that wait for a value from the user, by id. */
  fill: string[];
}
