import { readFileSync } from "node:fs";
import { statfs } from "node:fs/promises";
import { connect } from "node:net";
import { networkInterfaces } from "node:os";
import { exec } from "../lib/exec.ts";
import { powershellPath, psArgs, psList } from "../lib/powershell.ts";

export interface Power {
  percent: number;
  onPower: boolean;
  lowPower: boolean | null;
}
export interface Place {
  host: string;
  port: number;
}

/** What the app can find out about this computer. It only reads. Null = not known, and nothing may stop because of that. */
export interface Senses {
  power(): Promise<Power | null>;
  /** The system's own word for how short memory is: 1 normal, 2 tight, 4 short. */
  pressure(): Promise<number | null>;
  /** Free bytes on the disk of this folder. */
  free(folder: string): Promise<number | null>;
  /** The addresses this computer has in networks, as one text. Empty = in none. */
  addresses(): string | null;
  /** Does something answer there? Only a connection, nothing is said. */
  reach(place: Place): Promise<boolean>;
}

/** Longer than this and a program hangs. */
const LATE_MS = 5000;
const isMac = process.platform === "darwin";

const read = async (command: string, args: string[]): Promise<string | null> => {
  const r = await exec(command, args, { timeoutMs: LATE_MS, maxBytes: 256 * 1024 });
  return r.code === 0 ? r.stdout : null;
};

export const realSenses: Senses = {
  async power() {
    if (process.platform === "win32") return readWindowsPower(await read(powershellPath(), psArgs(WINDOWS_POWER)));
    if (!isMac) return null;
    const said = await read("/usr/bin/pmset", ["-g", "batt"]);
    const power = said === null ? null : readBattery(said);
    // On power it changes nothing.
    if (power === null || power.onPower) return power;
    return { ...power, lowPower: readLowPower((await read("/usr/bin/pmset", ["-g"])) ?? "") };
  },
  async pressure() {
    if (!isMac) return null;
    const n = Number((await read("/usr/sbin/sysctl", ["-n", "kern.memorystatus_vm_pressure_level"]))?.trim() || Number.NaN);
    return [1, 2, 4].includes(n) ? n : null;
  },
  async free(folder) {
    try {
      const s = await statfs(folder);
      const free = s.bavail * s.bsize;
      return s.blocks > 0 && Number.isFinite(free) ? free : null;
    } catch {
      return null;
    }
  },
  addresses() {
    try {
      return readAddresses(networkInterfaces());
    } catch {
      return null;
    }
  },
  reach: ({ host, port }) =>
    new Promise((resolve) => {
      const s = connect({ host, port });
      const over = (yes: boolean) => {
        clearTimeout(late);
        s.destroy();
        resolve(yes);
      };
      // Also a name that nobody looks up in time.
      const late = setTimeout(() => over(false), LATE_MS);
      s.once("connect", () => over(true)).on("error", () => over(false));
    }),
};

