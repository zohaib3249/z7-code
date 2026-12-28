import type { ServerApp, ServerOverview, ServerPort, ServerProcess } from "../../../shared/servers.ts";
import { masked } from "./mask.ts";

/** How this user becomes the administrator there. `password` = sudo asks for one. */
export type Admin = "root" | "free" | "password" | "none";

/**
 * Goes over the standard input to `sh` and changes nothing. Each part begins with a mark nobody on the server can guess,
 * so no name or text there can pose as another part. `admin` = as found out the last time: asked each time, sudo would
 * fill the log of the server.
 */
export const script = (mark: string, admin: Admin | null): string => `exec 2>/dev/null
export LC_ALL=C PATH="$PATH:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/snap/bin"
R=\${Z7_ROOT:-}
part() { printf '\\n%s %s\\n' '${mark}' "$1"; }
has() { command -v "$1" >/dev/null; }
quick() { if has timeout; then timeout 8 "$@"; else "$@"; fi; }
A=${admin ?? ""}
if [ -z "$A" ]; then
  if [ "$(id -u)" = 0 ]; then A=root; elif ! has sudo; then A=none; elif sudo -n true; then A=free; else A=password; fi
fi
UP=; [ "$A" = free ] && UP="sudo -n"
part me; echo "$$ $A"
part os; cat "$R/etc/os-release"
part kernel; uname -sr; uname -n
part up; cat "$R/proc/uptime"
part load; cat "$R/proc/loadavg"; grep -c '^processor' "$R/proc/cpuinfo"
part cpu; head -n 1 "$R/proc/stat"; sleep 0.4; head -n 1 "$R/proc/stat"
part memory; cat "$R/proc/meminfo"
part disks; quick df -kP
part ps; ps -ewwo pid=,ppid=,user:32=,pcpu=,rss=,etimes=,cgroup:300=,args= || { echo short; ps -o pid,ppid,user,rss,args; }
part units; has systemctl && quick systemctl list-units --type=service --all --no-legend --plain --no-pager
part unitfiles; has systemctl && quick systemctl list-unit-files --type=service --no-legend --no-pager
part rc; has rc-status && rc-status -C -a
part rcboot; has rc-update && rc-update -C show
for D in docker podman; do
  has $D || continue
  # Podman can pose as docker.
  [ $D = podman ] && docker --version | grep -qi podman && continue
  C=$D
  if ! quick $C ps -q >/dev/null; then
    if [ -n "$UP" ] && quick $UP $C ps -q >/dev/null; then C="$UP $D"; else part "closed $D"; continue; fi
  fi
  part "containers $D"
  quick $C ps -a --no-trunc --format '{{.ID}}\t{{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}'
  part "restart $D"
  I=$(quick $C ps -aq); [ -n "$I" ] && quick $C inspect --format '{{.Id}} {{.HostConfig.RestartPolicy.Name}}' $I
done
# Asked when none runs, pm2 would start itself.
if [ -S "$HOME/.pm2/rpc.sock" ]; then
  P=$(command -v pm2 || ls "$HOME"/.nvm/versions/node/*/bin/pm2 | tail -n 1)
  part pm2; [ -n "$P" ] && PATH="$(dirname "$P"):$PATH" quick "$P" jlist
fi
part ports; if has ss; then echo ss; quick $UP ss -tulnp; else echo proc; for f in tcp tcp6 udp udp6; do echo "$f"; cat "$R/proc/net/$f"; done; fi
part end
`;

/** With what only this file needs of it: the whole id of a container, and the ports it opens on the server. */
type App = ServerApp & { key?: string; opens?: string[] };

const MOST_PROCESSES = 400;
const MOST_APPS = 1_000;
const UNIT = /^[A-Za-z0-9][A-Za-z0-9:_.@\\-]{0,249}$/;
const CONTAINER = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,250}$/;
const lines = (text: string | undefined) => (text ?? "").split("\n").filter((l) => l.trim() !== "");
const number = (text: string | undefined): number | null => {
  const n = Number(text);
  return text === undefined || text === "" || !Number.isFinite(n) || n < 0 ? null : n;
};
const short = (text: string, max = 300) => text.replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, max);

