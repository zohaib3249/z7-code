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
