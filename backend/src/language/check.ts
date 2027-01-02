import { existsSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import type { CheckerState, Problem } from "../../../shared/language.ts";
import { envProgram, readSmall } from "../preview/environment.ts";
import { isSecretPath } from "../tools/guards.ts";
import { filesOfAll } from "../workspace/files.ts";
import type { Pythons } from "../workspace/pythons.ts";
import { lintProblem, plainWhy } from "./answers.ts";
import { runFenced, type Where } from "./fenced.ts";
import type { Helpers } from "./helpers.ts";
import { Runner } from "./linter.ts";
import { oxFiles } from "./oxlint.ts";
import { ruffFiles, ruffProblem } from "./ruff.ts";
import { isPython, LINT_CONFIG, lintFolder, oxlintFor, pythonTools, typeScriptFor } from "./tools.ts";

const MOST = 2000;
const MOST_FOLDERS = 15;
const SLOW_MS = 5 * 60_000;
const ORDER = { error: 0, warning: 1, hint: 2 };

export interface Checked {
  problems: Problem[];
  more: number;
  checkers: CheckerState[];
}
interface Job {
  name: string;
  folder: string;
  run: () => Promise<Problem[]>;
}

/**
 * The project's own checks, over all of it: TypeScript for each project file, ESLint for each folder with rules, Ruff,
 * and the types of Python where the repo asks for that. With `files` only what has to do with these.
 */
export async function checkProject({ where, files, pythons, helpers, signal }: { where: Where; files: readonly string[] | null; pythons: Pick<Pythons, "pick">; helpers: Helpers; signal: AbortSignal }): Promise<Checked> {
  const { root } = where;
  const all = await filesOfAll(root);
  const jobs = [...typeJobs(where, all, files, signal), ...ruleJobs(where, all, files), ...(await oxJobs(where, files ?? all, helpers, signal)), ...(await pythonJobs(where, all, files, pythons, helpers, signal))];
  const problems: Problem[] = [];
  const checkers: CheckerState[] = [];
  const next = async (): Promise<void> => {
    for (let job = jobs.shift(); job && !signal.aborted; job = jobs.shift()) {
      try {
        problems.push(...(await job.run()));
        checkers.push({ name: job.name, folder: job.folder, state: "ok", why: null });
      } catch (err) {
        checkers.push({ name: job.name, folder: job.folder, state: "failed", why: plainWhy(err) });
      }
    }
  };
  await Promise.all([next(), next()]);
  // What git leaves out is made by a program.
  const ours = new Set(all);
  const seen = new Set<string>();
  const kept = problems.filter((p) => {
    const key = JSON.stringify([p.path, p.at, p.rule, p.text]);
    return ours.has(p.path) && !isSecretPath(p.path) && !seen.has(key) && seen.add(key);
  });
  kept.sort((a, b) => (a.path === b.path ? a.at[0] - b.at[0] || ORDER[a.level] - ORDER[b.level] : a.path < b.path ? -1 : 1));
  checkers.sort((a, b) => a.name.localeCompare(b.name) || a.folder.localeCompare(b.folder));
  // The errors stay when there are too many of all.
  const most = kept.length <= MOST ? kept : [...kept].sort((a, b) => ORDER[a.level] - ORDER[b.level]).slice(0, MOST).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.at[0] - b.at[0]));
  return { problems: most, more: kept.length - most.length, checkers };
}

const folderName = (root: string, at: string) => relative(root, at);

