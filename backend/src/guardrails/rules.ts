import { fedByXargs, looks } from "./looks.ts";
import { homedir } from "node:os";
import { isAbsolute, matchesGlob, relative, resolve } from "node:path";
import type { Command, CommandLine } from "./shell.ts";

/** What a guardrail is asked about. */
export interface Action {
  tool: string;
  input: Record<string, unknown>;
  cwd: string;
  /** Main folders of the repo, where paths in a guardrail begin. `cwd` moves with every `cd`. */
  roots?: readonly string[];
  /** Set when it is a command. */
  line: CommandLine | null;
}

export interface Rule {
  /** As it is stored and shown for editing. */
  text: string;
  title: string;
  note: string | null;
  matches(action: Action): boolean;
  /** It stops every command or every file. */
  broad: boolean;
  /** What of it macOS can hold too, for what a script does inside (`lib/lock.ts`). */
  closes?: Closes;
}
export type Closes = { how: "change" | "open"; path: string } | { how: "run"; program: string };

/** `message` is for the user. */
export class RuleError extends Error {}

const HOW = 'Start with what it is about, for example "run terraform apply", "change migrations/old" or "open the folder private".';
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
export const MAX_RULE = 300;

/**
 * One guardrail in plain words. What can be written:
 * `run <command>`, `change <files>`, `open <files>`, `use <connected tool>`, and the ready ones
 * `delete folders`, `publish packages`, `change the database`, `install packages`, `open websites except <list>`.
 */
export function readRule(given: string): Rule {
  const text = oneLine(given);
  if (text === "") throw new RuleError(`Write what the guardrail is about. ${HOW}`);
  if (text.length > MAX_RULE) throw new RuleError(`Keep it under ${MAX_RULE} letters.`);
  const ready = READY.find((r) => r.text === text.toLowerCase());
  if (ready) return { ...ready, broad: false };
  const sites = /^open websites except\b\s*(.*)$/i.exec(text);
  if (sites) return websites(sites[1]!);
  const [, verb, rest] = /^(run|change|open|use) (.+)$/i.exec(text) ?? [];
  if (!verb || !rest) throw new RuleError(`This can't be read as a guardrail. ${HOW}`);
  switch (verb.toLowerCase()) {
    case "run":
      return command(rest);
    case "change":
      return files(rest, "change");
    case "open":
      return files(rest, "open");
    default:
      return connected(rest);
  }
}

// ---------- run ----------

function command(rest: string): Rule {
  const wanted = rest.replaceAll("`", "").split(" ").filter(Boolean);
  const [name, ...more] = wanted;
  if (!name) throw new RuleError("Write which command.");
  const any = wanted.every((w) => /^\*+$/.test(w));
  const names = more.filter((w) => !w.startsWith("-"));
  const options = more.filter((w) => w.startsWith("-"));
  return {
    text: `run ${wanted.join(" ")}`,
    title: any ? "Run any command" : `Run ${wanted.join(" ")}`,
    note: null,
    broad: any,
    ...(more.length === 0 && /^[\w.+-]+$/.test(name.split("/").at(-1)!) ? { closes: { how: "run" as const, program: name.split("/").at(-1)! } } : {}),
    matches: ({ line }) =>
      line?.commands.some((c) => {
        if (any) return true;
        if (!like(c.words[0]!, name.split("/").at(-1)!)) return false;
        const args = c.words.slice(1);
        const plain = args.filter((w) => !w.startsWith("-"));
        // In this order, with room in between: `git -C folder push` is a `git push` too.
        let at = 0;
        for (const w of names) {
          while (at < plain.length && !like(plain[at]!, w)) at += 1;
          if (at++ >= plain.length) return false;
        }
        return options.every((o) => args.some((a) => hasOption(a, o)));
      }) ?? false,
  };
}
const like = (word: string, wanted: string) => word === wanted || word.toLowerCase() === wanted.toLowerCase() || (wanted.includes("*") && new RegExp(`^${wanted.split("*").map(escape).join(".*")}$`, "i").test(word));
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** `-f` is also in `-rf`; `--force` is also `--force=x`. */
const hasOption = (given: string, wanted: string) => given === wanted || given.startsWith(`${wanted}=`) || (/^-[A-Za-z]$/.test(wanted) && /^-[A-Za-z]+$/.test(given) && given.includes(wanted[1]!));