/** What `pmset -g batt` says. Null = no battery in it, or something else. */
export function readBattery(said: string): Power | null {
  const from = /drawing from '([^']+)'/.exec(said)?.[1];
  // A mouse or an uninterruptible power supply has another name.
  const percent = Number(/InternalBattery[^\n]*?\t(\d{1,3})%;/.exec(said)?.[1] ?? Number.NaN);
  if (from === undefined || !(percent >= 0 && percent <= 100) || /InternalBattery[^\n]*present: false/.test(said)) return null;
  if (from !== "AC Power" && from !== "Battery Power") return null;
  return { percent, onPower: from === "AC Power", lowPower: null };
}
/** The batteries Windows knows, and whether it saves power ("On", "Off" or "Disabled"). A desktop has no battery. */
export const WINDOWS_POWER = `$b = @(Get-CimInstance Win32_Battery | Select-Object EstimatedChargeRemaining, BatteryStatus)
$s = $null
try { $s = [string][Windows.System.Power.PowerManager, Windows.System.Power, ContentType = WindowsRuntime]::EnergySaverStatus } catch {}
ConvertTo-Json -Compress -InputObject @{ batteries = $b; saver = $s }`;
/** On power: 2 = on power, 3 = full, 6 to 9 = charging. 1, 4 and 5 are on battery. */
const ON_POWER = new Set([2, 3, 6, 7, 8, 9]);
/** What `WINDOWS_POWER` said. Null = no battery, or something else. */
export function readWindowsPower(said: string | null): Power | null {
  let v: { batteries?: unknown; saver?: unknown };
  try {
    v = JSON.parse(said ?? "") as typeof v;
  } catch {
    return null;
  }
  const all = psList<{ EstimatedChargeRemaining?: unknown; BatteryStatus?: unknown }>(JSON.stringify(v?.batteries ?? null)).filter((b) => typeof b.EstimatedChargeRemaining === "number" && b.EstimatedChargeRemaining >= 0 && b.EstimatedChargeRemaining <= 100);
  if (all.length === 0) return null;
  const percent = Math.round(all.reduce((n, b) => n + (b.EstimatedChargeRemaining as number), 0) / all.length);
  const onPower = all.some((b) => ON_POWER.has(b.BatteryStatus as number));
  return { percent, onPower, lowPower: onPower ? null : v.saver === "On" ? true : v.saver === "Off" || v.saver === "Disabled" ? false : null };
}
export function readLowPower(said: string): boolean | null {
  const n = /^\s*lowpowermode\s+([01])\s*$/m.exec(said)?.[1];
  return n === undefined ? null : n === "1";
}
/** Those a network gave. Every Mac has some of its own that lead nowhere. */
export function readAddresses(all: ReturnType<typeof networkInterfaces>): string {
  return Object.values(all)
    .flatMap((list) => list ?? [])
    .filter((a) => !a.internal && !/^(fe80:|169\.254\.)/i.test(a.address))
    .map((a) => a.address)
    .sort()
    .join(" ");
}

/** Where Claude is reached, from the environment Claude Code gets. Null = it can't be told. `other` = beside it, to tell what is gone. */
export function placesOf(env: NodeJS.ProcessEnv): { claude: Place | null; other: Place | null } {
  const at = (url: string | undefined): Place | null => {
    try {
      const u = new URL(/^[a-z]+:\/\//i.test(url ?? "") ? url! : `http://${url}`);
      return u.hostname === "" || !url ? null : { host: u.hostname.replace(/^\[|\]$/g, ""), port: Number(u.port) || (u.protocol === "https:" ? 443 : 80) };
    } catch {
      return null;
    }
  };
  // Amazon, Google and Microsoft have an address for each region.
  const elsewhere = ["CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"].some((k) => env[k] && env[k] !== "0" && env[k] !== "false");
  const own = env.ANTHROPIC_BASE_URL;
  const proxy = env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy || env.ALL_PROXY || env.all_proxy;
  if (proxy) return { claude: at(proxy), other: null };
  if (own) return { claude: at(own), other: null };
  return elsewhere ? { claude: null, other: null } : { claude: { host: "api.anthropic.com", port: 443 }, other: { host: "github.com", port: 443 } };
}
export const isHere = (p: Place | null): boolean => p !== null && /^(localhost|127\.|::1$)/i.test(p.host);

/** For trying things out: everything is read from a file, each time anew. What is not in it is not known. */
export function sensesFrom(file: string): Senses {
  const said = (): { power?: Power; pressure?: number; free?: number; addresses?: string; reach?: boolean | Record<string, boolean> } => {
    try {
      return JSON.parse(readFileSync(file, "utf8")) as ReturnType<typeof said>;
    } catch {
      return {};
    }
  };
  return {
    power: async () => said().power ?? null,
    pressure: async () => said().pressure ?? null,
    free: async () => said().free ?? null,
    addresses: () => said().addresses ?? null,
    reach: async ({ host }) => {
      const { reach = true } = said();
      return typeof reach === "boolean" ? reach : (reach[host] ?? true);
    },
  };
}