/** What takes the system or our way in with it. */
export function warningFor(name: string): string | null {
  const n = name.replace(/\.service$/, "");
  if (/^(sshd?|dropbear)(@.*)?$/.test(n)) return "This is how you get onto the server. Without it nobody can sign in over ssh any more, also not you.";
  if (/^(network|networking|NetworkManager|systemd-networkd|wpa_supplicant|dhcpcd|dhclient|netplan.*|wicked|ifup@.*|cloud-init.*|connman)$/.test(n)) return "It connects the server to the network. Without it the server may not be reached any more.";
  if (/^(tailscaled?|wg-quick@.*|openvpn.*|zerotier-one|cloudflared|amazon-ssm-agent|snap\.amazon-ssm-agent.*|strongswan.*)$/.test(n)) return "Your connection may go through it. Without it the server may not be reached any more.";
  if (/^(firewalld|ufw|nftables|iptables)$/.test(n)) return "It is the firewall. Without it ports may be open to everybody, or the way in may close.";
  if (/^(dbus|dbus-broker|systemd-.*|elogind|polkit)$/.test(n)) return "It is a part of the system that others need. The server may have to be started again.";
  if (/^(docker|containerd|podman)$/.test(n)) return "All containers of this server stop with it.";
  return null;
}
/** Every system has these; nobody looks for them. */
const PARTS = /^(systemd-|user@|user-runtime-dir@|getty|serial-getty|autovt|console-|container-getty|dbus|polkit|plymouth|initrd|dracut|rc-local|emergency|rescue|kmod|ldconfig|modprobe@|lvm2|dm-event|blk-availability|e2scrub|fstrim|apt-|dpkg-|man-db|motd-|grub|ua-|ubuntu-advantage|packagekit|snapd\.|apport|keyboard-setup|setvtrgb|finalrd|secureboot|multipathd|open-vm-tools|vgauth|udev|udisks2|upower|accounts-daemon|logrotate|sysstat|update-|unattended-upgrades|cloud-|pollinate|ec2-|import-state|selinux|nis-domainname|loadmodules|cpupower|iscsi|gpu-|thermald|debug-shell|quotaon|halt-|system-update)/;

/** Splits at the marks and reads each part by itself. What doesn't look as expected is left out. */
export function readOverview(output: string, mark: string): { overview: ServerOverview; admin: Admin } | null {
  const parts = new Map<string, string>();
  for (const piece of output.split(`\n${mark} `).slice(1)) {
    const at = piece.indexOf("\n");
    parts.set(piece.slice(0, at < 0 ? undefined : at).trim(), at < 0 ? "" : piece.slice(at + 1));
  }
  const [, own = "", admin = "none"] = /^(\d+) (root|free|password|none)\b/.exec(parts.get("me") ?? "") ?? [];
  if (own === "") return null;
  const notes: string[] = [];
  const read = <T>(work: () => T, without: T): T => {
    try {
      return work();
    } catch {
      return without;
    }
  };
  const processes = read(() => readProcesses(parts.get("ps") ?? "", Number(own)), []);
  const apps: App[] = read(() => [...readUnits(parts.get("units"), parts.get("unitfiles")), ...readRc(parts.get("rc"), parts.get("rcboot"))], []);
  for (const d of ["docker", "podman"]) {
    apps.push(...read(() => readContainers(parts.get(`containers ${d}`), parts.get(`restart ${d}`)), []));
    if (parts.has(`closed ${d}`)) notes.push(`Containers are not shown: your user may not use ${d === "docker" ? "Docker" : "Podman"} there. Ask for the group “${d}”, or sign in as an administrator.`);
  }
  apps.push(...read(() => readPm2(parts.get("pm2")), []));
  add(apps, processes);
  const ports = read(() => readPorts(parts.get("ports") ?? "", processes, apps), []);
  if (ports.some((p) => p.program === null)) notes.push("For some ports the program is not shown: only an administrator sees those of others.");
  if (!parts.has("end")) notes.push("The server stopped answering in the middle, so something may be missing here.");
  const [kernel = "", host = ""] = lines(parts.get("kernel")).map((l) => short(l, 200));
  const load = /^([\d.]+) ([\d.]+) ([\d.]+)/.exec(lines(parts.get("load"))[0] ?? "");
  const byUse = [...processes].sort((a, b) => (b.cpu ?? 0) - (a.cpu ?? 0) || (b.memory ?? 0) - (a.memory ?? 0));
  return {
    admin: admin as Admin,
    overview: {
      system: { name: osName(parts.get("os")), kernel: kernel || null, host: host || null, up: number(parts.get("up")?.trim().split(/\s+/)[0]) },
      cpus: number(lines(parts.get("load"))[1]?.trim()) || null,
      load: load ? [Number(load[1]), Number(load[2]), Number(load[3])] : null,
      cpu: read(() => readCpu(lines(parts.get("cpu"))), null),
      memory: read(() => readMemory(parts.get("memory") ?? ""), null),
      disks: read(() => readDisks(parts.get("disks")), []),
      apps: apps.slice(0, MOST_APPS).map(({ key: _, opens: __, ...a }) => a),
      // Those with the most memory too, though they rest now.
      processes: [...new Set([...byUse.slice(0, MOST_PROCESSES / 2), ...[...processes].sort((a, b) => (b.memory ?? 0) - (a.memory ?? 0)).slice(0, MOST_PROCESSES / 2)])],
      ports,
      notes,
    },
  };
}

