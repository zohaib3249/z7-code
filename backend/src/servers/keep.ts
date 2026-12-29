import { closeSync, globSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { SavedKey, SavedHost } from "../../../shared/servers.ts";

/** Names and settings that ssh has on this computer. Only looked at, never changed; of a key only its first line, to know that it is one. */

const words = (line: string) => [...line.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]!);

interface Part {
  names: string[];
  set: Map<string, string>;
}

/** Host blocks of the settings, with those of the files they bring in. */
function readParts(home: string, file: string, depth = 0): Part[] {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return [];
  }
  const parts: Part[] = [];
  let now: Part | null = { names: ["*"], set: new Map() };
  parts.push(now);
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const [name, ...rest] = words(line.replace(/^(\w+)\s*=\s*/, "$1 "));
    const key = name!.toLowerCase();
    if (key === "host") parts.push((now = { names: rest, set: new Map() }));
    // "Match" depends on more than the name.
    else if (key === "match") now = null;
    else if (key === "include" && depth < 4) {
      for (const pattern of rest) {
        const at = pattern.startsWith("~/") ? join(home, pattern.slice(2)) : pattern.startsWith("/") ? pattern : join(home, ".ssh", pattern);
        let files: string[] = [];
        try {
          files = globSync(at).sort();
        } catch {
          // a pattern nobody can read
        }
        for (const f of files) parts.push(...readParts(home, f, depth + 1));
      }
    } else if (now && !now.set.has(key)) now.set.set(key, rest.join(" "));
  }
  return parts;
}

const fits = (pattern: string, name: string) => new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*").replaceAll("?", ".")}$`, "i").test(name);

/** The servers the user has in the settings of ssh. */
export function savedHosts(home = homedir()): SavedHost[] {
  const parts = readParts(home, join(home, ".ssh/config"));
  const names = [...new Set(parts.flatMap((p) => p.names).filter((n) => !/[*?!]/.test(n)))];
  return names.slice(0, 300).map((name) => {
    const all = parts.filter((p) => p.names.some((n) => !n.startsWith("!") && fits(n, name)) && !p.names.some((n) => n.startsWith("!") && fits(n.slice(1), name)));
    // The first one that says something counts, as in ssh.
    const get = (key: string) => all.map((p) => p.set.get(key)).find((v) => v !== undefined) ?? null;
    const port = Number(get("port") ?? 22);
    const host = (get("hostname") ?? name).replaceAll("%h", name);
    const key = get("identityfile");
    return {
      name,
      host,
      port: Number.isInteger(port) && port > 0 && port < 65_536 ? port : 22,
      user: get("user") ?? "",
      key: key === null || /%[^d]/.test(key) ? null : key.replaceAll("%d", home),
      // Then only ssh itself knows the way.
      special: ["proxyjump", "proxycommand"].some((k) => !["none", null].includes(get(k)?.toLowerCase() ?? null)) || ["localcommand", "certificatefile", "pkcs11provider", "identityagent"].some((k) => get(k) !== null),
    };
  });
}

const isKey = (path: string): boolean => {
  let fd: number | null = null;
  try {
    if (statSync(path).size > 64_000) return false;
    fd = openSync(path, "r");
    const start = Buffer.alloc(48);
    readSync(fd, start, 0, 48, 0);
    return /^(-----BEGIN [A-Z ]*PRIVATE KEY-----|PuTTY-User-Key-File)/.test(start.toString("latin1"));
  } catch {
    return false;
  } finally {
    if (fd !== null) closeSync(fd);
  }
};

/** Keys the user has: in the folder of ssh, in its settings, and those that saved servers use. `used` = the servers of each, by path. */
export function savedKeys(used: ReadonlyMap<string, string[]>, home = homedir()): SavedKey[] {
  const folder = join(home, ".ssh");
  let files: string[] = [];
  try {
    files = readdirSync(folder, { withFileTypes: true }).filter((e) => e.isFile() || e.isSymbolicLink()).map((e) => e.name);
  } catch {
    // there is no such folder
  }
  const whole = (path: string) => path.replace(/^~(?=\/)/, home);
  const hosts = savedHosts(home);
  const all = new Set([...files.filter((f) => !/\.pub$|^known_hosts|^config|^authorized_keys/.test(f)).map((f) => join(folder, f)), ...hosts.flatMap((h) => (h.key ? [whole(h.key)] : [])), ...[...used.keys()].map(whole)]);
  const of = new Map<string, string[]>();
  for (const [path, names] of used) of.set(whole(path), [...(of.get(whole(path)) ?? []), ...names]);
  for (const h of hosts) if (h.key) of.set(whole(h.key), [...new Set([...(of.get(whole(h.key)) ?? []), h.name])]);
  return [...all]
    .filter(isKey)
    .map((path): SavedKey => {
      let about: string[] = [];
      try {
        about = readFileSync(`${path}.pub`, "utf8").trim().split(/\s+/);
      } catch {
        // many .pem files have none
      }
      return { path: path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path, name: basename(path), note: about.slice(2).join(" ") || null, used: of.get(path) ?? [] };
    })
    // What is used most is most likely the one.
    .sort((a, b) => b.used.length - a.used.length || a.name.localeCompare(b.name));
}
