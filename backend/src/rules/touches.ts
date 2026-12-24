import { thingOf, type Connection, type Neighbour } from "./repoMap.ts";
import type { Touch } from "./types.ts";

export interface ChangedFile {
  /** Below the repo. */
  path: string;
  patch: string;
}

interface Look {
  sure: RegExp | null;
  maybe: RegExp | null;
}

/** Says what of a change is also used by other repos, one line per repo and thing. */
export function touchesOf(neighbours: readonly Neighbour[], files: readonly ChangedFile[]): Touch[] {
  const changed = files.map((f) => ({ ...f, lines: changedLines(f.patch) }));
  const out: Touch[] = [];
  const looks = new Map<string, Look>();
  for (const { name, through } of neighbours) {
    for (const c of through) {
      let look = looks.get(c.id);
      if (!look) looks.set(c.id, (look = lookFor(c)));
      const found = find(c, look, changed);
      if (!found) continue;
      const what = thingOf(c.id);
      out.push({ repo: name, what, ...found, text: found.sure ? `${name} uses the ${what} too. Check it before you merge.` : `${name} may use what changed here: the ${what}.` });
    }
  }
  return out;
}

type Found = Pick<Touch, "path" | "line" | "sure">;
function find(c: Connection, { sure, maybe }: Look, files: readonly (ChangedFile & { lines: { n: number; text: string }[] })[]): Found | null {
  let unsure: Found | null = null;
  for (const { path, lines } of files) {
    // Docs talk about names all the time.
    if (/\.(md|txt|rst)$/i.test(path)) continue;
    for (const { n, text } of lines) {
      if (sure?.test(text)) return { path, line: n, sure: true };
      if (!unsure && maybe?.test(text)) unsure = { path, line: n, sure: false };
    }
    // The file that reads or writes it: a new column has no name we know. A deploy file only passes the name on.
    if (!unsure && lines.length > 0 && c.files.includes(path) && !/\.(ya?ml|json|toml)$/i.test(path)) unsure = { path, line: null, sure: false };
  }
  return unsure;
}

/** Changed words can be written as the whole name (`tweets-dev`, `tweets-${env}`) or in parts. */
function lookFor(c: Connection): Look {
  const kind = c.id.split(":")[0]!;
  const name = c.id.slice(kind.length + 1);
  const isTable = ["table", "postgres", "timescale", "mongo"].includes(kind);
  // An API or a package starts with the repo it belongs to.
  const own = ["api", "package", "config"].includes(kind) ? name.slice(name.indexOf("/") + 1) : name;
  const parts = own.split(".");
  const whole = isTable && parts.length > 2 ? [own, parts.slice(-2).join(".")] : [own];
  const maybe = [...(isTable && parts.length > 1 && !COMMON.has(parts.at(-1)!) ? [parts.at(-1)!] : []), ...(c.config ? [c.config] : [])];
  // Too short to mean anything on its own.
  const say = (names: string[]) => names.filter((n) => fixed(n).length >= 5);
  return { sure: anyOf(say(whole)), maybe: anyOf(say(maybe)) };
}

/** Table names that are also everyday words in code. */
const COMMON = new Set(["users", "events", "actions", "messages", "comments", "posts", "tasks", "sessions", "issues", "metadata", "status", "assets"]);
const fixed = (name: string) => name.replace(/\{[^}]*\}/g, "");

function anyOf(names: readonly string[]): RegExp | null {
  if (names.length === 0) return null;
  const one = (name: string) =>
    name
      .split(/(\{[^}]*\})/)
      .map((p) => (p.startsWith("{") ? String.raw`(?:\$?\{+[^{}]*\}+|<[^<>]*>|%s|\w+)` : p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
      .join("");
  return new RegExp(String.raw`(?<![\w-])(?:${names.map(one).join("|")})(?![\w-])`, "i");
}

/** Lines that were added or taken out, with their place in the new file. */
function changedLines(patch: string): { n: number; text: string }[] {
  const out: { n: number; text: string }[] = [];
  let n = 0;
  let inside = false;
  for (const line of patch.split("\n")) {
    const at = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(line);
    if (at) {
      n = Number(at[1]);
      inside = true;
    } else if (line.startsWith("diff --git ")) inside = false;
    else if (!inside) continue;
    else if (line.startsWith("+")) out.push({ n: n++, text: line.slice(1, 2000) });
    else if (line.startsWith("-")) out.push({ n: Math.max(n, 1), text: line.slice(1, 2000) });
    else if (line.startsWith(" ") || line === "") n += 1;
  }
  return out;
}
