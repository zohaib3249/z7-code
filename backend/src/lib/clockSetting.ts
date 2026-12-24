import { execFileSync } from "node:child_process";

const read = (key: string): string | null => {
  try {
    return execFileSync("/usr/bin/defaults", ["read", "-g", key], { encoding: "utf8", timeout: 2000, stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null; // not set, or not a Mac
  }
};

/** Whether this computer shows 7:35 pm (true) or 19:35: what the user switched on, else what is usual in their region. */
export function twelveHours(get: (key: string) => string | null = read): boolean {
  if (get("AppleICUForce24HourTime") === "1") return false;
  if (get("AppleICUForce12HourTime") === "1") return true;
  const region = get("AppleLocale")?.split("@")[0]?.replaceAll("_", "-");
  try {
    return new Intl.DateTimeFormat(region, { hour: "numeric" }).resolvedOptions().hour12 === true;
  } catch {
    return false;
  }
}
