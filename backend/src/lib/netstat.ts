// `netstat -ano` of Windows: which process holds which TCP connection. Its column of states is in the language of Windows,
// so only the addresses and the process are read. A listener has no other side: port 0 there.

export interface Held {
  pid: number;
  /** As `lsof -Fn` writes it: "127.0.0.1:5400" for a listener, "127.0.0.1:52000->127.0.0.1:5400" for a connection. */
  name: string;
  /** The port it listens on. Null = a connection. */
  listens: number | null;
}

const portOf = (address: string): number => Number(/:(\d+)$/.exec(address)?.[1] ?? Number.NaN);

export function readNetstat(said: string): Held[] {
  const out: Held[] = [];
  for (const line of said.split(/\r?\n/)) {
    const words = line.trim().split(/\s+/);
    if (words[0] !== "TCP" || words.length < 4) continue;
    const [local, other] = [words[1]!, words[2]!];
    const pid = Number(words.at(-1));
    if (!Number.isInteger(pid) || pid <= 0 || !(portOf(local) > 0)) continue;
    const listens = portOf(other) === 0 ? portOf(local) : null;
    out.push({ pid, name: listens === null ? `${local}->${other}` : local, listens });
  }
  return out;
}

/** `tasklist /FO CSV /NH` of Windows: the program name of each process, like "postgres.exe". */
export function readTasklist(said: string): Map<number, string> {
  const out = new Map<number, string>();
  for (const m of said.matchAll(/^"([^"]*)","(\d+)"/gm)) out.set(Number(m[2]), m[1]!);
  return out;
}

/** The host and port of an address as netstat writes it: "0.0.0.0:5432", "[::1]:5173". */
export function hostPort(address: string): { host: string; port: number } {
  const m = /^(.*):(\d+)$/.exec(address);
  return { host: (m?.[1] ?? address).replace(/^\[|\]$/g, ""), port: Number(m?.[2] ?? Number.NaN) };
}

export type Runs = (program: string, args: string[]) => Promise<{ code: number | null; stdout: string }>;

/**
 * Windows: who holds which TCP port and connection, with the name of each program. What `lsof` tells on a Mac.
 * Empty when netstat could not be asked.
 */
export async function heldOnWindows(run: Runs, systemRoot = process.env.SystemRoot ?? "C:\\Windows"): Promise<{ held: Held[]; names: Map<number, string> }> {
  const at = (program: string) => `${systemRoot}\\System32\\${program}`;
  // Both IPv4 and IPv6 are "TCP" in its list.
  const [net, list] = await Promise.all([run(at("netstat.exe"), ["-ano"]).catch(() => null), run(at("tasklist.exe"), ["/FO", "CSV", "/NH"]).catch(() => null)]);
  return { held: readNetstat(net?.stdout ?? ""), names: readTasklist(list?.stdout ?? "") };
}

/** The ports these processes listen on, each once, with the name of its program without ".exe". */
export function listenersOf(held: readonly Held[], names: ReadonlyMap<number, string>, pids: readonly number[]): Map<number, string> {
  const mine = new Set(pids);
  const out = new Map<number, string>();
  for (const h of held) if (h.listens !== null && mine.has(h.pid) && !out.has(h.listens)) out.set(h.listens, (names.get(h.pid) ?? "").replace(/\.exe$/i, ""));
  return out;
}