const osName = (text: string | undefined): string | null => {
  const of = (key: string) => new RegExp(`^${key}=(?:"([^"\\n]*)"|'([^'\\n]*)'|(\\S*))$`, "m").exec(text ?? "")?.slice(1).find((v) => v !== undefined);
  const name = of("PRETTY_NAME") ?? [of("NAME"), of("VERSION")].filter(Boolean).join(" ");
  return short(name ?? "", 100) || null;
};
function readCpu(two: string[]): number | null {
  const [a, b] = two.map((l) => l.trim().split(/\s+/).slice(1, 9).map(Number));
  if (!a || !b || a.length < 5 || [...a, ...b].some((n) => !Number.isFinite(n))) return null;
  const sum = (v: number[]) => v.reduce((x, y) => x + y, 0);
  // Waiting for the disk is no work of the processor.
  const idle = b[3]! + b[4]! - a[3]! - a[4]!;
  const all = sum(b) - sum(a);
  return all <= 0 ? null : Math.max(0, Math.min(100, Math.round((1 - idle / all) * 100)));
}
function readMemory(text: string): ServerOverview["memory"] {
  const of = (key: string) => {
    const m = new RegExp(`^${key}:\\s+(\\d+) kB$`, "m").exec(text);
    return m ? Number(m[1]) * 1024 : null;
  };
  const total = of("MemTotal");
  if (!total) return null;
  const free = of("MemAvailable") ?? (of("MemFree") ?? 0) + (of("Buffers") ?? 0) + (of("Cached") ?? 0);
  const swap = of("SwapTotal") ?? 0;
  return { total, used: Math.max(0, total - free), swap, swapUsed: Math.max(0, swap - (of("SwapFree") ?? swap)) };
}
function readDisks(text: string | undefined): ServerOverview["disks"] {
  const seen = new Set<string>();
  return lines(text).slice(1).flatMap((l) => {
    const m = /^(.+?)\s+(\d+)\s+(\d+)\s+(-?\d+)\s+\d+%\s+(\/.*)$/.exec(l);
    if (!m) return [];
    const [, from = "", , used = "", free = "", at = ""] = m;
    const real = /^\/dev\/(?!loop)/.test(from) || /:\//.test(from) || at === "/" || /^[\w-]+\/[\w/-]+$/.test(from);
    // Boot parts say nothing; the same disk is often there several times.
    if (!real || /^\/(boot|snap|var\/lib\/(docker|containerd|kubelet)|run|dev|sys)(\/|$)/.test(at) || seen.has(from)) return [];
    seen.add(from);
    // As df counts: what is kept for root is no room.
    const size = (Number(used) + Math.max(0, Number(free))) * 1024;
    return size === 0 ? [] : [{ at: short(at, 200), size, used: Number(used) * 1024 }];
  });
}

