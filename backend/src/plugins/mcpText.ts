import { secretLine } from "../skills/files.ts";
import type { ToolServerFields, ToolValue } from "../tools/servers/types.ts";

// The ways tool servers (MCP) are written down elsewhere, turned into what the app keeps.

/** `known` = values stand in it that the user gave, so they may be used. "plain" = only those that can't be a key, like a path. Else only their names are taken. */
export function toFields(title: string, given: unknown, { root, about = "", known = true, env = process.env }: { root?: string; about?: string; known?: boolean | "plain"; env?: NodeJS.ProcessEnv } = {}): ToolServerFields | null {
  if (typeof given !== "object" || given === null) return null;
  const raw = given as Record<string, unknown>;
  const place = (text: string) => (root === undefined ? text : text.replaceAll("${CLAUDE_PLUGIN_ROOT}", root));
  const url = [raw.url, raw.serverUrl, raw.httpUrl].find((u): u is string => typeof u === "string");
  // Some write the program and its words as one list.
  const line = Array.isArray(raw.command) ? raw.command.map(String) : typeof raw.command === "string" ? [raw.command, ...(Array.isArray(raw.args) ? raw.args.map(String) : [])] : [];
  if (url === undefined && line.length === 0) return null;
  const program = url === undefined;
  const pairs = Object.entries((program ? (raw.env ?? raw.environment) : raw.headers) ?? {});
  return {
    name: nameOf(title),
    about: about.replace(/\s+/g, " ").trim().slice(0, 300),
    repos: null,
    agents: null,
    kind: program ? "program" : "address",
    command: program ? place(line[0]!) : "",
    args: program ? line.slice(1).map(place) : [],
    url: url ?? "",
    // Empty where it works already: it is not needed.
    values: pairs.filter(([, value]) => known !== "plain" || String(value) !== "").map(([name, value]) => valueOf(name, place(String(value)), known, env)),
  };
}

const LEFT_OPEN = /^$|^<.*>$|^\[.*\]$|^(your|my|insert|enter|add|replace|change)[-_ ]|_HERE$|^x{3,}$|\.\.\.$/i;

const PLAIN = /^(true|false|on|off|\d{1,6}|~?\/[^\s:@=?]*)$/i;
const SECRET_NAME = /key|token|secret|passw|auth|credential/i;

function valueOf(name: string, value: string, known: boolean | "plain", env: NodeJS.ProcessEnv): ToolValue {
  const open = { name, secret: true, value: null };
  const names = [...value.matchAll(/\$\{([A-Za-z_]\w*)(?::-([^}]*))?\}/g)];
  if (names.length > 0) return names.every(([, n, other]) => env[n!] || other) ? { name, secret: false, value } : open;
  const secret = SECRET_NAME.test(name) || secretLine(`${name}: ${value}`) !== null;
  if (known === "plain") return !secret && PLAIN.test(value) ? { name, secret, value } : open;
  if (!known || LEFT_OPEN.test(value.replace(/^Bearer\s+/i, ""))) return open;
  return { name, value, secret };
}

/** Without "plugin-" in front: that name is kept for the scripts of plugins. */
export const nameOf = (title: string): string => {
  const name = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^(?:[^a-z]+|plugin-(?=.))+|-+$/g, "").slice(0, 40);
  return name === "" ? "tool" : name;
};

/** The part of a settings file that names tool servers, in the shapes of the usual programs. */
export function serversIn(json: unknown): Record<string, unknown> {
  if (typeof json !== "object" || json === null || Array.isArray(json)) return {};
  const all = json as Record<string, unknown>;
  for (const key of ["mcpServers", "servers", "mcp_servers", "context_servers", "mcp"]) if (typeof all[key] === "object" && all[key] !== null) return serversIn(all[key]);
  if (isServer(all)) return { [hostOrPackage(all)]: all };
  return Object.fromEntries(Object.entries(all).filter(([, v]) => isServer(v)));
}
const isServer = (v: unknown): boolean => typeof v === "object" && v !== null && ["command", "url", "serverUrl", "httpUrl"].some((k) => k in v);

