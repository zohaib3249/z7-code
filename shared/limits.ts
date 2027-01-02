// What Claude allows, where the user wants everything to stop, and what waits because of it. For both sides; only types and plain functions.
import type { ProviderId } from "./providers.ts";
import { whenText } from "./later.ts";

/** `you` = the button. The last two are this computer's (`shared/computer.ts`): they start and end by themselves. */
export type StopWhy = "five_hour" | "seven_day" | "you" | "battery" | "offline";

/** One of Claude's own limits. */
export interface ClaudeWindow {
  id: string;
  name: string;
  /** 0 to 100, over 100 when more than the plan is used. Null = it began anew and the new number is not known yet. */
  percent: number | null;
  /** Null = Claude didn't say. */
  resetsAt: string | null;
  /** When Claude said so. */
  at: string;
}

/** Why nothing goes on. */
export interface Hold {
  why: StopWhy;
  /** In one sentence. */
  text: string;
  since: string;
  /** Goes on then by itself. Null = it waits for the user, or Claude didn't say when. */
  until: string | null;
  /** What ends it when that has no time, to stand after "until" or "once": "the connection is back". */
  ends?: string;
  /** Only the user lets it go on. */
  waits: boolean;
}

export interface HeldChat {
  threadId: string;
  title: string;
  /** What it stands at: "Stops after the step it is at". */
  state: string;
  /** Null = not by itself. */
  goesOnAt: string | null;
  /** It can be let go on alone. */
  canGo: boolean;
}

export interface LimitsView {
  /** Whose limits these are, once there is more than one Claude account. */
  account: string | null;
  windows: ClaudeWindow[];
  /** False = Claude gives no percent for this sign-in, so the two limits can't be set. */
  works: boolean;
  /** Why there is no number, or no new one. */
  problem: string | null;
  /** Claude is asked right now. */
  asking: boolean;
  /** Each of the two limits when it stopped everything last: at how many percent, and when. */
  last: { why: StopWhy; mark: number; at: string }[];
  /** Dollars; nothing depends on them. `beside` = outside of the chats. */
  today: { used: number; beside: number };
  /** Used the most today, their parts in other repos counted in. `threadId` null = deleted. */
  chats: { threadId: string | null; title: string; today: number; all: number }[];
  /** What stops everything now. Empty = nothing. */
  stops: Hold[];
  held: HeldChat[];
  /** How many agents are at work. */
  working: number;
}

/** The same of another program. Only to look at. */
export interface ProgramLimits {
  account: string | null;
  windows: ClaudeWindow[];
  problem: string | null;
  asking: boolean;
}

export interface LimitMethods {
  /** With a chat or an account: the limits of that one, else of the usual account. */
  "limits.get": { params: { threadId?: string; account?: string; /** The user wants new numbers now. */ again?: boolean }; result: LimitsView };
  "limits.program": { params: { provider: ProviderId; threadId?: string; account?: string; again?: boolean }; result: ProgramLimits };
  /** What holds this chat back, with everything else. Null = everything that is no chat. */
  "limits.chat": { params: { threadId: string | null }; result: { hold: Hold | null } };
  "limits.stopAll": { params: Record<string, never>; result: Record<string, never> };
  "limits.letGo": { params: Record<string, never>; result: Record<string, never> };
  /** One chat goes on although the others are stopped. */
  /** One chat goes on by itself when Claude's limit is over. */
  "limits.resume": { params: { threadId: string }; result: Record<string, never> };
  "limits.goOn": { params: { threadId: string }; result: Record<string, never> };
  /** What a chat that Claude's limit stopped can go on with now. Null = nothing else has room. */
  "limits.offer": { params: { threadId: string }; result: { offer: { model: string; label: string } | null } };
  /** It goes on with that at once. */
  "limits.switch": { params: { threadId: string }; result: { who: string } };
}

/** "at 16:10", "tomorrow at 09:00", "on Friday 26 December at 21:00". */
export function atText(at: string, now: number): string {
  const text = whenText(new Date(at), new Date(now));
  return /^\d/.test(text) ? `at ${text}` : text.startsWith("tomorrow") ? text : `on ${text}`;
}
/** The same after "until": "16:10", "tomorrow at 09:00". */
export const untilText = (at: string, now: number): string => whenText(new Date(at), new Date(now));
