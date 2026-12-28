import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { isSecretPath } from "./guards.ts";
import { certain, HIDDEN, masked } from "../servers/mask.ts";

// What an agent gets to see of passwords and keys when the user keeps them from it: nothing. The app reads the values of
// the repo's own secret files and takes them out of whatever comes back. The values stay in memory and are never written down.

/** A value, and the names it has. `sure` = nobody writes it by accident, so it goes wherever it stands. */
interface Known {
  value: string;
  names: string[];
  sure: boolean;
}

const NAMES_ONE = /pass|pwd|secret|token|api_?-?key|access_?-?key|private_?-?key|credential|auth|salt|signing|encrypt|webhook|dsn/i;
/** Says where or how, not what. */
const NOT_ONE = /_?(file|path|dir|name|host|port|user|username|url|uri|ttl|expiry|expires\w*|expiration|timeout|enabled|type|mode|algorithm|length|region|header)$/i;
const NO_VALUE = /^(null|none|true|false|yes|no|undefined|change-?me|todo|x+|\*+|\$\{?\w+\}?|<[^>]*>|\d{1,5})$/i;
const LEFT_OUT = new Set(["node_modules", ".git", ".venv", "venv", "dist", "build", "target", ".next", "site-packages", "vendor", "__pycache__"]);
const DEEP = 4;
const MOST_FOLDERS = 1_500;
const MOST_BYTES = 256 * 1024;
const LOOK_AGAIN_MS = 5_000;

/** Made on the spot by a person or a program, not a word that also stands elsewhere. */
const isSure = (v: string) => v.length >= 8 && (/\d/.test(v) || /[^\w]/.test(v) || (/[a-z]/.test(v) && /[A-Z]/.test(v)) || v.length >= 20) && !/^[\d.:]+$/.test(v) && !/^(localhost|postgres|password)\W?\d{0,5}$/i.test(v) && !/^[a-z]+:\/\/[^@]*$/i.test(v);
/** Long, and letters with digits: a key, whatever it is called. */
const looksMade = (v: string) => v.length >= 24 && /^[\w+/=.~-]+$/.test(v) && /\d/.test(v) && /[a-z]/i.test(v) && !/^\/|^\.{1,2}\/|\.\w{2,4}$/.test(v);

