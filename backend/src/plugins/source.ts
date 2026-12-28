import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, relative, resolve, sep } from "node:path";
import { AppError } from "../lib/errors.ts";
import { git } from "../git/git.ts";
import { isFolder, readText } from "../skills/files.ts";
import { readFrontMatter } from "../skills/frontMatter.ts";
import { tilde } from "../skills/places.ts";
import { BrokenManifest, NO_PROGRAMS, programsOf } from "./manifest.ts";
import { serversIn } from "./mcpText.ts";
import type { Programs } from "./types.ts";

// What lies in a folder or a repo that can be added: plugins as Claude Code knows them, single skills, tool servers.
// Nothing in there is run.

export interface Remote {
  url: string;
  /** Below its top. */
  path: string;
  /** A branch, a tag or a commit. */
  ref: string | null;
}
export interface Thing {
  key: string;
  kind: "plugin" | "skill" | "tool";
  title: string;
  about: string;
  version: string | null;
  /** Null = `remote` has to be fetched first. */
  dir: string | null;
  /** Links in it may lead anywhere below this. Left out = below `dir`. */
  root?: string;
  remote?: Remote;
  /** What the list it stands in says about it. */
  entry?: Json;
  /** Folders with a SKILL.md, below `dir`. "" = `dir` itself. */
  skills: string[];
  /** Files with a command, below `dir`. */
  commands: string[];
  servers: Record<string, unknown>;
  /** Files with an agent, below `dir`. */
  agents: string[];
  programs: Programs;
  left: string[];
  /** Why it can't be added. */
  broken: string | null;
}
/** Of a thing that has only skills or tools. */
export const NOTHING_ELSE = { commands: [], agents: [], programs: NO_PROGRAMS, left: [], broken: null };
type Json = Record<string, unknown>;

const SKILL_FILE = "SKILL.md";
const MANIFEST = ".claude-plugin/plugin.json";
/** Hidden folders where skills lie all the same. */
const HIDDEN = new Set([".claude", ".agents", ".code"]);
const NOT_LOOKED = new Set(["node_modules", "dist", "build", "test", "tests", "fixtures"]);
const MOST_SKILLS = 300;

export type Pointed = { kind: "folder"; path: string } | { kind: "repo"; remote: Remote; name: string };

