// The agent programs a chat can work with. Types and a few pure helpers, for both sides.

import type { ChatMode } from "./work.ts";

export const PROVIDERS = {
  claude: "Claude",
  codex: "Codex",
  cursor: "Cursor",
  gemini: "Gemini",
  antigravity: "Antigravity",
  grok: "Grok",
  opencode: "OpenCode",
  api: "Your API models",
} as const;
export type ProviderId = keyof typeof PROVIDERS;
export const PROVIDER_IDS = Object.keys(PROVIDERS) as ProviderId[];

export interface ModelOption {
  /** As the chat keeps it: Claude's as they are, of all others "cursor:gpt-5.5". */
  id: string;
  label: string;
  provider: ProviderId;
  /** How hard it can think, the least first. Empty = nothing to pick. */
  efforts: readonly string[];
  /** How many tokens it can have in view. Left out = its program doesn't say. */
  context?: number;
  /** The user took it out of the list to pick from. */
  hidden?: true;
  /** The user added it by its name. */
  own?: true;
}

/** Something of a program the user does in a terminal. */
export interface SetUpStep {
  /** The line the terminal runs. Empty = nothing on this computer can install it: `says` tells what to do. */
  command: string;
  /** The ways it tries, one after the other until one works, as the user reads them. Left out = `command` alone. */
  tries?: string[];
  /** The app can run it; else it is only shown. */
  runs: boolean;
  /** Where it is typed when the user runs it: PowerShell on Windows, any terminal elsewhere. Left out = any terminal. */
  shell?: "terminal" | "powershell";
  /** What the user must know or do first, in plain words. */
  says?: string;
}
export type SetUpWhat = "install" | "sign-in";

export interface ProviderView {
  id: ProviderId;
  /** "ready" = chats can use it. "looking" = its models are being asked for. */
  state: "ready" | "looking" | "signed-out" | "missing" | "broken";
  /** Switched off by the user: it is not offered in chats. */
  on: boolean;
  /** Who is signed in, or what is wrong and what to do, in plain words. */
  says: string | null;
  /** To run in a terminal: installs it or signs in. */
  command: string | null;
  /** What can be done about it on the page. */
  setUp: Partial<Record<SetUpWhat, SetUpStep>>;
  version: string | null;
  models: readonly ModelOption[];
  /** The ways of working its chats can have. Left out = all. */
  modes?: readonly ChatMode[];
}

/** What a terminal of the settings page is asked for with, in the place of a chat. */
export const setUpKey = (id: ProviderId, account?: string): string => `provider:${id}${account === undefined ? "" : `:${account}`}`;

/** Which program a chat's model belongs to. */
export function providerOf(model: string): ProviderId {
  const at = model.indexOf(":");
  const id = at < 0 ? "" : model.slice(0, at);
  return id !== "claude" && Object.hasOwn(PROVIDERS, id) ? (id as ProviderId) : "claude";
}
/** Who answers with this model, by the name the user knows: "OpenCode". One of the user's own services: the model itself. */
export const whoAnswers = (model: string): string => (providerOf(model) === "api" ? model.slice(model.indexOf("/") + 1) : PROVIDERS[providerOf(model)]);
/** The model by the name its own program knows it by. */
export const bareModel = (model: string): string => (providerOf(model) === "claude" ? model : model.slice(model.indexOf(":") + 1));
/** A model for what only Claude does. One of another program is left out. */
export const claudes = (model: string | null | undefined): string | null => (model != null && providerOf(model) === "claude" ? model : null);
export const modelId = (provider: ProviderId, model: string): string => (provider === "claude" ? model : `${provider}:${model}`);

const EFFORTS: Record<string, string> = { none: "None", minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "Very high", max: "Most" };
export const effortText = (effort: string): string => EFFORTS[effort] ?? effort;