/** `NAME=value`, `name: "value"` and `"name": "value"`, one a line. */
export function secretsIn(text: string): Known[] {
  const found: { name: string; value: string }[] = [];
  for (const line of text.split("\n")) {
    const m = /^\s*(?:export\s+)?["']?([\w.-]+)["']?\s*[=:]\s*(.+?)\s*,?\s*$/.exec(line);
    if (!m) continue;
    const quoted = /^(["'`])(.*?)\1/.exec(m[2]!);
    const value = quoted ? quoted[2]! : m[2]!.replace(/\s+#.*$/, "");
    const name = m[1]!;
    const inside = /^[a-z][\w+.-]*:\/\/[^\s:/@]*:([^\s@]+)@/i.exec(value)?.[1];
    if (inside !== undefined) found.push({ name, value: inside }, ...(decoded(inside) === inside ? [] : [{ name, value: decoded(inside) }]));
    if (value.length >= 4 && !NO_VALUE.test(value) && ((NAMES_ONE.test(name) && !NOT_ONE.test(name)) || (looksMade(value) && !NOT_ONE.test(name)) || (/webhook|dsn/i.test(name) && value.length >= 20))) found.push({ name, value });
  }
  const by = new Map<string, Known>();
  for (const { name, value } of found) {
    const has = by.get(value);
    if (has) has.names.push(name);
    else by.set(value, { value, names: [name], sure: isSure(value) });
  }
  return [...by.values()];
}
function decoded(v: string): string {
  try {
    return decodeURIComponent(v);
  } catch {
    return v;
  }
}

const files = new Map<string, { key: string; known: Known[] }>();
function ofFile(path: string): Known[] {
  try {
    const s = statSync(path);
    if (!s.isFile() || s.size > MOST_BYTES) return [];
    const key = `${s.mtimeMs} ${s.size}`;
    const had = files.get(path);
    if (had?.key === key) return had.known;
    const known = secretsIn(readFileSync(path, "utf8"));
    files.set(path, { key, known });
    return known;
  } catch {
    return []; // gone, or not ours to read
  }
}

const lists = new Map<string, { at: number; paths: string[] }>();
/** Files with passwords in a folder, by their names. */
function secretFiles(root: string): string[] {
  const had = lists.get(root);
  if (had && Date.now() - had.at < LOOK_AGAIN_MS) return had.paths;
  const paths: string[] = [];
  let left = MOST_FOLDERS;
  let level = [root];
  for (let deep = 0; deep <= DEEP && level.length > 0; deep++) {
    const next: string[] = [];
    for (const folder of level) {
      if (left-- <= 0) break;
      try {
        for (const e of readdirSync(folder, { withFileTypes: true })) {
          const at = join(folder, e.name);
          if (e.isDirectory()) LEFT_OUT.has(e.name) || next.push(at);
          else if (isSecretPath(e.name)) paths.push(at);
        }
      } catch {
        // not there, or closed
      }
    }
    level = next;
  }
  lists.set(root, { at: Date.now(), paths });
  return paths;
}

/** Variables the app itself was started with, which every command of an agent also has. */
const ofEnv = (env: NodeJS.ProcessEnv): Known[] => secretsIn(Object.entries(env).filter(([, v]) => v !== undefined && !v.includes("\n")).map(([k, v]) => `${k}=${v}`).join("\n"));

/** Commands that write out settings or what a server keeps secret: there also what only looks like a password goes. */
const SHOWS_VALUES = /\b(printenv|kubectl|helm|docker|podman|aws|gcloud|vault|heroku|flyctl|vercel|terraform|security|doppler)\s|\bprintenv\b|(^|[;&|(\n'"]\s*)(env|set|export(\s+-p)?|declare\s+-\w*[px]\w*|typeset)\s*(['"]|$|[|;&)>\n])|os\.environ|process\.env/;

/** Takes out of a text what the user keeps from agents. */
export function hider(folders: readonly string[], env: NodeJS.ProcessEnv = process.env): (text: string, command?: string) => string {
  const known = [...ofEnv(env), ...[...new Set(folders)].flatMap(secretFiles).flatMap(ofFile)];
  const sure = [...new Set(known.filter((k) => k.sure).flatMap(({ value }) => [value, encodeURIComponent(value), Buffer.from(value).toString("base64").replace(/=+$/, ""), JSON.stringify(value).slice(1, -1)]))].sort((a, b) => b.length - a.length);
  const weak = known.filter((k) => !k.sure).map(({ value, names }) => new RegExp(`((?:\\b(?:${names.map(plain).join("|")})\\b["']?\\s*[=:]\\s*["']?)|:\\/\\/[^\\s:/@]*:)${plain(value)}(?![\\w-])`, "g"));
  return (text, command = "") => {
    let out = text;
    for (const v of sure) if (out.includes(v)) out = out.replaceAll(v, HIDDEN);
    for (const re of weak) out = out.replace(re, `$1${HIDDEN}`);
    return SHOWS_VALUES.test(command) ? masked(out) : certain(out);
  };
}
const plain = (text: string) => text.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");

/** The same with every text in what a tool gave back. Its shape stays. */
export function hiddenIn<T>(value: T, hide: (text: string) => string): T {
  if (typeof value === "string") return hide(value) as T;
  if (Array.isArray(value)) return value.map((v) => hiddenIn(v, hide)) as T;
  if (typeof value !== "object" || value === null) return value;
  // A picture is one long text too.
  if ("base64" in value || (value as { type?: unknown }).type === "base64") return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, hiddenIn(v, hide)])) as T;
}