/** What the user wrote, as a place. Null = neither a folder nor a repo. */
export function pointsAt(text: string): Pointed | null {
  const given = text
    .trim()
    // As it stands in the instructions of a plugin or skill.
    .replace(/^(\/plugin|claude\s+plugin)\s+marketplace\s+add\s+/, "")
    .replace(/^(npx|bunx)\s+(-y\s+|--yes\s+)?(skills|add-skill)(@\S+)?\s+(add\s+)?/, "")
    .split(/\s/)[0]!
    .replace(/[#?].*$/, "");
  if (/^(~|\/|~\/.*)/.test(given)) return { kind: "folder", path: resolve(given.replace(/^~(?=\/|$)/, homedir())) };
  const repo = (url: string, name: string, ref: string | null = null, path = ""): Pointed => ({ kind: "repo", remote: { url, path, ref }, name });
  const short = /^([\w-][\w.-]*)\/([\w-][\w.-]*)(?:\/(.+?))?\/?$/.exec(given);
  if (short && !given.includes(":") && !/^[\w-]+\.(com|org|io|dev|ai|net)$/.test(short[1]!)) return repo(`https://github.com/${short[1]}/${short[2]!.replace(/\.git$/, "")}.git`, short[2]!.replace(/\.git$/, ""), null, short[3] ?? "");
  const page = /^(?:https?:\/\/)?(?:www\.)?(github\.com|gitlab\.com|bitbucket\.org)\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/(?:-\/)?(?:tree|blob|src)\/([^/]+)(?:\/(.+?))?)?\/?$/.exec(given);
  if (page) return repo(`https://${page[1]}/${page[2]}/${page[3]}.git`, page[3]!, page[4] ?? null, (page[5] ?? "").replace(/\/?SKILL\.md$/, ""));
  if (/^(git@[\w.-]+:|ssh:\/\/|https:\/\/).+\.git$/.test(given)) return repo(given, basename(given, ".git"));
  return null;
}

/** A copy of the repo in a folder of its own, that the caller removes. */
export async function fetchRepo({ url, ref }: Remote, protocols = "https:ssh"): Promise<string> {
  const to = mkdtempSync(join(realpathSync(tmpdir()), "z7-look-"));
  const env = { GIT_ALLOW_PROTOCOL: protocols, GIT_LFS_SKIP_SMUDGE: "1", GIT_SSH_COMMAND: "ssh -oBatchMode=yes" };
  const failed = (why: string): never => {
    rmSync(to, { recursive: true, force: true });
    throw new AppError("conflict", why);
  };
  if (url.startsWith("-") || ref?.startsWith("-")) return failed("This is not the address of a repo.");
  await git(to, ["init", "-q"]);
  const got = await git(to, ["fetch", "-q", "--depth", "1", "--no-tags", "--", url, ref ?? "HEAD"], { env, timeoutMs: 180_000 });
  if (got.timedOut) return failed("Getting it took too long. Check your internet connection and try again.");
  if (got.code !== 0) {
    if (/resolve host|unable to access.*(timed out|connect)/i.test(got.stderr)) return failed("It can’t be reached. Check your internet connection and try again.");
    if (ref !== null && /couldn't find remote ref|not our ref/i.test(got.stderr)) return failed(`This repo has no “${ref}”. Check the address.`);
    return failed("There is no such repo, or you may not see it. Check the address. For a private one get it to this computer first, and give its folder here.");
  }
  if ((await git(to, ["checkout", "-q", "FETCH_HEAD"], { env, timeoutMs: 120_000 })).code !== 0) return failed("Its files could not be written. Check that there is room on the disk, and try again.");
  return to;
}

/** Everything in it that can be added. `name` = what to call it when it doesn't say. */
export function thingsIn(root: string, name: string): Thing[] {
  const list = jsonAt(root, ".claude-plugin/marketplace.json") ?? jsonAt(root, ".agents/plugins/marketplace.json");
  const entries = Array.isArray(list?.plugins) ? (list.plugins as Json[]) : [];
  const base = String((list?.metadata as Json | undefined)?.pluginRoot ?? "");
  const plugins = entries.flatMap((e) => fromList(root, base, e));
  if (entries.length === 0 && existsSync(join(root, MANIFEST))) plugins.push(pluginAt(root, { name }));
  const servers = plugins.length > 0 ? {} : { ...serversIn(jsonAt(root, ".mcp.json")), ...serversIn(jsonAt(root, "mcp.json")) };
  // In a long list of plugins nobody looks for one skill of one of them.
  const skills = plugins.length > 30 ? [] : skillsBelow(root);
  const seen = new Set<string>();
  return [
    ...plugins,
    ...skills.flatMap((at) => {
      const about = skillAbout(join(root, at));
      const title = at === "" ? (about?.name ?? name) : basename(at);
      if (!about || seen.has(title)) return [];
      seen.add(title);
      return [{ key: `skill:${title}`, kind: "skill" as const, title, about: about.description, version: null, dir: join(root, at), root, skills: [""], servers: {}, ...NOTHING_ELSE }];
    }),
    ...Object.entries(servers).map(([title, raw]) => ({ key: `tool:${title}`, kind: "tool" as const, title, about: "", version: null, dir: root, skills: [], servers: { [title]: raw }, ...NOTHING_ELSE })),
  ];
}

function fromList(root: string, base: string, entry: Json): Thing[] {
  if (typeof entry.name !== "string") return [];
  const { source } = entry;
  if (typeof source === "string") {
    const dir = inside(root, base === "" || source.startsWith("./") ? source : join(base, source));
    return dir === null || !isFolder(dir) ? [] : [{ ...pluginAt(dir, entry), root }];
  }
  const s = (source ?? {}) as Json;
  const url = typeof s.url === "string" ? (/^[\w.-]+\/[\w.-]+$/.test(s.url) ? `https://github.com/${s.url}.git` : s.url) : typeof s.repo === "string" ? `https://github.com/${s.repo}.git` : null;
  // Others are made by a program or come from a package store.
  if (url === null) return [];
  const remote = { url, path: String(s.path ?? ""), ref: typeof s.sha === "string" ? s.sha : typeof s.ref === "string" ? s.ref : null };
  return [{ key: `plugin:${entry.name}`, kind: "plugin", title: entry.name, about: String(entry.description ?? ""), version: textOr(entry.version), dir: null, remote, entry, skills: [], servers: {}, ...NOTHING_ELSE }];
}

/** `entry` = its line in a list of plugins, which may say more than the plugin does. */
export function pluginAt(dir: string, entry: Json): Thing {
  const said = jsonAt(dir, MANIFEST);
  const own = said ?? {};
  // Several plugins can share one folder; then the list says what belongs to which.
  const listed = entry.strict === false;
  const paths = (key: string, usual: string) => [...new Set([...(listed && entry[key] !== undefined ? [] : [usual]), ...[listed ? undefined : own[key], entry[key]].flat().filter((p): p is string => typeof p === "string")])].flatMap((p) => inside(dir, p) ?? []);
  const below = (path: string) => relative(realpathSync(dir), path);
  const skills = new Set<string>();
  for (const path of paths("skills", "skills")) {
    if (existsSync(join(path, SKILL_FILE))) skills.add(below(path));
    else for (const name of foldersIn(path)) if (existsSync(join(path, name, SKILL_FILE))) skills.add(below(join(path, name)));
  }
  if (skills.size === 0 && existsSync(join(dir, SKILL_FILE))) skills.add("");
  const pages = (key: string) => [...new Set(paths(key, key).flatMap((path) => (isFolder(path) ? [path, ...foldersIn(path).map((f) => join(path, f))].flatMap((f) => readdirSync(f).filter((n) => n.endsWith(".md") && n !== "README.md").map((n) => below(join(f, n)))) : path.endsWith(".md") && existsSync(path) ? [below(path)] : [])))].sort();
  const servers = [".mcp.json", own.mcpServers, entry.mcpServers].reduce<Record<string, unknown>>((all, from) => ({ ...all, ...serversIn(typeof from === "string" ? jsonAt(dir, from) : from) }), {});
  const title = String(entry.name ?? own.name ?? basename(dir));
  const thing: Thing = { key: `plugin:${title}`, kind: "plugin", title, about: String(own.description ?? entry.description ?? ""), version: textOr(own.version) ?? textOr(entry.version), dir, skills: [...skills].sort(), commands: pages("commands"), servers, agents: pages("agents"), programs: NO_PROGRAMS, left: [], broken: null };
  if (said === null && existsSync(join(dir, MANIFEST))) return { ...thing, broken: `Its file ${MANIFEST} can’t be read: a comma, quote or bracket is missing or too much.` };
  try {
    // Named twice, the usual file is still one.
    const hooks = [...new Set([...(existsSync(join(dir, "hooks/hooks.json")) && !listed ? ["hooks/hooks.json"] : []), ...[listed ? undefined : own.hooks, entry.hooks].flat().filter((h) => h !== undefined).map((h) => (typeof h === "string" ? h.replace(/^\.\//, "") : h))])];
    return { ...thing, ...programsOf(dir, own.z7, hooks.map((h) => (typeof h === "string" ? jsonAt(dir, h) : h))) };
  } catch (err) {
    if (!(err instanceof BrokenManifest)) throw err;
    return { ...thing, broken: `Its file ${MANIFEST} has a mistake. ${err.message}` };
  }
}

/** The first lines of a skill. Null = it can't be used. */
export function skillAbout(folder: string): { name: string | null; description: string } | null {
  try {
    const { values } = readFrontMatter(readText(join(folder, SKILL_FILE)) ?? "");
    const [name, description] = [values.get("name"), values.get("description")];
    return typeof description === "string" && description !== "" ? { name: typeof name === "string" && name !== "" ? name : null, description } : null;
  } catch {
    return null;
  }
}

function skillsBelow(root: string): string[] {
  const out: string[] = [];
  const next: { at: string; deep: number }[] = [{ at: "", deep: 0 }];
  for (let i = 0; i < next.length && out.length < MOST_SKILLS; i++) {
    const { at, deep } = next[i]!;
    if (existsSync(join(root, at, SKILL_FILE))) {
      out.push(at);
      continue;
    }
    if (deep < 6) for (const name of foldersIn(join(root, at))) if (!NOT_LOOKED.has(name)) next.push({ at: join(at, name), deep: deep + 1 });
  }
  return out.sort();
}

/** Links are left out: they could go in a circle. */
function foldersIn(path: string): string[] {
  try {
    return readdirSync(path).filter((n) => (!n.startsWith(".") || HIDDEN.has(n)) && lstatSync(join(path, n)).isDirectory()).sort();
  } catch {
    return [];
  }
}

/** Where `path` really is; null when that is not in `root`. */
export function inside(root: string, path: string): string | null {
  try {
    const top = realpathSync(root);
    const real = realpathSync(join(top, path));
    return real === top || real.startsWith(top + sep) ? real : null;
  } catch {
    return null;
  }
}

function jsonAt(root: string, path: string): Json | null {
  const at = inside(root, path);
  try {
    if (at === null || !statSync(at).isFile() || statSync(at).size > 5_000_000) return null;
    const json: unknown = JSON.parse(readFileSync(at, "utf8"));
    return typeof json === "object" && json !== null && !Array.isArray(json) ? (json as Json) : null;
  } catch {
    return null;
  }
}
const textOr = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v.slice(0, 40) : null);

/** How the user knows it. */
export const placeText = (p: Pointed): string => (p.kind === "folder" ? tilde(p.path) : `${p.remote.url.replace(/^https:\/\//, "").replace(/\.git$/, "")}${p.remote.path === "" ? "" : `/${p.remote.path}`}`);
