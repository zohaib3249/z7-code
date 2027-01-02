import { MODE_NAMES } from "../../../shared/modes.ts";
import type { Settings } from "../settings/types.ts";
import { type Ctx, type Do, fact, type Look, str, wrong } from "./kinds.ts";

type Key = keyof Settings;
interface One {
  key: Key;
  /** As on its page. */
  title: string;
  page: string;
  /** What can be picked, each with its words. */
  picks?: readonly (readonly [Settings[Key], string])[];
  range?: readonly [number, number];
  /** It holds agents back: a chat may only make it stricter. */
  stricter?: (now: Settings[Key], to: Settings[Key]) => boolean;
  unit?: string;
}
const less = (now: unknown, to: unknown) => typeof to === "number" && (now === null || to < (now as number));
const more = (now: unknown, to: unknown) => typeof to === "number" && (now === null || to > (now as number));
const LIMIT: Partial<Record<Key, string>> = { stopAtFiveHours: "five_hour", stopAtWeek: "seven_day" };
const YES_NO = [[true, "On"], [false, "Off"]] as const;

/** Those Claude can propose, by the name it uses. */
export const SETTINGS: Record<string, One> = {
  first_mode: { key: "startMode", title: "New chats start in", page: "/settings", picks: Object.entries(MODE_NAMES) as [Settings["startMode"], string][] },
  update_repo_list: { key: "repoRefresh", title: "Update the repo list", page: "/settings/github", picks: [["5min", "Every 5 minutes"], ["hour", "Every hour"], ["manual", "Only when you ask"]] },
  remove_unused_copies: { key: "copiesDays", title: "Remove copies nobody used for", page: "/settings/folders", picks: [[0, "Never"], [3, "3 days"], [7, "7 days"], [14, "14 days"], [30, "30 days"]] },
  keep_awake: { key: "stayAwake", title: "Keep this Mac awake", page: "/settings", picks: [["work", "While agents work"], ["always", "Always while the app runs"], ["never", "Never"]] },
  keep_display_on: { key: "displayToo", title: "Keep the display on too", page: "/settings", picks: YES_NO },
  shorten_chats_at: { key: "shortenAt", title: "Shorten chats by itself at", page: "/settings", picks: [[null, "Nearly full"], [100_000, "100k tokens"], [200_000, "200k tokens"], [400_000, "400k tokens"], [700_000, "700k tokens"]] },
  code_map: { key: "codeMap", title: "Agents use the code map", page: "/settings/general", picks: YES_NO },
  minutes_per_chat: { key: "minutesPerChat", title: "Minutes of work per chat", page: "/limits", range: [1, 1440], stricter: less },
  chats_at_once: { key: "agentsAtOnce", title: "Chats at the same time", page: "/limits", range: [1, 20], stricter: less },
  helpers_at_once: { key: "helpersAtOnce", title: "Helpers at the same time in one chat", page: "/limits", range: [1, 100], stricter: less },
  stop_at_five_hours: { key: "stopAtFiveHours", title: "5-hour limit: stop all agents at", page: "/limits", range: [1, 100], stricter: less, unit: "%" },
  stop_at_week: { key: "stopAtWeek", title: "Weekly limit: stop all agents at", page: "/limits", range: [1, 100], stricter: less, unit: "%" },
  stop_at_battery: { key: "stopAtBattery", title: "On battery, stop agents below", page: "/settings", range: [5, 80], stricter: more, unit: "%" },
  at_claude_limit: { key: "atClaudeLimit", title: "When Claude's limit is reached", page: "/limits", picks: [["wait", "Wait for the reset"], ["ask", "Ask me in the chat"], ["switch", "Go on with another program"]] },
  go_on_after_reset: { key: "goOnAfterReset", title: "Go on by itself after the reset", page: "/limits", picks: YES_NO, stricter: (now, to) => now === true && to === false },
};

