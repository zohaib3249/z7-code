// Types only: the frontend reads them through shared/team.ts.

/** What an agent may use. */
export type AgentUse = "read" | "change" | "commands" | "web" | "jira";

/**
 * Where a file lives, the most general first; a later place wins over an earlier one with the same name.
 * `plugin` = came with a plugin, agents only; `team` = for every repo, in the team rules repo; `teamRepo` = for one repo, also there; `repo` = in the repo itself.
 */
export type SkillPlace = "builtin" | "plugin" | "computer" | "team" | "teamRepo" | "repo";

export interface AgentRef {
  place: SkillPlace;
  /** Its folder's name. */
  name: string;
}

export interface AgentRow extends AgentRef {
  title: string;
  description: string;
  /** False when a more specific place has one with the same name. */
  used: boolean;
  /** Can be picked for a chat. */
  pick: boolean;
  /** Null = it has none of its own. */
  model: string | null;
}

export interface AgentList {
  agents: AgentRow[];
  /** Files that can't be used, and why. */
  broken: { place: SkillPlace; path: string; why: string }[];
  /** The team rules repo is set but not there. */
  note: string | null;
  /** Where a new one is written: first for every repo, then for this repo. */
  homes: { place: Exclude<SkillPlace, "builtin">; folder: string }[];
}

export interface ContextFile {
  name: string;
  /** Always in the agent's view, or read when it needs it. */
  always: boolean;
  text: string;
}

export interface AgentFields {
  description: string;
  instructions: string;
  uses: AgentUse[];
  /** Names of agents it can call; "all" = every one, "repo" = every one that belongs to the repo of the chat. */
  helpers: string[];
  /** Null = the model of the chat. */
  model: string | null;
  context: ContextFile[];
  /** Its own guardrails, on top of the others. */
  never: string[];
  ask: string[];
  /** Names of skills it has in view from the start. It can also open every other one. */
  skills: string[];
  /** When it stops for the user's OK, in the words it is told. Null = the file says nothing. */
  stopForOk: string | null;
}

export interface Agent extends AgentRef, AgentFields {
  title: string;
  /** Its folder, for the user. */
  folder: string;
  /** What the files were when this was read. Send it back when saving. */
  version: string;
  /** Things in the file that are not used as written. */
  problems: string[];
  /** The file says that it has no helpers. */
  alone?: boolean;
}

/** How-to steps in a folder with a `SKILL.md`, which Claude opens itself when they fit. */
export interface SkillRow {
  place: SkillPlace;
  /** Added with this plugin, by its title. */
  plugin?: string;
  name: string;
  description: string;
  /** False when a more specific place has one with the same name, or `listed` is false. */
  used: boolean;
  /** Is this shared one in the list of the repo's `repo.yml`? Null = there is no such list, or it is not a shared one. */
  listed: boolean | null;
  /** Its file, for the user. */
  file: string;
  /** Things in the file that are not used as written. */
  problems: string[];
}
export interface SkillList {
  skills: SkillRow[];
  broken: { place: SkillPlace; path: string; why: string }[];
}

/** `theirs` = the file changed since it was opened; nothing was written. */
export type AgentSaved = { saved: true; agent: Agent; notes: string[] } | { saved: false; theirs: Agent | null };

/** The copy a chat works with, so a later change or removal of the file doesn't touch it. */
export interface HelperSnapshot extends AgentFields {
  name: string;
  title: string;
  folder: string;
  /** Its file says that it has no helpers, not even the general one. */
  alone?: boolean;
  /** As a helper: made for the repo of the chat. */
  ofRepo?: boolean;
  /** As a helper: names of those it may start itself. */
  starts?: string[];
  /** An agent of a connected repo. It goes by that repo's rules and pages, not by those of the chat's repo. */
  of?: OtherRepo;
}
export interface OtherRepo {
  repo: string;
  /** What it is told about that repo. */
  text: string;
  /** What it may read there. */
  folders: string[];
  /** Where its code is. */
  root?: string;
}
export interface AgentSnapshot extends Omit<HelperSnapshot, "helpers"> {
  helpers: HelperSnapshot[];
}

/** An agent Claude wrote from a sentence. Nothing is saved yet. */
export interface AgentDraft {
  /** What it did and why, for the user. */
  said: string;
  title: string;
  name: string;
  fields: AgentFields;
  /** Counted by the app, not said by Claude. */
  filesRead: number;
  changesRead: number;
}

/** What the user asked for. `before` + `change` = write that one again, but different. */
export interface AgentAsked {
  text: string;
  /** Where it will be saved; also decides if it may name files of the repo. */
  place: Exclude<SkillPlace, "builtin">;
  before?: AgentDraft;
  change?: string;
}
