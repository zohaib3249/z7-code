import type { ProgramRow } from "../../../shared/computer.ts";
import { clock } from "../../../shared/clock.ts";
import { sizeText } from "./artifacts.ts";
import { dayText } from "./day.ts";

export type Which = "app" | "background" | "all";
export const WHICH: Record<Which, string> = { app: "Apps", background: "Background services", all: "Everything" };

export const VOLUMES = { off: "Off", 10: "10%", 25: "25%", 50: "50%", 75: "75%", 100: "100%" } as const;
/** The step that is nearest to it. */
export const volumeName = (level: number): "10" | "25" | "50" | "75" | "100" => (["10", "25", "50", "75", "100"] as const).reduce((a, b) => (Math.abs(Number(b) - level) < Math.abs(Number(a) - level) ? b : a));

/** "1.2 GB of memory, 3% of the processor, port 3000" */
export function programText({ memory, cpu, ports, kind, since }: ProgramRow, now = new Date()): string {
  const at = ports.length === 0 ? "" : `, ${ports.length === 1 ? "port" : "ports"} ${ports.slice(0, 4).join(", ")}${ports.length > 4 ? ` and ${ports.length - 4} more` : ""}`;
  return `${sizeText(memory)} of memory${cpu >= 1 ? `, ${Math.round(cpu)}% of the processor` : ""}${at}${kind === "background" ? `, since ${dayText(since, now)} at ${clock(since)}` : ""}`;
}

/** A search looks at everything, whatever is picked. */
export function shownPrograms(rows: readonly ProgramRow[], which: Which, find: string): ProgramRow[] {
  const word = find.trim().toLowerCase();
  if (word !== "") return rows.filter((r) => r.name.toLowerCase().includes(word) || r.ports.some((p) => String(p).startsWith(word)));
  return rows.filter((r) => which === "all" || r.kind === which);
}