/** All others, and why not. A new setting has to be put here or above, or the types don't fit. */
export const BY_HAND_ONLY = {
  hiddenAccounts: "accounts",
  usualAccounts: "accounts",
  otherPrograms: "accounts",
  hiddenModels: "accounts",
  ownModels: "accounts",
  helpersModel: "accounts",
  limitModel: "accounts",
  ownClaudeSettings: "gives agents more",
  teamRepo: "gives agents more",
  seeSecrets: "gives agents more",
  allowAll: "gives agents more",
  noQuestions: "gives agents more",
  rawContext: "only for the user to look at",
  dropFlagged: "hides what Claude's safety check said",
  workingFolder: "a folder is picked on its page",
  copiesFolder: "a folder is picked on its page",
  savedMessages: "the user's own words",
  codeLinks: "picked beside the chat, on the code map",
  setupDone: "of the app itself",
  lidToo: "macOS asks for the password",
  notices: "the browser asks for it",
} as const satisfies Partial<Record<Key, string>>;

const said = (s: One, v: Settings[Key]): string => {
  const pick = s.picks?.find(([is]) => is === v);
  return pick ? pick[1] : v === null ? "Not set" : `${String(v)}${s.unit ?? ""}`;
};
const now = async (ctx: Ctx): Promise<Settings> => (await ctx.read("settings.get", {})).settings;

export const settingsLook: Look = {
  kind: "look",
  name: "settings",
  group: "Settings",
  method: "settings.get",
  about: "The settings that can be changed from a chat, and what they can be",
  takes: {},
  look: async (_, ctx) => {
    const have = await now(ctx);
    return Object.entries(SETTINGS).map(([name, s]) => ({ setting: name, title: s.title, now: have[s.key], can_be: s.picks ? s.picks.map(([v]) => v) : `${s.range![0]} to ${s.range![1]}`, ...(s.stricter ? { only_stricter: true } : {}) }));
  },
};

export const changeSetting: Do = {
  kind: "ask",
  name: "change_setting",
  group: "Settings",
  methods: ["settings.update"],
  about: "Change a setting of the app",
  takes: { setting: "Its name, from `settings`", to: "The new value, one of those `settings` names" },
  prepare: async (given, ctx) => {
    const name = str(given, "setting", 100);
    const s = Object.hasOwn(SETTINGS, name) ? SETTINGS[name]! : null;
    if (!s) throw wrong(`"${name}" can't be changed from a chat. Look at \`settings\` for those that can; all others only the user changes, on the page Settings.`);
    const to = given.to as Settings[Key];
    if (s.picks ? !s.picks.some(([v]) => v === to) : typeof to !== "number" || !Number.isInteger(to) || to < s.range![0] || to > s.range![1]) throw wrong(`\`to\` is ${s.picks ? `one of: ${s.picks.map(([v]) => JSON.stringify(v)).join(", ")}` : `a whole number from ${s.range![0]} to ${s.range![1]}`}.`);
    const is = (await now(ctx))[s.key];
    if (is === to) throw wrong("It is set to that already.");
    if (s.stricter && !s.stricter(is, to)) throw wrong(`This holds agents back, so from a chat it can only be made stricter. The user changes it on the page ${s.page === "/limits" ? "Limits" : "Settings"}.`);
    // The page asks about this too.
    const used = LIMIT[s.key] === undefined ? null : ((await ctx.read("limits.get", { threadId: ctx.threadId })).windows.find((w) => w.id === LIMIT[s.key])?.percent ?? null);
    const passed = used !== null && used >= (to as number);
    return { careful: passed ? ["That much is used already, so all agents stop right after you press."] : [], words: `Change the setting “${s.title}” to ${said(s, to)}`, yes: "Change it", facts: [fact("Until now", said(s, is)), fact("From then on", said(s, to))], with: { patch: { [s.key]: to }, title: s.title, words: said(s, to), href: s.page } };
  },
  run: async (step, ctx) => {
    const { patch, title, words, href } = step.with as { patch: Partial<Settings>; title: string; words: string; href: string };
    await ctx.call("settings.update", { patch });
    return { said: `“${title}” is now ${words}.`, href };
  },
};