function typeJobs(where: Where, all: readonly string[], files: readonly string[] | null, signal: AbortSignal): Job[] {
  const { root } = where;
  const scripts = files?.filter((f) => /\.[cm]?[jt]sx?$/.test(f));
  if (scripts?.length === 0) return [];
  const configs = new Set<string>();
  const add = (file: string, depth: number) => {
    if (depth > 4 || configs.has(file) || !existsSync(file)) return;
    const said = readConfig(file);
    if (said?.references?.length && Array.isArray(said.files) && said.files.length === 0) {
      for (const { path } of said.references) add(/\.json$/.test(path) ? resolve(dirname(file), path) : resolve(dirname(file), path, "tsconfig.json"), depth + 1);
    } else configs.add(file);
  };
  for (const f of all) {
    if (basename(f) !== "tsconfig.json") continue;
    const folder = dirname(f) === "." ? "" : `${dirname(f)}/`;
    if (!scripts || scripts.some((s) => s.startsWith(folder))) add(join(root, f), 0);
  }
  return [...configs].slice(0, MOST_FOLDERS).map((file) => ({
    name: "TypeScript",
    folder: folderName(root, basename(file) === "tsconfig.json" ? dirname(file) : file),
    async run() {
      const ts = typeScriptFor(root, relative(root, file));
      if (ts === null) throw new Error("TypeScript is not installed in this folder. Install the project's packages, then check again.");
      const r = await runFenced(where, process.execPath, [join(ts.folder, "bin/tsc"), "--noEmit", "--incremental", "false", "--composite", "false", "--pretty", "false", "-p", file], { cwd: dirname(file), timeoutMs: SLOW_MS, signal });
      const found = typeProblems(r.stdout, (p) => relative(root, resolve(dirname(file), p)));
      if (r.code === null) throw new Error("It took too long.");
      if (r.code !== 0 && found.length === 0) throw new Error(r.stdout.trim() || r.stderr.trim());
      return found;
    },
  }));
}

/** `tsconfig.json` may have comments and commas too many. */
function readConfig(file: string): { files?: unknown; references?: { path: string }[] } | null {
  const text = readSmall(file).replace(/("(?:[^"\\]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, "$1").replace(/("(?:[^"\\]|\\.)*")|,(?=\s*[\]}])/g, "$1");
  try {
    return JSON.parse(text) as { files?: unknown; references?: { path: string }[] };
  } catch {
    return null;
  }
}

export function typeProblems(out: string, inRoot: (path: string) => string): Problem[] {
  const found: Problem[] = [];
  for (const line of out.split(/\r?\n/)) {
    const m = /^(.+?)\((\d+),(\d+)\): (error|warning) (TS\d+): (.*)$/.exec(line);
    if (m) {
      const [at, column] = [Number(m[2]), Number(m[3])];
      found.push({ path: inRoot(m[1]!), at: [at, column, at, column + 1], level: m[4] as "error" | "warning", from: "TypeScript", rule: m[5]!, link: null, text: m[6]!, fixable: false });
    } else if (/^\s+\S/.test(line) && found.length > 0) found.at(-1)!.text += `\n${line}`;
  }
  return found;
}

function ruleJobs(where: Where, all: readonly string[], files: readonly string[] | null): Job[] {
  const { root } = where;
  const by = new Map<string, string[] | null>();
  if (files) {
    for (const f of files) {
      const folder = existsSync(join(root, f)) ? lintFolder(root, f) : null;
      if (folder) by.set(folder, [...(by.get(folder) ?? []), join(root, f)]);
    }
  } else {
    const withRules = all.filter((f) => LINT_CONFIG.test(basename(f))).map(dirname);
    if (/"eslintConfig"\s*:/.test(readSmall(join(root, "package.json")))) withRules.push(".");
    for (const d of new Set(withRules)) by.set(join(root, d), null);
  }
  return [...by].slice(0, MOST_FOLDERS).map(([folder, some]) => ({
    name: "ESLint",
    folder: folderName(root, folder),
    async run() {
      if (lintFolder(root, relative(root, join(folder, "x.js"))) === null) throw new Error("ESLint is not installed in this folder. Install the project's packages, then check again.");
      // A process of its own, so that it can take as long as it needs while somebody types.
      const runner = new Runner(() => where);
      try {
        const { files: found, links } = await runner.ask({ do: "lintFiles", folder, files: some ?? ["."] }, SLOW_MS);
        return found.flatMap((f) => f.messages.map((m) => lintProblem(relative(root, f.path), m, links)));
      } finally {
        runner.stop();
      }
    },
  }));
}