type Process = ServerProcess & { parent: number; container: string | null };
function readProcesses(text: string, own: number): Process[] {
  const all = lines(text);
  const isShort = all[0]?.trim() === "short";
  const list = (isShort ? all.slice(2) : all).flatMap((l): Process[] => {
    const m = (isShort ? /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(.+)$/ : /^\s*(\d+)\s+(\d+)\s+(\S+)\s+([\d.]+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/).exec(l);
    if (!m) return [];
    const [pid, parent] = [Number(m[1]), Number(m[2])];
    const command = short(m[isShort ? 5 : 8]!, 1_000);
    // `[kworker/0:1]`: parts of the kernel, nobody can do anything with those.
    if (/^\[.*\]$/.test(command) || pid === 2) return [];
    const group = isShort ? "" : m[7]!;
    const unit = /\/([^/,]+)\.service(?![^,]*\.service)/.exec(group)?.[1];
    const container = /(?:docker|libpod|cri-containerd)[-/]([0-9a-f]{64})/.exec(group)?.[1] ?? null;
    return [{ pid, parent, user: short(m[3]!, 40), command: masked(command), name: nameOf(command), cpu: isShort ? null : Number(m[4]), memory: isShort ? kilo(m[4]!) : Number(m[5]) * 1024, seconds: isShort ? null : Number(m[6]), app: unit && UNIT.test(unit) && !/^user@/.test(unit) ? { kind: "service", id: `${unit}.service` } : null, container, fixed: pid === 1 }];
  });
  // Our own way in: this script, its shell, and what lets it in. What only belongs to looking is left out.
  const by = new Map(list.map((p) => [p.pid, p]));
  const mine = new Set<number>();
  for (let p = by.get(own); p && !mine.has(p.pid); p = by.get(p.parent)) mine.add(p.pid);
  const ours = (p: Process): boolean => p.pid === own || p.parent === own;
  return list.filter((p) => !ours(p)).map((p) => ({ ...p, fixed: p.fixed || mine.has(p.pid) }));
}
/** busybox writes 12m for megabytes. */
const kilo = (text: string): number | null => {
  const m = /^(\d+(?:\.\d+)?)([mg]?)$/.exec(text);
  return m ? Math.round(Number(m[1]) * 1024 * (m[2] === "g" ? 1024 * 1024 : m[2] === "m" ? 1024 : 1)) : null;
};
function nameOf(command: string): string {
  // `nginx: worker process`, `sshd: ann [priv]`
  const title = /^([\w.-]+):\s/.exec(command);
  if (title) return title[1]!;
  const [program = "", ...args] = command.split(/\s+/);
  const name = program.split("/").at(-1)!.replace(/^-/, "");
  const script = /^(node|python[\d.]*|ruby|perl|php|java|bun|deno|bash|sh)$/.test(name) ? args.find((a) => /^[^-].*\.(m?[jt]s|py|rb|pl|php|jar|sh)$|^[^-=]+\/[^-=]+$/.test(a)) : undefined;
  return script === undefined ? name : `${name} ${script.split("/").at(-1)}`;
}

function readUnits(units: string | undefined, files: string | undefined): ServerApp[] {
  const boot = new Map(lines(files).map((l) => l.trim().split(/\s+/)).map(([name = "", state = ""]) => [name, state]));
  const found = lines(units).flatMap((l): ServerApp[] => {
    // A failed one has a dot in front.
    const m = /^[●*✗○\s]*(\S+\.service)\s+(\S+)\s+(\S+)\s+(\S+)\s*(.*)$/.exec(l);
    if (!m || !UNIT.test(m[1]!)) return [];
    const [, id = "", load, active, sub = "", about = ""] = m;
    if (load === "not-found" || load === "masked") return [];
    return [unit(id, active === "active" ? "on" : active === "failed" ? "failed" : /^(activating|deactivating|reloading)$/.test(active!) ? "changing" : "off", sub, about, boot.get(id))];
  });
  // Installed, but not started since the server is up.
  const there = new Set(found.map((f) => f.id));
  for (const [id, state] of boot) if (!there.has(id) && id.endsWith(".service") && !id.endsWith("@.service") && UNIT.test(id) && /^(enabled|disabled)$/.test(state)) found.push(unit(id, "off", "dead", "", state));
  return found.sort((a, b) => a.name.localeCompare(b.name));
}
function unit(id: string, state: ServerApp["state"], words: string, about: string, file: string | undefined): ServerApp {
  const name = id.replace(/\.service$/, "");
  const boot = file === "enabled" || file === "enabled-runtime" ? true : file === "disabled" ? false : null;
  // One that did its work once and ended counts as active too.
  const once = words === "exited";
  return { kind: "service", id, name, about: short(about, 200), state: once ? "off" : state, words: once ? "ran once" : short(words, 40), boot, plain: state !== "failed" && (PARTS.test(name) || once || (state === "off" && boot !== true)), cpu: null, memory: null, warn: warningFor(name) };
}
/** Alpine has another program for services. */
function readRc(text: string | undefined, bootText: string | undefined): ServerApp[] {
  const boot = new Set(lines(bootText).flatMap((l) => (/^\s*(\S+)\s*\|\s*\S/.exec(l) ?? []).slice(1)));
  const found = new Map<string, ServerApp>();
  for (const l of lines(text)) {
    const m = /^\s+([\w.@-]+)\s+\[\s*(\w+)/.exec(l);
    if (!m || found.has(m[1]!)) continue;
    const [, name = "", word = ""] = m;
    const state = word === "started" ? "on" : word === "crashed" ? "failed" : /^(starting|stopping)$/.test(word) ? "changing" : "off";
    found.set(name, { ...unit(name, state, word, "", undefined), boot: boot.has(name), plain: /^(devfs|dmesg|mdev|hwdrivers|modules|sysfs|sysctl|bootmisc|hostname|hwclock|swap|syslog|urandom|seedrng|localmount|root|fsck|killprocs|mount-ro|savecache|procfs|cgroups|loadkmap|machine-id|networking)$/.test(name) });
  }
  return [...found.values()];
}
function readContainers(text: string | undefined, policies: string | undefined): App[] {
  const policy = new Map(lines(policies).map((l) => l.trim().split(/\s+/)).map(([id = "", p = ""]) => [id, p]));
  return lines(text).flatMap((l): App[] => {
    const [id = "", names = "", image = "", status = "", ports = ""] = l.split("\t");
    const name = names.split(",")[0]!;
    if (!/^[0-9a-f]{12,64}$/.test(id) || !CONTAINER.test(name)) return [];
    const state = /^(Up|running)/i.test(status) ? (/unhealthy/.test(status) ? "failed" : "on") : /^(Restarting|Removal)/i.test(status) ? "changing" : /^Exited \((?!0\))/.test(status) && !/^Exited \((137|143)\)/.test(status) ? "failed" : "off";
    const p = policy.get(id);
    return [{ kind: "container", id: name, name, about: short(image, 200), state, words: short(status, 80), boot: p === undefined ? null : /^(always|unless-stopped)$/.test(p), plain: false, cpu: null, memory: null, warn: null, key: id, opens: [...ports.matchAll(/:(\d+)->[\d-]+\/(tcp|udp)/g)].map((m) => `${m[2]} ${m[1]}`) }];
  });
}
/** Only these fields are taken: the rest has the variables of each app in it, passwords too. */
function readPm2(text: string | undefined): ServerApp[] {
  const from = text?.indexOf("[{") ?? -1;
  if (from < 0) return [];
  const all = JSON.parse(text!.slice(from, text!.lastIndexOf("]") + 1)) as { name?: unknown; pm_id?: unknown; pid?: unknown; monit?: { cpu?: unknown; memory?: unknown }; pm2_env?: { status?: unknown; pm_exec_path?: unknown; restart_time?: unknown } }[];
  return all.flatMap((a): ServerApp[] => {
    if (typeof a.pm_id !== "number" || !Number.isInteger(a.pm_id)) return [];
    const status = String(a.pm2_env?.status ?? "");
    const again = Number(a.pm2_env?.restart_time ?? 0);
    return [{ kind: "pm2", id: String(a.pm_id), name: short(String(a.name ?? a.pm_id), 100), about: short(String(a.pm2_env?.pm_exec_path ?? ""), 200), state: status === "online" ? "on" : status === "errored" ? "failed" : /ing$/.test(status) ? "changing" : "off", words: `${short(status, 20)}${again > 0 ? `, started again ${again} times` : ""}`, boot: null, plain: false, cpu: number(String(a.monit?.cpu ?? "")), memory: number(String(a.monit?.memory ?? "")), warn: null }];
  });
}
/** The processes of each app together. */
function add(apps: App[], processes: Process[]): void {
  const by = new Map(apps.map((a) => [`${a.kind} ${a.id}`, a]));
  const keyed = new Map(apps.map((a) => [a.key ?? "", a]));
  for (const p of processes) {
    const box = p.container === null ? undefined : keyed.get(p.container);
    if (box) p.app = { kind: box.kind, id: box.id };
    const app = box ?? (p.app && by.get(`${p.app.kind} ${p.app.id}`));
    if (!app) {
      p.app = null;
      continue;
    }
    if (p.cpu !== null) app.cpu = Math.round(((app.cpu ?? 0) + p.cpu) * 10) / 10;
    if (p.memory !== null) app.memory = (app.memory ?? 0) + p.memory;
  }
  for (const p of processes as Partial<Process>[]) {
    delete p.parent;
    delete p.container;
  }
}

/** Only on the server itself. */
const isLocal = (address: string): boolean => /^(127\.|::1$|::ffff:127\.|localhost$)/.test(address);
export function readPorts(text: string, processes: readonly ServerProcess[], apps: readonly App[]): ServerPort[] {
  const [how, ...all] = lines(text);
  const found = how?.trim() === "ss" ? fromSs(all) : fromProc(all);
  const by = new Map(processes.map((p) => [p.pid, p]));
  const out = new Map<string, ServerPort>();
  for (const f of found) {
    if (!Number.isInteger(f.port) || f.port < 1 || f.port > 65_535) continue;
    const p = f.pid === null ? undefined : by.get(f.pid);
    // Docker keeps the ports of its containers open itself, so the program there says nothing.
    const box = apps.find((a) => a.opens?.includes(`${f.proto} ${f.port}`));
    const next: ServerPort = { port: f.port, proto: f.proto, address: f.address, outside: !isLocal(f.address), program: f.program, pid: f.pid, app: box ? { kind: box.kind, id: box.id } : (p?.app ?? null) };
    // IPv4 and IPv6 of the same are one to the user; the more open one counts.
    const key = `${f.proto} ${f.port} ${f.pid ?? f.program ?? ""}`;
    const old = out.get(key);
    if (!old || (next.outside && !old.outside)) out.set(key, next);
  }
  return [...out.values()].sort((a, b) => a.port - b.port || a.proto.localeCompare(b.proto));
}
interface Heard {
  proto: "tcp" | "udp";
  address: string;
  port: number;
  program: string | null;
  pid: number | null;
}
function fromSs(all: string[]): Heard[] {
  return all.flatMap((l) => {
    const m = /^(tcp|udp)\s+(LISTEN|UNCONN)\s+\d+\s+\d+\s+(\S+):(\d+)\s+\S+\s*(.*)$/.exec(l.trim());
    if (!m) return [];
    const who = /users:\(\("((?:[^"\\]|\\.)*)",pid=(\d+)/.exec(m[5]!);
    const address = m[3]!.replace(/^\[(.*)\]$/, "$1").replace(/%[\w.-]+$/, "");
    return [{ proto: m[1] as "tcp" | "udp", address: address === "*" ? "0.0.0.0" : short(address, 60), port: Number(m[4]), program: who ? short(who[1]!, 60) : null, pid: who ? Number(who[2]) : null }];
  });
}
/** Without `ss`: what the kernel writes, in its own numbers. */
function fromProc(all: string[]): Heard[] {
  let proto: "tcp" | "udp" | null = null;
  return all.flatMap((l): Heard[] => {
    const head = /^(tcp|udp)6?$/.exec(l.trim());
    if (head) return (proto = head[1] as "tcp" | "udp"), [];
    const m = /^\s*\d+:\s+([0-9A-F]{8}|[0-9A-F]{32}):([0-9A-F]{4})\s+[0-9A-F]+:([0-9A-F]{4})\s+([0-9A-F]{2})\s/.exec(l);
    if (!m || proto === null || m[3] !== "0000" || m[4] !== (proto === "tcp" ? "0A" : "07")) return [];
    const words = m[1]!.match(/.{8}/g)!.map((w) => w.match(/../g)!.reverse().map((h) => Number.parseInt(h, 16)));
    const v4 = words.length === 1 ? words[0]! : /^0{16}0000FFFF/.test(m[1]!) ? words[3]! : null;
    const address = v4 ? v4.join(".") : words.flat().every((b) => b === 0) ? "::" : words.flat().every((b, i) => b === (i === 15 ? 1 : 0)) ? "::1" : words.flat().map((b) => b.toString(16).padStart(2, "0")).join("").match(/.{4}/g)!.map((h) => h.replace(/^0+(?=.)/, "")).join(":");
    return [{ proto, address, port: Number.parseInt(m[2]!, 16), program: null, pid: null }];
  });
}