// ---------- files ----------

export const pathOf = (given: string, cwd: string) => resolve(cwd, given.replace(/^~(?=\/|$)/, homedir()));

/** The paths a call names, and whether it may change them. */
export function pathsOf({ tool, input, cwd, line }: Action): { path: string; changes: boolean }[] {
  if (line) {
    // After `cd x` a name can mean both: what follows may be in other brackets.
    const from = [cwd];
    // `ls old | xargs rm`: what it changes stands in another part of the line.
    const fed = typeof input.command === "string" && fedByXargs(input.command) !== null;
    // `for f in old/*; do cat $f; done` only reads when all in it does.
    const loops = line.commands.every((c) => isLoop(c) || (looks(c) && !/^(sed|g?awk)$/.test(c.words[0]!)));
    return line.commands.flatMap((c) => {
      const found = from.flatMap((f) => named(c, f, !fed && (isLoop(c) ? loops : looks(c))));
      const to = c.words[0] === "cd" || c.words[0] === "pushd" ? c.words.slice(1).find((w) => !w.startsWith("-")) : undefined;
      if (to !== undefined && from.length < 5) from.push(pathOf(to, from.at(-1)!));
      return found;
    });
  }
  const changes = !["Read", "Grep", "Glob", "LSP", "NotebookRead"].includes(tool);
  const found = ["file_path", "notebook_path", "path"].flatMap((key) => (typeof input[key] === "string" && input[key] !== "" ? [{ path: pathOf(input[key], cwd), changes }] : []));
  if (tool === "Grep" && typeof input.glob === "string" && !input.glob.startsWith("!")) found.push({ path: pathOf(input.glob, found[0]?.path ?? cwd), changes });
  if (tool.startsWith("mcp__Artifacts__") && typeof input.files === "string") found.push(...input.files.split("\n").flatMap((f) => (f.trim() === "" ? [] : [{ path: pathOf(f.trim(), cwd), changes: false }])));
  return found;
}

const isLoop = (c: Command) => c.words[0] === "for" && c.words[2] === "in";

/** What it names. The files behind a `>` are known by themselves, so `cat a > b` only reads a. */
function named(c: Command, cwd: string, reads: boolean): { path: string; changes: boolean }[] {
  const words = c.words.slice(1).flatMap((w) => [w, ...(w.includes("=") ? [w.slice(w.indexOf("=") + 1)] : []), ...(reads ? [] : [...glued(w), ...inProgram(c.words[0]!, w)])]);
  return [...words.filter((w) => w !== "" && !w.startsWith("-") && !/^[a-z]+:\/\//i.test(w)).map((w) => ({ path: pathOf(w.replace(/^[^/]*:(?=.*\/)/, ""), cwd), changes: !reads })), ...c.reads.map((w) => ({ path: pathOf(w, cwd), changes: false })), ...c.writes.map((w) => ({ path: pathOf(w, cwd), changes: true }))];
}

/** `-ofile` and `-cfile`: where the name begins behind the letters can't be told. */
const glued = (word: string) => (/^-[A-Za-z]/.test(word) ? [2, 3, 4, 5].map((n) => word.slice(n)).filter((w) => w !== "") : []);

/** Files that sed and awk write to stand inside their program: `w old/a.sql`, `print > "old/a.sql"`. */
function inProgram(name: string, word: string): string[] {
  if (name === "sed") return [...word.matchAll(/w(?=\s*([^\n;}]+))/g)].map((m) => m[1]!.trim());
  return /^g?awk$/.test(name) ? [...word.matchAll(/"((?:[^"\\]|\\.)*)"/g)].flatMap((m) => [m[1]!, ...m[1]!.split(/[\s>|]+/)]) : [];
}

