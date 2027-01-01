import { lookupService } from "node:dns";
import { connect } from "node:net";
import { networkInterfaces } from "node:os";
import { type FoundServer, isNear } from "../../../shared/servers.ts";
import { exec } from "../lib/exec.ts";
import { isWindows } from "../lib/onWindows.ts";

const AT_ONCE = 128;
/** Somebody in the same house answers at once, or after waking up. */
const KNOCK_MS = 900;
const NAME_MS = 1_500;
/** Bigger networks are looked at only around this computer. */
const MOST_HOSTS = 1_022;
const MOST_NETS = 3;

export interface LanOptions {
  /** Other addresses than those of the networks here, for tests. */
  addresses?: () => string[];
  near?: (host: string) => boolean;
  keyscan?: string;
}
type Spot = { host: string; port: number };
export interface Seen extends Spot {
  /** What the ssh there says about itself. */
  says: string;
}

/** The computers in the networks this one is in, and which of them take ssh. */
export class Lan {
  private readonly o: Required<LanOptions>;
  constructor(o: LanOptions = {}) {
    this.o = { addresses: addressesHere, near: isNear, keyscan: isWindows() ? "ssh-keyscan" : "/usr/bin/ssh-keyscan", ...o };
  }

  /** An address that can change: given by the router at home or in the office. */
  near(host: string): boolean {
    return this.o.near(host);
  }

  /** Does ssh answer there? Null = no. */
  knock({ host, port }: Spot, ms = KNOCK_MS): Promise<Seen | null> {
    return new Promise((done) => {
      let says = "";
      const s = connect({ host, port });
      const end = () => {
        clearTimeout(timer);
        s.destroy();
        const line = says.split(/\r?\n/).find((l) => l.startsWith("SSH-"));
        done(line ? { host, port, says: line.slice(0, 200) } : null);
      };
      let timer = setTimeout(end, ms);
      s.once("connect", () => {
        clearTimeout(timer);
        timer = setTimeout(end, 2_000);
      });
      s.on("data", (d) => {
        says += d.toString("latin1");
        if (says.length > 4_000 || /^SSH-[^\n]*\n/m.test(says)) end();
      });
      s.once("error", end).once("close", end);
    });
  }

  /** All that take ssh at one of these ports, sorted by address. */
  async all(ports: readonly number[]): Promise<Seen[]> {
    const left = this.o.addresses().flatMap((host) => ports.map((port) => ({ host, port })));
    const found: Seen[] = [];
    await Promise.all(Array.from({ length: AT_ONCE }, async () => {
      for (let next = left.shift(); next; next = left.shift()) {
        const seen = await this.knock(next);
        if (seen) found.push(seen);
      }
    }));
    return found.sort((a, b) => a.host.localeCompare(b.host, "en", { numeric: true }) || a.port - b.port);
  }

  /** The keys they show, as "ssh-ed25519 AAAA…", by "host port". */
  async keys(spots: readonly Spot[]): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    await Promise.all([...new Set(spots.map((s) => s.port))].map(async (port) => {
      const hosts = spots.filter((s) => s.port === port).map((s) => s.host);
      const r = await exec(this.o.keyscan, ["-T", "4", "-p", String(port), "--", ...hosts], { timeoutMs: 20_000 }).catch(() => null);
      for (const line of (r?.stdout ?? "").split("\n")) {
        const m = /^\[?([^\s\],]+)\]?(?::\d+)?\S* ((?:ssh|ecdsa)\S+ \S+)/.exec(line);
        if (!m) continue;
        const at = `${m[1]} ${port}`;
        out.set(at, [...(out.get(at) ?? []), m[2]!]);
      }
    }));
    return out;
  }

  /** Where the server with this key is now. The key is proven again when it is signed in to. */
  async find(key: string, port: number): Promise<string | null> {
    const seen = await this.all([port]);
    const keys = await this.keys(seen);
    return seen.find((s) => keys.get(`${s.host} ${port}`)?.includes(key))?.host ?? null;
  }

  /** `known` = the servers that are saved, with the key they showed. */
  async look(known: readonly { id: string; host: string; port: number; key: string | null }[]): Promise<FoundServer[]> {
    const seen = await this.all([...new Set([22, ...known.filter((k) => this.near(k.host)).map((k) => k.port)])].slice(0, 5));
    const [keys, names] = await Promise.all([this.keys(seen), Promise.all(seen.map((s) => nameOf(s.host)))]);
    return seen.map((s, i) => {
      const its = keys.get(`${s.host} ${s.port}`) ?? [];
      const saved = known.find((k) => k.key !== null && its.includes(k.key)) ?? known.find((k) => k.key === null && k.host === s.host && k.port === s.port);
      return { host: s.host, port: s.port, name: names[i]!, system: systemOf(s.says), savedId: saved?.id ?? null };
    });
  }
}

/** "SSH-2.0-OpenSSH_9.6p1 Ubuntu-3ubuntu13" → "Ubuntu". Null = it does not say. */
export function systemOf(says: string): string | null {
  const known = ["Ubuntu", "Raspbian", "Debian", "FreeBSD", "Windows"].find((n) => says.toLowerCase().includes(n.toLowerCase()));
  if (known) return known === "Raspbian" ? "Raspberry Pi" : known;
  return /dropbear/i.test(says) ? "Router or small device" : null;
}

/** What the network calls it: "raspberrypi.local". */
const nameOf = (host: string): Promise<string | null> =>
  new Promise((done) => {
    const timer = setTimeout(() => done(null), NAME_MS);
    lookupService(host, 22, (err, name) => {
      clearTimeout(timer);
      done(err || name === host || name === "" ? null : name.replace(/\.$/, ""));
    });
  });

const toNumber = (ip: string) => ip.split(".").reduce((n, part) => n * 256 + Number(part), 0);
const toAddress = (n: number) => [24, 16, 8, 0].map((s) => Math.floor(n / 2 ** s) % 256).join(".");

/** Every other address of the networks at home or in the office. Not those of a VPN or of Docker. */
export function addressesOf(nets: readonly { name: string; address: string; netmask: string }[]): string[] {
  const own = new Set(nets.map((n) => n.address));
  const out = new Set<string>();
  const here = nets.filter((n) => isNear(n.address) && !/^(utun|tun|tap|wg|tailscale|docker|br-|bridge|veth|vmnet|vboxnet|vEthernet|ham)/i.test(n.name)).slice(0, MOST_NETS);
  for (const { address, netmask } of here) {
    const me = toNumber(address);
    let size = 2 ** 32 - toNumber(netmask);
    if (size < 4) continue;
    if (size - 2 > MOST_HOSTS) size = 256;
    const first = me - (me % size);
    for (let n = first + 1; n < first + size - 1; n++) {
      const a = toAddress(n);
      if (!own.has(a)) out.add(a);
    }
  }
  return [...out];
}
const addressesHere = () => addressesOf(Object.entries(networkInterfaces()).flatMap(([name, all]) => (all ?? []).filter((a) => a.family === "IPv4" && !a.internal).map((a) => ({ name, address: a.address, netmask: a.netmask }))));
