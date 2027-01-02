import type { ClaudeWindow } from "../../../shared/limits.ts";
import { type ModelOption, type ProviderId, PROVIDERS } from "../../../shared/providers.ts";
import { USER_SERVER } from "../tools/askUser.ts";
import type { OwnTool } from "../tools/ownServer.ts";
import { FULL, fitOf } from "./room.ts";

export const PLAN_LIMITS = `mcp__${USER_SERVER}__plan_limits`;
/** How long the programs are waited for; after that what is known is said. */
const WAIT_MS = 15_000;

export interface PlanLimitsDeps {
  /** The programs that are turned on, Claude first. */
  programs(): ProviderId[];
  /** What is known of one program's limits; `fresh` = ask it now. */
  of(id: ProviderId, fresh: boolean): Promise<{ windows: ClaudeWindow[]; problem: string | null }>;
  models(): ModelOption[];
  now?: () => number;
}

const timeText = (at: string, now: number): string => {
  const d = new Date(at);
  const mins = Math.round((d.getTime() - now) / 60_000);
  if (mins <= 0) return "now";
  const hhmm = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return mins < 60 ? `in ${mins} min (${hhmm})` : mins < 24 * 60 ? `in ${Math.round(mins / 60)} h (${hhmm})` : `on ${d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })} ${hhmm}`;
};

/** Every limit of every program that is on, and what its models are good at. */
export async function planLimitsText({ programs, of, models, now = Date.now }: PlanLimitsDeps, fresh: boolean, only = ""): Promise<string> {
  const all_ = programs();
  const ids = only === "" ? all_ : all_.filter((id) => id === only.toLowerCase() || PROVIDERS[id].toLowerCase() === only.toLowerCase());
  if (ids.length === 0) return `No program “${only}” is turned on. These are: ${all_.map((id) => PROVIDERS[id]).join(", ")}.`;
  const late = new Promise<null>((r) => setTimeout(() => r(null), WAIT_MS).unref());
  const all = await Promise.all(ids.map((id) => Promise.race([of(id, fresh).catch((): null => null), late]).then((got) => (got === null && fresh ? of(id, false).catch(() => null) : got))));
  const shown = models().filter((m) => !m.hidden);
  const t = now();
  return ids
    .map((id, i) => {
      const got = all[i];
      const windows = (got?.windows ?? []).filter((w) => w.percent !== null);
      const head = windows.length === 0 ? `## ${PROVIDERS[id]}: ${got?.problem ?? "it doesn't say how much is used"}` : `## ${PROVIDERS[id]}${windows.some((w) => w.percent! >= FULL) ? ": used up, don't pick it" : ""}`;
      const lines = windows.map((w) => `- ${w.name}: ${Math.round(w.percent!)}% used${w.resetsAt === null ? "" : `, starts anew ${timeText(w.resetsAt, t)}`}`);
      const mine = shown.filter((m) => m.provider === id).slice(0, 8).map((m) => `- model ${m.id}${fitOf(m) === "" ? "" : `: good for ${fitOf(m)}`}`);
      return [head, ...lines, ...mine].join("\n");
    })
    .join("\n\n");
}

export function planLimitsTool(deps: PlanLimitsDeps): OwnTool {
  return {
    name: "plan_limits",
    always: true,
    about: "How much of each program's plan is used right now (Claude, Codex, Cursor, …): each limit in percent, when it starts anew, and what each model is good at. Call it before you start agents for big work, to pick programs that have room, and when the user asks about limits. It only looks.",
    takes: {},
    mayTake: { program: "Only this one: claude, codex, cursor, …; left out = all that are turned on", again: `"no" = what the app knows already, at once; else each program is asked now, which can take a few seconds` },
    run: async ({ program = "", again = "yes" }) => planLimitsText(deps, again !== "no", program.trim()),
  };
}
