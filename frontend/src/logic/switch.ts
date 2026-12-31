import type { SwitchAsk } from "../../../shared/auto.ts";
import { isMode, MODE_NAMES } from "../../../shared/modes.ts";

/** An agent by the name of its file, as the user reads it. */
export const agentTitle = (name: string): string => (name === "lead" ? "Team" : name.startsWith("ui-") ? `UI ${name.slice(3).replaceAll("-", " ")}` : `${name.slice(0, 1).toUpperCase()}${name.slice(1).replaceAll("-", " ")}`);
/** What an agent suggested to switch to. */
export const switchedTo = (agent: unknown, mode: unknown): string => [typeof agent === "string" ? agentTitle(agent) : "", isMode(mode) ? `${MODE_NAMES[mode]} mode` : ""].filter(Boolean).join(" in ");

/** What the card asks, and what its two buttons say. */
export function switchWords({ agent, mode, now }: Pick<SwitchAsk, "agent" | "mode" | "now">): { title: string; yes: string; no: string; after: (seconds: number) => string; late: string } {
  const to = [agent ?? "", mode === null ? "" : `${MODE_NAMES[mode]} mode`].filter(Boolean).join(" in ");
  return { title: `Switch to ${to}?`, yes: "Switch", no: "No, go on", after: (s) => (s > 0 ? `${now} goes on without switching in ${s} s` : `${now} goes on without switching`), late: `${now} went on without switching. You can still switch: it then goes on by itself.` };
}
