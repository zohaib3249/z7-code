// This computer itself: keeping it awake, its battery, memory and disk, and what the user calls it. Only reads, and
// starts nothing but the program that keeps it awake (computer/awake.ts starts what `stayAwake` names).
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { powershellPath, psArgs, psList } from "../lib/powershell.ts";
import type { SystemId } from "./types.ts";

export interface Power {
  percent: number;
  onPower: boolean;
  lowPower: boolean | null;
}
/** Runs a program and gives what it wrote. Null = it failed. */
export type Read = (command: string, args: string[]) => Promise<string | null>;
/** A file's text, and the names in a folder. Null / empty = not there. */
export interface Files {
  read(path: string): string | null;
  list(folder: string): string[];
}
export type Command = [command: string, args: string[]];

export interface ComputerSide {
  /** What the user calls this computer: "This Mac", "This computer". */
  readonly called: string;
  /** The same inside a sentence: "this Mac". */
  readonly calledLower: string;
  /** The program that keeps this computer awake until process `pid` ends; `display` = the screen too. Null = this system has none. */
  stayAwake(display: boolean, pid: number): Command | null;
  /** Said when keeping it awake failed several times in a row. */
  readonly awakeFailed: string;
  /** Said when the system did not let the app keep it working with the lid closed. */
  readonly lidFailed: string;
  /** Said when the app can't keep it working with the lid closed on this system. */
  readonly noLid: string;
  /** The battery. Null = none, or it can't be told. */
  power(read: Read, files?: Files): Promise<Power | null>;
  /** The system's own word for how short memory is: 1 normal, 2 tight, 4 short. Null = it can't be told. */
  pressure(read: Read, files?: Files): Promise<number | null>;
  /** Bytes of memory in use as the system counts it. Null = take what is not free. */
  memoryUsed(read: Read): Promise<number | null>;
  /** The program that adds up what is in `folder`, in KB, without the folder `skip` in it. Null = there is none: count file by file. */
  diskUse(folder: string, skip: string | null): Command | null;
}

const realFiles: Files = {
  read(path) {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return null;
    }
  },
  list(folder) {
    try {
      return readdirSync(folder);
    } catch {
      return [];
    }
  },
};