/** Files without an ESLint: the project's own Oxlint, or the app's. */
async function oxJobs(where: Where, files: readonly string[], helpers: Helpers, signal: AbortSignal): Promise<Job[]> {
  const { root } = where;
  const byFolder = new Map<string, ReturnType<typeof oxlintFor>>();
  const groups = new Map<string, { ox: { own: string | null; config: string | null }; files: string[] }>();
  for (const f of files) {
    if (!/\.([cm]?[jt]sx?|vue|svelte|astro)$/.test(f) || /\.min\.js$/.test(f) || !existsSync(join(root, f))) continue;
    if (!byFolder.has(dirname(f))) byFolder.set(dirname(f), oxlintFor(root, f));
    const ox = byFolder.get(dirname(f));
    if (!ox) continue;
    const key = JSON.stringify(ox);
    if (!groups.has(key)) groups.set(key, { ox, files: [] });
    groups.get(key)!.files.push(f);
  }
  const ours = [...groups.values()].some((g) => g.ox.own === null) ? await helpers.oxlint.get() : null;
  return [...groups.values()].slice(0, MOST_FOLDERS).flatMap(({ ox, files: some }) => {
    const program = ox.own ?? ours;
    return program === null ? [] : [{ name: "Oxlint", folder: ox.config === null ? "" : folderName(root, dirname(ox.config)), run: () => oxFiles(where, { program, config: ox.config }, some, signal) }];
  });
}

async function pythonJobs(where: Where, all: readonly string[], files: readonly string[] | null, pythons: Pick<Pythons, "pick">, helpers: Helpers, signal: AbortSignal): Promise<Job[]> {
  const { root } = where;
  const meant = (files ?? all).filter((f) => isPython(f) && existsSync(join(root, f)));
  if (meant.length === 0) return [];
  // A repo of several services has an environment in each.
  const folders = new Set(all.filter((f) => ["pyproject.toml", "ruff.toml", ".ruff.toml", "pyrightconfig.json"].includes(basename(f))).map((f) => join(root, dirname(f))));
  if (folders.size === 0) folders.add(root);
  const jobs: Job[] = [];
  for (const folder of [...folders].slice(0, MOST_FOLDERS)) {
    const inner = meant.map((f) => join(root, f)).filter((f) => f.startsWith(`${folder}${sep}`) && ![...folders].some((o) => o.length > folder.length && o.startsWith(`${folder}${sep}`) && f.startsWith(`${o}${sep}`)));
    if (inner.length === 0) continue;
    const { ruff: ownRuff, strict, home } = pythonTools(pythons, root, folder);
    const ruff = ownRuff ?? (await helpers.ruff.get());
    if (ruff) jobs.push({ name: "Ruff", folder: folderName(root, folder), run: async () => (await ruffFiles(where, ruff, files ? inner : [folder], signal)).map((f) => ruffProblem(root, f)) });
    if (strict) {
      const own = home === null ? null : envProgram(home, "pyright");
      const helper = strict ? await helpers.pyright.get() : null;
      const [command, first] = own && existsSync(own) ? [own, []] : helper ? [process.execPath, [join(dirname(helper), "index.js")]] : [null, []];
      if (command) jobs.push({ name: "Python types", folder: folderName(root, folder), run: () => pythonTypes(where, command, [...first, "--outputjson", ...(home ? ["--pythonpath", envProgram(home, "python")] : []), ...(files ? inner : ["-p", folder])], folder, signal) });
    }
  }
  return jobs;
}

async function pythonTypes(where: Where, command: string, args: string[], cwd: string, signal: AbortSignal): Promise<Problem[]> {
  const r = await runFenced(where, command, args, { cwd, timeoutMs: SLOW_MS, signal });
  if (r.code === null) throw new Error("It took too long.");
  if (!r.stdout.trim().startsWith("{")) throw new Error(r.stderr || r.stdout);
  type Said = { generalDiagnostics: { file: string; severity: string; message: string; rule?: string; range?: { start: { line: number; character: number }; end: { line: number; character: number } } }[] };
  return (JSON.parse(r.stdout) as Said).generalDiagnostics.map((d) => ({ path: relative(where.root, d.file), at: d.range ? [d.range.start.line + 1, d.range.start.character + 1, d.range.end.line + 1, d.range.end.character + 1] : [1, 1, 1, 2], level: d.severity === "error" ? "error" : d.severity === "warning" ? "warning" : "hint", from: "Python", rule: d.rule ?? null, link: null, text: d.message, fixable: false }));
}