function files(rest: string, how: "change" | "open"): Rule {
  const given = rest
    .replaceAll("`", "")
    .replace(/^(the )?(files?|folders?) (in |under )?/i, "")
    .trim()
    .replace(/^\.\//, "")
    .replace(/(?<=.)\/+$/, "");
  if (given === "" || given.includes("\0")) throw new RuleError("Write which files, for example migrations/old or *.sql.");
  if (given.split("/").includes("..")) throw new RuleError('Write the path from the main folder of the repo, without "..".');
  const any = /^[*/]+$/.test(given);
  const pattern = given.toLowerCase();
  // `*.sql` means everywhere in the repo.
  const patterns = [pattern, `${pattern}/**`, ...(pattern.includes("/") ? [] : [`**/${pattern}`, `**/${pattern}/**`])];
  const fixed = pattern.split("/").slice(0, pattern.split("/").findIndex((p) => /[*?[{]/.test(p)) >>> 0).join("/");
  const elsewhere = isAbsolute(pattern) || pattern.startsWith("~");
  return {
    text: `${how} ${given}`,
    ...(any ? {} : { closes: { how, path: given } }),
title: `${how === "change" ? "Change" : "Open"} ${any ? "any file" : /[.*][^/]*$/.test(given) ? given : `files in ${given}`}`,
    note: null,
    broad: any,
    matches: (action) =>
      pathsOf(action).some(({ path, changes }) => {
        if (how === "change" && !changes) return false;
        if (any) return true;
        if (elsewhere) {
          const full = pathOf(given, "/").toLowerCase();
          return path.toLowerCase() === full || path.toLowerCase().startsWith(`${full}/`) || matchesGlob(path.toLowerCase(), full);
        }
        return [...new Set([action.cwd, ...(action.roots ?? [])])].some((root) => {
          const from = relative(root, path).toLowerCase();
          if (patterns.some((p) => matchesGlob(from, p))) return true;
          // Moving or deleting a folder above it touches it too.
          return changes && action.line !== null && fixed !== "" && !from.startsWith("..") && (from === "" ? action.line.commands.some((c) => ["rm", "mv"].includes(c.words[0]!)) : fixed.startsWith(`${from}/`));
        });
      }),
  };
}

// ---------- connected tools ----------

function connected(rest: string): Rule {
  const name = rest.replace(/^(the )?connected tool /i, "").trim();
  const any = /^\*+$/.test(name) || /^any connected tool$/i.test(rest);
  return {
    text: `use ${any ? "*" : name}`,
    title: any ? "Use any connected tool" : `Use ${name}`,
    note: "A tool that is connected to Claude",
    broad: false,
    matches: ({ tool }) => tool.startsWith("mcp__") && (any || tool.toLowerCase().replace(/[^a-z0-9]+/g, " ").includes(name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim())),
  };
}

// ---------- websites ----------

const HERE = new Set(["localhost", "127.0.0.1", "[::1]", "0.0.0.0"]);
export const isHere = (host: string) => HERE.has(host) || host.endsWith(".localhost");
export const FETCHERS = new Set(["curl", "wget", "http", "https", "xh", "open", "lynx", "w3m", "aria2c"]);

function websites(list: string): Rule {
  const allowed = list
    .split(/[\s,]+/)
    .filter((s) => s !== "" && s.toLowerCase() !== "and")
    .map((s) => {
      const host = hostOf(s.includes("://") ? s : `https://${s}`);
      if (host === null || (!host.includes(".") && !HERE.has(host))) throw new RuleError(`"${s}" is not the address of a website. Write it like github.com.`);
      return host.replace(/^www\./, "");
    });
  const known = [...new Set(allowed)];
  return {
    text: `open websites except ${known.join(", ")}`.trim(),
    title: "Open websites outside your list",
    note: known.length === 0 ? "No website is on it" : `On the list: ${known.join(", ")}`,
    broad: false,
    matches: ({ tool, input, line }) => {
      const urls = line ? line.commands.filter((c) => FETCHERS.has(c.words[0]!)).flatMap((c) => c.words.slice(1).flatMap(addressIn)) : tool === "WebFetch" ? [String(input.url ?? "")] : [];
      return urls.some((url) => {
        const host = hostOf(url);
        return host === null || !(isHere(host) || known.some((k) => host === k || host.endsWith(`.${k}`)));
      });
    },
  };
}
export function hostOf(url: string): string | null {
  try {
    return new URL(url.includes("://") ? url : `https://${url}`).hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}
/** `curl example.com/x` works without `https://`. A file name with a dot is not an address. */
export const addressIn = (word: string): string[] => {
  const url = /[a-z]+:\/\/\S+/i.exec(word)?.[0];
  if (url) return /^file:/i.test(url) ? [] : [url];
  return /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}(:\d+)?(\/\S*)?$/i.test(word) && !/\.(json|txt|html?|js|ts|css|csv|zip|gz|tar|md|png|jpe?g|svg|sh|ya?ml|xml|log|out|app|pdf)$/i.test(word) ? [word] : [];
};

// ---------- ready ones ----------

const has = (...programs: string[]) => (c: Command) => programs.includes(c.words[0]!);
const args = (c: Command) => c.words.slice(1).filter((w) => !w.startsWith("-"));
const short = (c: Command, letters: RegExp, ...long: string[]) => c.words.slice(1).some((w) => (/^-[A-Za-z]+$/.test(w) && letters.test(w)) || long.includes(w));
const onCommand = (test: (c: Command) => boolean) => (a: Action) => a.line?.commands.some(test) ?? false;

const PACKAGES = has("npm", "pnpm", "yarn", "bun");
const CHANGES_DATA = /\b(insert\s+into|update\s+\S+\s+set|delete\s+from|drop\s+\w+|alter\s+\w+|create\s+(or\s+replace\s+)?\w+|truncate|merge\s+into|grant\s+|revoke\s+|deleteMany|deleteOne|updateMany|updateOne|insertOne|insertMany|dropDatabase)\b/i;
/** For tools that take any text: whole statements only, so "create a page", "drop down" and "merge into main" are just words. In doubt it is one. */
const STATEMENTS = (() => {
  const name = String.raw`(?:"[^"]+"|\`[^\`]+\`|\[[^\]]+\]|[\w$@#{}<>:*-]+)(?:\s*\.\s*(?:"[^"]+"|\`[^\`]+\`|\[[^\]]+\]|[\w$@#{}<>:*-]+))*`;
  const extra = String.raw`(?:or\s+(?:replace|alter|refresh)|if\s+(?:not\s+)?exists|(?:definer|algorithm)\s*=\s*\S+|sql\s+security\s+\w+|unique|temp|temporary|global|local|unlogged|materialized|recursive|external|foreign|transient|volatile|secure|clustered|nonclustered|columnstore|fulltext|spatial|bitmap|virtual|concurrently|constraint|event|dynamic|streaming|live|managed|public|force|multiset|hybrid)`;
  const verb = String.raw`\b(?:create|drop|alter)\s+(?:${extra}\s+)*`;
  // "Create table of contents": these can't be names.
  const words = String.raw`(?!\s+(?:of|for|that|which|and|to|with|in|from|is|are)\s+(?!(?:as|add|drop|rename|set|alter|like|cascade|restrict)\b)\w)`;
  const the = String.raw`(?!(?:the|this|that|our|my|your|all|each|every)\s+\w)`;
  return [
    String.raw`${verb}(?:table|view|index|database|schema|sequence|function|procedure|trigger|extension|tablespace|aggregate|publication|subscription|catalog|warehouse|keyspace|dictionary|synonym|collection)\b${words}\s+\S`,
    // These are ordinary words too, so what follows has to fit.
    String.raw`${verb}(?:user|role|group|login|type|domain|policy|rule|server|stage|stream|task|pipe|share|volume|package|event|operator|cast|language|statistics|profile|macro|model)\s+(?:${extra}\s+)*${name}\s*(?:$|[;,(]|(?:with|password|identified|login|nologin|superuser|createdb|encrypted|valid|as|on|set|add|drop|rename|owner|reset|cascade|restrict|check|using|foreign|url|schedule|warehouse|returns)\b)`,
    String.raw`\balter\s+(?:default\s+privileges|(?:system|session)\s+(?:re)?set)\b|\bdrop\s+owned\s+by\b`,
    String.raw`\b(?:insert|replace)\s+(?:(?:ignore|overwrite|low_priority|delayed|or\s+\w+)\s+)*(?:into\s+)?(?:table\s+)?${name}\s*(?:as\s+\w+\s*)?(?:\(|(?:values|select|default|with|set|overriding|partition|output|exec|execute|format)\b)`,
    String.raw`\bupdate\s[^;]{0,2000}?\bset\s[^;=]{1,500}=`,
    String.raw`\bdelete\s+(?:\w+\s+)?from\s+(?:only\s+)?${the}${name}(?:\s+(?:as\s+)?\w+)?\s*(?:$|[;,)]|(?:where|using|returning|limit|order|join|inner|left|partition|output)\b)`,
    String.raw`\btruncate\s+(?:table\s+|only\s+)*${the}${name}\s*(?:$|[;,]|(?:cascade|restrict|restart|continue)\b)|\btruncate\s+table\s+\S`,
    String.raw`\bmerge\s[^;]{0,4000}?\bwhen\s+(?:not\s+)?matched\b`,
    String.raw`\bgrant\s+(?:all|select|insert|update|delete|truncate|references|trigger|usage|create|connect|temp|temporary|execute|alter|drop|index|ownership|modify|manage)\b[^;]{0,500}?\son\s[^;]{0,500}?\sto\s`,
    String.raw`\brevoke\s+(?:grant\s+option\s+for\s+)?(?:all|select|insert|update|delete|truncate|references|trigger|usage|create|connect|temp|temporary|execute|alter|drop|index|modify|manage)\b[^;]{0,500}?\son\s[^;]{0,500}?\sfrom\s`,
    String.raw`\b(?:grant|revoke)\s+(?:role\s+)?(?!(?:access|permissions?|rights)\b)${name}\s+(?:to|from)\s+(?:(?:user|role|group)\s+)?${the}${name}\s*(?:$|[;,]|with\b)`,
    String.raw`\b(?:(?:delete|update|insert)(?:Many|One)|replaceOne|bulkWrite|findOneAnd(?:Delete|Update|Replace)|findAndModify|drop(?:Database|Collection|Index|Indexes)|create(?:Index|Indexes|Collection)|renameCollection)\b|\bdb\.[\w.]+\.(?:drop|remove|insert|update|save)\s*\(`,
  ].map((s) => new RegExp(s, "i"));
})();
const isStatement = (text: string) => {
  // Without its remarks. Not one pattern for all: on a long text without an end that would take minutes.
  const plain = text.split("*/").map((part) => (part.includes("/*") ? part.slice(0, part.indexOf("/*")) : part)).join(" ").replace(/--[^\n]*/g, " ");
  return STATEMENTS.some((s) => s.test(plain) || s.test(text));
};
/** A connected tool with one of these in its name talks to a database. */
const DATABASE_TOOL = /sql|postgres|mongo|maria|redis|duckdb|clickhouse|snowflake|bigquery|databricks|supabase|database|oracle|redshift|athena|trino|presto|dynamo|cassandra|cockroach|prisma|planetscale|turso|neo4j|firestore|warehouse|(?<![a-z])(pg|bq|neon)(?![a-z])|db(?![a-z])/i;
const LOOKS_THERE = /^(get|list|read|show|describe|search|find|count|explain)(?![a-z])/i;
const CHANGES_THERE = /(?<![a-z])(insert|update|upsert|delete|remove|drop|create|alter|truncate|replace|rename|merge|write|restore|migrate|migration|migrations|import|set|del|flush|flushall|flushdb|grant|revoke)(?![a-z])/i;

/** Every text in what a tool is given, however deep. */
const textsIn = (value: unknown): string[] => (typeof value === "string" ? [value] : typeof value === "object" && value !== null ? Object.values(value).flatMap(textsIn) : []);
function changesData(tool: string, input: Record<string, unknown>): boolean {
  if (!tool.startsWith("mcp__") || OWN_TOOL.test(tool)) return false;
  const texts = textsIn(input);
  if (texts.some(isStatement)) return true;
  if (!DATABASE_TOOL.test(tool)) return false;
  // `deleteMany` and `delete-many` alike.
  const action = tool.split("__").slice(2).join("__").replace(/([a-z])([A-Z])/g, "$1-$2");
  return texts.some((t) => CHANGES_DATA.test(t)) || (!LOOKS_THERE.test(action) && CHANGES_THERE.test(action));
}
/** The app's own tools take plain text (a page, a plan, a note) and reach no database. The user can't give a tool these names. */
const OWN_TOOL = /^mcp__(user|Artifacts|Notes)__/;
const DATABASE_PROGRAMS = has("psql", "mysql", "mariadb", "sqlite3", "mongosh", "mongo", "redis-cli", "clickhouse-client", "duckdb", "sqlcmd", "databricks", "bq", "snowsql");
const MIGRATES = /^(db|database|migrations?|prisma|drizzle|typeorm|sequelize|knex|supabase)[:_-](migrate|push|reset|seed|drop|up|down|rollback|deploy|create|run|apply)|^(migrate|migration)([:_-].*)?$/i;

const READY: readonly Omit<Rule, "broad">[] = [
  {
    text: "delete folders",
    title: "Delete folders",
    note: "Single files are fine",
    matches: onCommand((c) => (has("rm")(c) && short(c, /[rR]/, "--recursive", "--dir")) || has("rmdir", "trash", "shred")(c) || (has("find")(c) && c.words.includes("-delete")) || (has("git")(c) && c.words.includes("clean") && short(c, /d/)) || (has("rsync")(c) && c.words.some((w) => w.startsWith("--delete")))),
  },
  {
    text: "publish packages",
    title: "Publish packages",
    note: null,
    matches: onCommand((c) => (has("npm", "pnpm", "yarn", "bun", "cargo", "uv", "poetry", "flit", "hatch", "lerna", "changeset")(c) && args(c).includes("publish")) || (has("gem")(c) && args(c)[0] === "push") || (has("twine")(c) && args(c)[0] === "upload") || (has("docker", "podman")(c) && args(c).includes("push")) || (has("gh")(c) && args(c)[0] === "release" && ["create", "upload", "edit"].includes(args(c)[1] ?? ""))),
  },
  {
    text: "change the database",
    title: "Database changes",
    note: null,
    matches: (a) =>
      (a.line?.commands.some((c) => {
        const words = c.words.slice(1);
        if (has("dropdb", "createdb", "pg_restore", "mongorestore", "flyway", "liquibase", "goose", "dbmate")(c)) return true;
        if (has("alembic")(c)) return ["upgrade", "downgrade"].includes(args(c)[0] ?? "");
        if (DATABASE_PROGRAMS(c)) return words.some((w) => CHANGES_DATA.test(w) || isStatement(w)) || short(c, /^-[a-z]*f$/, "--file") || c.reads.length > 0;
        if (has("git", "grep", "rg", "cat", "ls", "echo", "find", "head", "tail", "sed", "cd", "mkdir", "gh")(c)) return false;
        return words.some((w) => MIGRATES.test(w));
      }) ??
        false) ||
      changesData(a.tool, a.input),
  },
  {
    text: "install packages",
    title: "Install a package",
    note: null,
    matches: onCommand((c) => {
      const [first, second] = args(c);
      if (PACKAGES(c)) return ["add", "install", "i", "ci", "dlx", "upgrade", "update", "up"].includes(first ?? "") || (has("yarn")(c) && first === undefined && !c.words.some((w) => w === "--version" || w === "-v"));
      if (has("bunx", "uvx", "pipx")(c)) return true;
      if (/^pip[\d.]*$/.test(c.words[0]!)) return first === "install";
      if (/^python[\d.]*$/.test(c.words[0]!)) return c.words.includes("pip") && c.words.includes("install");
      if (has("uv")(c)) return first === "add" || ((first === "pip" || first === "tool") && second === "install");
      if (has("poetry", "cargo", "bundle")(c)) return first === "add" || (first === "install" && !has("bundle")(c));
      return has("brew", "gem", "go", "apt", "apt-get", "dnf", "yum", "apk", "port", "conda", "composer")(c) && ["install", "add", "get", "require"].includes(first ?? "");
    }),
  },
];
/** What can be picked without writing anything. */
export const READY_RULES: readonly string[] = READY.map((r) => r.text);
