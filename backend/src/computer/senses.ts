import { readFileSync } from "node:fs";
import { statfs } from "node:fs/promises";
import { connect } from "node:net";
import { networkInterfaces } from "node:os";
import { exec } from "../lib/exec.ts";
import type { Power } from "../system/computer.ts";
import { system } from "../system/index.ts";

export type { Power };
export { readBattery, readLowPower, readWindowsPower, WINDOWS_POWER } from "../system/computer.ts";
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

const read = async (command: string, args: string[]): Promise<string | null> => {
  const r = await exec(command, args, { timeoutMs: LATE_MS, maxBytes: 256 * 1024 });
  return r.code === 0 ? r.stdout : null;
};

export const realSenses: Senses = {
  power: () => system.computer.power(read),
  pressure: () => system.computer.pressure(read),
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