/** Windows' own switch: it holds while the thread that set it lives. So PowerShell sets it and then waits for our process to end, or to be ended. */
export const awakeScript = (display: boolean, pid: number): string => {
  // ES_CONTINUOUS | ES_SYSTEM_REQUIRED, and ES_DISPLAY_REQUIRED for the screen. As a plain number: 0x80000000 would be negative there.
  const flags = (0x80000000 | 0x1 | (display ? 0x2 : 0)) >>> 0;
  return `Add-Type -Namespace Z7 -Name Awake -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint flags);'
if ([Z7.Awake]::SetThreadExecutionState(${flags}) -eq 0) { exit 1 }
Wait-Process -Id ${pid}`;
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
export function readLowPower(said: string): boolean | null {
  const n = /^\s*lowpowermode\s+([01])\s*$/m.exec(said)?.[1];
  return n === undefined ? null : n === "1";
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

/** One folder of /sys/class/power_supply on Linux: what is in its files. */
export interface Supply {
  type: string;
  /** Batteries: "Charging", "Discharging", "Full", "Not charging". */
  status?: string;
  capacity?: string;
  /** A power cable: "1" when it gives power. */
  online?: string;
}
/** What Linux says about its batteries and cables. `profile` = /sys/firmware/acpi/platform_profile ("low-power" saves power). Null = no battery. */
export function readLinuxPower(supplies: readonly Supply[], profile: string | null): Power | null {
  const batteries = supplies.filter((s) => s.type.trim() === "Battery" && /^\d{1,3}$/.test(s.capacity?.trim() ?? "") && Number(s.capacity) <= 100);
  if (batteries.length === 0) return null;
  const percent = Math.round(batteries.reduce((n, b) => n + Number(b.capacity), 0) / batteries.length);
  const cable = supplies.some((s) => s.type.trim() !== "Battery" && s.online?.trim() === "1");
  const onPower = cable || batteries.some((b) => /^(Charging|Full|Not charging)$/.test(b.status?.trim() ?? ""));
  const p = profile?.trim();
  return { percent, onPower, lowPower: onPower || !p ? null : p === "low-power" };
}
/** /proc/pressure/memory of Linux: the share of the last 10 seconds that programs waited for memory. Null = not understood. */
export function readLinuxPressure(said: string): number | null {
  const of = (kind: string) => Number(new RegExp(`^${kind} avg10=([\\d.]+)`, "m").exec(said)?.[1] ?? Number.NaN);
  const [some, full] = [of("some"), of("full")];
  if (!Number.isFinite(some)) return null;
  // All programs at once waited a tenth of the time: it is short. Some did: it is tight.
  return Number.isFinite(full) && full >= 10 ? 4 : some >= 10 ? 2 : 1;
}

/** Bytes in use, as the Activity Monitor counts: what the system can take back at once is not. Null = not understood. */
export function readMemory(said: string): number | null {
  const size = Number(/page size of (\d+) bytes/.exec(said)?.[1]);
  const pages = (name: string) => Number(new RegExp(`^${name}:\\s+(\\d+)`, "m").exec(said)?.[1]);
  const used = (pages("Anonymous pages") - pages("Pages purgeable") + pages("Pages wired down") + pages("Pages occupied by compressor")) * size;
  return Number.isFinite(used) && used > 0 ? used : null;
}

const SUPPLIES = "/sys/class/power_supply";

export function makeComputer(id: SystemId): ComputerSide {
  const mac = id === "mac";
  const called = mac ? "This Mac" : "This computer";
  const sides: Record<SystemId, Omit<ComputerSide, "called" | "calledLower" | "noLid">> = {
    mac: {
      stayAwake: (display, pid) => ["/usr/bin/caffeinate", [display ? "-di" : "-i", "-w", String(pid)]],
      awakeFailed: "This Mac can’t be kept awake right now. It is tried again in a few minutes. Until then turn off sleep in System Settings if you need it awake.",
      lidFailed: "This doesn’t work right now, so closing the lid puts the Mac to sleep. Switch it off and on again to give the permission anew.",
      async power(read) {
        const said = await read("/usr/bin/pmset", ["-g", "batt"]);
        const power = said === null ? null : readBattery(said);
        // On power it changes nothing.
        if (power === null || power.onPower) return power;
        return { ...power, lowPower: readLowPower((await read("/usr/bin/pmset", ["-g"])) ?? "") };
      },
      async pressure(read) {
        const n = Number((await read("/usr/sbin/sysctl", ["-n", "kern.memorystatus_vm_pressure_level"]))?.trim() || Number.NaN);
        return [1, 2, 4].includes(n) ? n : null;
      },
      memoryUsed: async (read) => readMemory((await read("/usr/bin/vm_stat", [])) ?? ""),
      diskUse: (folder, skip) => ["/usr/bin/du", ["-sk", ...(skip === null ? [] : ["-I", skip]), folder]],
    },
    windows: {
      stayAwake: (display, pid) => [powershellPath(), psArgs(awakeScript(display, pid))],
      awakeFailed: "This computer can’t be kept awake right now. It is tried again in a few minutes. Until then turn off sleep in the power settings of Windows if you need it awake.",
      lidFailed: "Windows did not let the app change what closing the lid does, so closing it puts this computer to sleep. The setting may be managed for you. Set it yourself: Control Panel, Power Options, “Choose what closing the lid does”.",
      power: async (read) => readWindowsPower(await read(powershellPath(), psArgs(WINDOWS_POWER))),
      // Windows has no such word.
      pressure: async () => null,
      memoryUsed: async () => null,
      // No `du` there.
      diskUse: () => null,
    },
    linux: {
      // The system's own way: nothing sleeps while it runs, and `tail` ends with our process, however that ends.
      stayAwake: (display, pid) => ["systemd-inhibit", [`--what=${display ? "sleep:idle" : "sleep"}`, "--who=Z7 Code", "--why=Agents are working", "--mode=block", "tail", `--pid=${pid}`, "-f", "/dev/null"]],
      awakeFailed: "This computer can’t be kept awake right now. It is tried again in a few minutes. Until then turn off automatic suspend in the power settings of your system if you need it awake.",
      lidFailed: "Linux did not let the app change what closing the lid does, so closing it puts this computer to sleep. Choose what closing the lid does in the power settings of your system.",
      async power(_read, files = realFiles) {
        const supplies = files.list(SUPPLIES).map((name) => {
          const at = (file: string) => files.read(join(SUPPLIES, name, file)) ?? undefined;
          return { type: at("type") ?? "", status: at("status"), capacity: at("capacity"), online: at("online") } as Supply;
        });
        return readLinuxPower(supplies, files.read("/sys/firmware/acpi/platform_profile"));
      },
      pressure: async (_read, files = realFiles) => readLinuxPressure(files.read("/proc/pressure/memory") ?? ""),
      // Node counts what Linux can take back as free already.
      memoryUsed: async () => null,
      diskUse: (folder, skip) => ["du", ["-sk", ...(skip === null ? [] : [`--exclude=${skip}`]), folder]],
    },
  };
  return {
    called,
    calledLower: mac ? "this Mac" : "this computer",
    noLid: mac || id === "windows" ? `${called} can’t be kept at work with the lid closed right now. Keep the lid open.` : "Working on with the lid closed isn’t possible on Linux yet. Keep the lid open, or choose what closing the lid does in the power settings of your system.",
    ...sides[id],
  };
}
