// Types only: the frontend reads them through shared/team.ts.

export type AddKind = "plugin" | "skill" | "tool";

/** What a script takes from the agent that uses it. */
export interface ScriptField {
  name: string;
  about: string;
  type: "text" | "number" | "yesno" | "pick";
  /** Of a `pick`. */
  options: string[];
  optional: boolean;
}
/** A program of a plugin. `command` = its words; `{plugin}` is the plugin's folder, `{name}` a field. */
interface Program {
  name: string;
  about: string;
  /** False = it only reads, and is held to that. */
  changes: boolean;
  /** It said that it needs it. Else it reaches no other computer. */
  internet: boolean;
  command: string[];
  seconds: number;
}
/** Agents use it as a tool. */
export interface Script extends Program {
  fields: ScriptField[];
}
/** The user runs it, as `/name` or with a button. */
export interface PluginCommand extends Program {
  /** What may be written after its name, in words. Null = nothing. */
  takes: string | null;
}
export interface PluginSetting {
  /** Its programs find the value under this name. */
  name: string;
  title: string;
  about: string;
  type: "text" | "pick" | "yesno" | "secret";
  options: string[];
  optional: boolean;
  /** What counts until the user picks something else. */
  usual: string | null;
}
export type HookMoment = "PreToolUse" | "PostToolUse" | "SessionStart" | "UserPromptSubmit";
/** Starts by itself at a moment of a chat. It may say something to Claude or refuse a step, and changes nothing. */
export interface PluginHook {
  at: HookMoment;
  /** Which tools or which kind of start, as Claude Code has it. "" = all. */
  only: string;
  /** A line for the shell. */
  command: string;
  seconds: number;
}
/** Everything in a plugin that is a program, and what it needs. */
export interface Programs {
  scripts: Script[];
  commands: PluginCommand[];
  settings: PluginSetting[];
  hooks: PluginHook[];
}
/** What it brings that runs, in words for the page. */
export interface Runs {
  scripts: { name: string; about: string; changes: boolean; internet: boolean }[];
  commands: { name: string; about: string; changes: boolean; internet: boolean }[];
  /** When something of it starts by itself. */
  hooks: string[];
  settings: string[];
  agents: string[];
}
/** `value` is null for a secret; `kept` = there is one in the Keychain. */
export type FilledSetting = PluginSetting & { value: string | null; kept: boolean };
/** How a command of the user ended. */
export interface CommandSaid {
  how: "done" | "failed" | "stopped" | "late";
  output: string;
}
/** What the chats get of a plugin that is on. */
export interface SessionPlugin {
  id: string;
  title: string;
  scripts: Script[];
  hooks: PluginHook[];
}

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
  /** What runs programs in it. */
  runs: Runs;
  commands: PluginCommand[];
  settings: FilledSetting[];
  /** Settings that must be filled in before it can be on, as the page names them. */
  missing: string[];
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
  runs: Runs;
  /** Why it can't be added. */
  broken: string | null;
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
