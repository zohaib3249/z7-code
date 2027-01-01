import { clock } from "../../../shared/clock.ts";
import { type ComputerView, gigabytes, SOON_MINUTES, type StayAwake, type UsePart } from "../../../shared/computer.ts";
import type { CopyRow } from "../../../shared/protocol.ts";

export const AWAKE: Record<StayAwake, string> = { work: "While agents work", always: "Always while the app runs", never: "Never" };

/** What it does right now. */
export function awakeText({ awake, battery, windows }: ComputerView, setting: StayAwake): string {
  if (awake.problem) return awake.problem;
  const why = awake.why ? `: ${awake.why.charAt(0).toLowerCase()}${awake.why.slice(1)}` : "";
  if (awake.on) return `Awake now${why || (setting === "work" ? ": the last work has just ended" : "")}`;
  if (setting === "never") return `Sleeps as set in ${windows ? "the power settings of Windows" : "System Settings"}, also in the middle of work`;
  if (battery && !battery.onPower && (setting === "always" || awake.why)) return "The battery is too low, so it may sleep";
  return "May sleep now: nothing is at work";
}

/** What keeping it awake can't do. Said where it is set. */
export const asleep = (lidToo: boolean, windows = false): string => `${lidToo ? "" : windows ? "Closing the lid may still put it to sleep, as set in the power settings of Windows. " : "Closing the lid still puts it to sleep, unless it is on power with a display connected. "}Nothing runs while it sleeps. Afterwards a planned message is still sent if it is less than a day late, and a missed automation runs once. The ${windows ? "computer" : "Mac"} also stays awake from ${SOON_MINUTES} minutes before something planned.`;

/** What working with the lid closed does now. */
export const lidText = ({ on, problem }: NonNullable<ComputerView["awake"]["lid"]>, windows = false): string =>
  problem ??
  (windows
    ? on ? "On: while it is kept awake, closing the lid does nothing. Afterwards the lid works as before" : "Off: closing the lid may stop everything. Switching this on makes the lid do nothing while the computer is kept awake"
    : on ? "On: it works on as long as it is kept awake, then it sleeps. Switching this off gives the permission back" : "Off: closing the lid stops everything. Switching this on asks for your Mac password once");
export const LID_CLOSED = "A Mac at work gets warm. Don’t put it in a bag until the work is done. While it works, Sleep in the Apple menu does nothing.";
export const LID_CLOSED_WINDOWS = "A laptop at work gets warm. Don’t put it in a bag until the work is done. To put it to sleep then, use Sleep in the Start menu.";

export function batteryText({ battery, fewer }: Pick<ComputerView, "battery" | "fewer">): string {
  if (!battery) return "";
  const now = `${battery.percent}% now, ${battery.onPower ? "on power" : "on battery"}${battery.lowPower ? " and saving power" : ""}`;
  return fewer ? `${now}. At most ${fewer.most} agents work at once until it has power` : now;
}

export function networkText({ network: { state, since, until } }: Pick<ComputerView, "network">): { text: string; bad: boolean } {
  if (state === "ok") return { text: "No problem known. It is checked when something can’t be reached", bad: false };
  const at = since === null ? "" : ` since ${clock(since)}`;
  const next = until === null ? "It is checked again every minute or less" : `It is tried again at ${clock(until)}`;
  if (state === "offline") return { text: `The internet can’t be reached${at}. ${next}. A VPN or the sign-in page of a Wi-Fi can also be the reason`, bad: true };
  return { text: `Claude can’t be reached${at}. ${next}`, bad: true };
}

export function memoryText(memory: NonNullable<ComputerView["memory"]>): { text: string; bad: boolean } {
  if (memory === "short") return { text: "Short. No further agents start until it is better; those at work go on. Closing other programs helps", bad: true };
  return { text: memory === "tight" ? "Well used. Agents work as usual" : "Enough", bad: false };
}

export function diskText({ free, level }: NonNullable<ComputerView["disk"]>): { text: string; bad: boolean } {
  const now = `${gigabytes(free)} free`;
  if (level === "full") return { text: `${now}. Agents make no new copies of repos and install nothing until there is more`, bad: true };
  return level === "low" ? { text: `${now}, and agents need room for copies of repos`, bad: true } : { text: now, bad: false };
}

/** Copies no agent needs now that take the most room. */
export const biggest = (copies: readonly CopyRow[], most = 3): CopyRow[] =>
  copies.filter((c) => !c.busy && (c.bytes ?? 0) > 0).sort((a, b) => b.bytes! - a.bytes!).slice(0, most);

// ---------- what is in use ----------

const PARTS: Record<Exclude<UsePart["kind"], "agent">, string> = { window: "The window", app: "The app behind it", asking: "Short questions of the app, like for a title", programs: "Previews and programs of chats", terminals: "Terminals" };
/** An agent has the name of its chat. */
export const partName = (kind: UsePart["kind"]): string => (kind === "agent" ? "An agent" : PARTS[kind]);
export const percentText = (n: number): string => (n > 0 && n < 1 ? "under 1%" : `${Math.round(n)}%`);
/** Both are measured a moment apart, so a part can be a little more than the whole. */
export const restOf = (whole: number, part: number): number => Math.max(0, whole - part);
