// Types only: the frontend reads them through shared/team.ts.

import type { StayAwake } from "../../../shared/computer.ts";
import type { ProviderId } from "../../../shared/providers.ts";
import type { ChatMode } from "../../../shared/work.ts";

export type StartMode = ChatMode;
export type CopiesDays = 0 | 3 | 7 | 14 | 30;
export type RepoRefresh = "5min" | "hour" | "manual";

/** A message the user sends often. `name` = what they pick it by. */
export interface SavedMessage {
  name: string;
  text: string;
}

/** Two repos whose code belongs together: pages, and the APIs they ask for. */
export interface CodeLink {
  repo: string;
  with: string;
  /** Of the second one: its own folder, or a worktree of it. */
  folder: string;
}

export interface Settings {
  /** GitHub accounts the user switched off for the left bar. */
  hiddenAccounts: string[];
  repoRefresh: RepoRefresh;
  /** Repos are cloned here. Null = not chosen yet. */
  workingFolder: string | null;
  /** One folder per branch. */
  copiesFolder: string;
  /** A copy nobody used for so many days is removed when nothing gets lost. 0 = never. */
  copiesDays: CopiesDays;
  /** The team rules repo on this computer, if there is one. */
  teamRepo: string | null;
  startMode: StartMode;
  /** Also load the user's personal ~/.claude settings in chats. */
  ownClaudeSettings: boolean;
  /** A message that Claude's safety check flagged is taken out of the chat, see `chats/flagged.ts`. */
  dropFlagged: boolean;
  /** Agents get a map of the code, see `codemap/codeMap.ts`. */
  codeMap: boolean;
  codeLinks: CodeLink[];
  /** Below each chat stands a link to all the model has in view, word for word. */
  rawContext: boolean;
  /** Agents may open files with passwords and keys. Off = they can't, and values the app knows are taken out of what they get. */
  seeSecrets: boolean;
  /** Nothing is asked or refused any more: every guardrail, card and level is off. It includes `seeSecrets`. */
  allowAll: boolean;
  /** Agents never ask and never wait: they decide alone, see `runs/noQuestions.ts`. */
  noQuestions: boolean;
  /** Other programs than Claude that chats may work with. */
  otherPrograms: ProviderId[];
  /** Models that are not offered in chats, and those the user added; both by the id a chat keeps. */
  hiddenModels: string[];
  ownModels: string[];
  /** By program: the account of chats that have none of their own. Left out = this computer's. */
  usualAccounts: Partial<Record<ProviderId, string>>;
  minutesPerChat: number;
  agentsAtOnce: number;
  /** Helpers one main agent may run in a chat at the same time. The rest wait. */
  helpersAtOnce: number;
  /** The model every helper works with when its agent names none, like one of Codex. Null = the model of the chat. */
  helpersModel: string | null;
  /** Everything stops once when so many percent of Claude's 5-hour or weekly limit are used; then it is null again. Null = not set. */
  stopAtFiveHours: number | null;
  stopAtWeek: number | null;
  /** Chats are made shorter by themselves at so many tokens. Null = when they are nearly full. */
  shortenAt: number | null;
  /** What a limit stopped goes on by itself when it is over. */
  goOnAfterReset: boolean;
  /** When Claude's own limit stops a chat: it waits for the reset, the chat asks whether to go on with another program, or it goes on with one at once. */
  atClaudeLimit: "wait" | "ask" | "switch";
  /** What it goes on with then. Null = the strongest model of a program that has room. */
  limitModel: string | null;
  /** When the Mac is kept from going to sleep, and whether its display is too. */
  stayAwake: StayAwake;
  displayToo: boolean;
  /** Also with its lid closed. It counts only with the permission, see `computer/lid.ts`. */
  lidToo: boolean;
  /** On battery everything stops below so many percent. Null = off. */
  stopAtBattery: number | null;
  /** Offered with "/" in the message box, in this order. */
  savedMessages: SavedMessage[];
  setupDone: boolean;
  /** Notices of the browser. "ask" = the user was not asked yet. */
  notices: "ask" | "on" | "off";
}

export interface SettingsView {
  settings: Settings;
  /** To write paths as `~/…`. */
  home: string;
}

export interface SettingsSaved extends SettingsView {
  /** What the user should know about this change, in plain words. */
  notes: string[];
}