function hostOrPackage(raw: Record<string, unknown>): string {
  const url = URL.parse(String(raw.url ?? raw.serverUrl ?? raw.httpUrl ?? ""));
  if (url) return url.hostname.split(".").filter((p) => !["mcp", "www", "api", "com", "io", "dev", "app", "ai", "org", "net"].includes(p)).at(-1) ?? url.hostname;
  const words = (Array.isArray(raw.command) ? raw.command : [raw.command, ...(Array.isArray(raw.args) ? raw.args : [])]).map(String);
  const what = words.slice(1).find((w) => !w.startsWith("-") && w !== "run" && w !== "exec" && w !== "dlx") ?? words[0]!;
  const [last = what] = what.replace(/@[^/@]*$/, "").split("/").slice(-1);
  const short = last.replace(/^(mcp-)?server-|^mcp-|-mcp(-server)?$|-server$|\.[a-z]+$/g, "");
  return short || last;
}

const PROGRAMS = /^(npx|uvx|bunx|pnpm|docker|podman|node|python3?|uv|deno|bun)\s/;

/** Tool servers in what the user pasted: settings as JSON, `claude mcp add …`, the command itself, or an address. Null = it is none of these. */
export function pasted(text: string): Record<string, unknown> | null {
  const given = text.trim();
  if (/^[{"]/.test(given)) {
    for (const whole of [given, `{${given.replace(/,\s*$/, "")}}`]) {
      try {
        return serversIn(JSON.parse(whole));
      } catch {
        // perhaps only the inner part was copied
      }
    }
    return {};
  }
  const words = wordsOf(given);
  if (/^(claude|codex|gemini)\s+mcp\s+add(-json)?\s/.test(given)) return added(words.slice(3), words[2] === "add-json");
  if (PROGRAMS.test(given)) return serversIn({ command: words[0], args: words.slice(1) });
  return null;
}
export const atAddress = (url: string): Record<string, unknown> => serversIn({ url });

/** The same as fields of a form, for the user to look at. A value nobody gave is null. */
export function toolsIn(text: string): ToolServerFields[] {
  const given = text.trim();
  const own = () => {
    const [command, ...args] = wordsOf(given);
    return given.startsWith("/") ? serversIn({ command, args }) : /^https?:\/\/\S+$/.test(given) ? atAddress(given) : {};
  };
  return Object.entries(pasted(given) ?? own()).flatMap(([title, raw]) => toFields(title, raw) ?? []);
}

function added(words: readonly string[], json: boolean): Record<string, unknown> {
  const env: Record<string, string> = {};
  const headers: Record<string, string> = {};
  const rest: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (w === "--") {
      rest.push(...words.slice(i + 1));
      break;
    }
    // Behind its name and program everything belongs to the program.
    if (!w.startsWith("-") || rest.length > 1) rest.push(w);
    else if (w === "-e" || w === "--env") {
      const [k = "", ...v] = (words[++i] ?? "").split("=");
      env[k] = v.join("=");
    } else if (w === "-H" || w === "--header") {
      const [k = "", ...v] = (words[++i] ?? "").split(":");
      headers[k.trim()] = v.join(":").trim();
    } else if (!w.includes("=")) i += 1;
  }
  const [name = "", first = "", ...more] = rest;
  if (name === "" || first === "") return {};
  if (json) {
    try {
      return { [name]: JSON.parse(first) };
    } catch {
      return {};
    }
  }
  return { [name]: /^https?:/.test(first) ? { url: first, headers } : { command: first, args: more, env } };
}

/** Like a shell takes them apart, without running anything. */
function wordsOf(line: string): string[] {
  const joined = line.replace(/\\\r?\n/g, " ");
  return [...joined.matchAll(/(?:[^\s"']+|"(?:[^"\\]|\\.)*"|'[^']*')+/g)].map(([w]) => w.replace(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g, (_, a: string | undefined, b: string | undefined) => (a === undefined ? b! : a.replace(/\\(["\\$`])/g, "$1"))));
}
