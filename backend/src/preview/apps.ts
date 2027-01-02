import { existsSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import type { PreviewCommand } from "../../../shared/work.ts";
import { APP_FILE, guessAll, portIn, repoAbove, showsPage, wordsOf } from "./command.ts";
import { hasLaunch, type LaunchProgram, type LeftOut, readLaunch, readTask, startTasks } from "./launch.ts";

// All that can be started in a folder: also in repos inside it and in folders git leaves out.

/** One program, ready to be started but for its port and its Python. */
export interface Part {
  name: string;
  /** From the top folder. */
  folder: string;
  cwd: string;
  /** `{port}` stands where the port goes, unless the words say one themselves. */
  words: string[];
  kind: "python" | "node" | "other";
  python: string | null;
  env: Record<string, string>;
  envFile: string | null;
  page: boolean;
  /** The highest one is the page that is shown first. */
  score: number;
  port: number | null;
}
export interface Plan {
  id: string;
  kind: "app" | "launch" | "all";
  name: string;
  command: PreviewCommand;
  parts: Part[];
  step: string | null;
  /** Where the step is written down, and the folder it is for. */
  stepIn: { file: string; workspace: string; names: string[] } | null;
  /** Of "All apps": what is not in it. */
  without: Without[];
}
export interface Without {
  name: string;
  /** Left out because its packages were never installed, not because it stands beside. */
  bare: boolean;
}
export interface Found {
  plans: Plan[];
  hasPage: boolean;
  leftOut: LeftOut[];
}

const DEPTH = 3;
const MAX_FOLDERS = 3000;
const SKIP = new Set(["node_modules", "dist", "build", "vendor", "venv", "__pycache__", "site-packages", "test", "tests", "fixtures", "__tests__", "coverage", "htmlcov", "media", "migrations", "target", "Pods", "archive", "archived"]);
/** Not started with "All apps": they stand beside the project. */
const BESIDE = /(^|\/)(e2e|examples?|docs?|demo|playground|scratch|sandbox|tools?|scripts?|storybook)([-_/]|$)/i;

/** The files an app is known by, and folders with a launch file. */
function walk(root: string): { files: string[]; launches: string[] } {
  const files: string[] = [];
  const launches: string[] = [];
  let left = MAX_FOLDERS;
  let row = [""];
  for (let depth = 0; depth <= DEPTH && row.length > 0; depth++) {
    const next: string[] = [];
    for (const folder of row) {
      if (left-- <= 0) return { files, launches };
      let entries;
      try {
        entries = readdirSync(join(root, folder), { withFileTypes: true });
      } catch {
        continue;
      }
      if (hasLaunch(join(root, folder))) launches.push(folder);
      for (const e of entries) {
        const path = folder === "" ? e.name : `${folder}/${e.name}`;
        if (e.isDirectory()) {
          if (!e.name.startsWith(".") && !SKIP.has(e.name)) next.push(path);
        } else if (e.name !== "index.html" && (APP_FILE.test(path) || path.endsWith("bin/rails"))) files.push(path);
      }
    }
    row = next;
  }
  return { files, launches };
}

/** `owns` = where `root`, a copy, gets its setup (`setupFolders`): a launch file git leaves out is only there. `listed` = the files git knows. */
export function findApps({ root, owns, listed }: { root: string; owns: readonly string[]; listed: readonly string[] }): Found {
  const { files, launches } = walk(root);
  const guesses = guessAll(root, [...files, ...listed.filter((f) => /(^|\/)index\.html$/.test(f))]);
  const title = basename(owns[0] ?? root);
  const nameOf = (folder: string) => (folder === "" ? title : folder.split("/").at(-1)!);
  const seen = new Set<string>();
  const apps = guesses.slice(0, 24).map((g): Plan & { score: number } => {
    const first = !seen.has(g.folder);
    seen.add(g.folder);
    const command: PreviewCommand = { command: g.command, folder: g.folder, port: null, withFiles: true };
    const script = /\brun ([\w:-]+)$/.exec(g.command)?.[1];
    const name = `${nameOf(g.folder)}${first || g.command === "" ? "" : script ? ` (${script})` : " (another way)"}`;
    return { id: "", kind: "app", name, command, parts: g.command === "" ? [] : [partOf(root, command, name, g.score)], step: null, stepIn: null, without: [], score: g.score };
  });

  const leftOut: LeftOut[] = [];
  const launched: Plan[] = [];
  const places = [root, ...owns];
  const folders = new Set([...launches, ...owns.flatMap((o) => walk(o).launches).filter((f) => isFolder(join(root, f)))]);
  for (const folder of folders) {
    // Each from the first place that has it: tasks are often in git while the launch file is not.
    const at = (name: string) => places.map((p) => join(p, folder, ".vscode", name)).find((f) => existsSync(f)) ?? join(root, folder, ".vscode", name);
    const [file, tasks] = [at("launch.json"), at("tasks.json")];
    const workspace = join(root, folder);
    const read = readLaunch(file, workspace, `launch:${folder}`);
    leftOut.push(...read.leftOut);
    for (const e of read.entries) {
      const parts = launchParts(root, e.programs);
      if (parts.length === 0 && e.steps.length === 0) leftOut.push({ name: e.name, why: "kind" });
      else launched.push({ id: e.id, kind: "launch", name: folder === "" ? e.name : `${e.name} (${folder})`, command: { command: "", folder: "", port: null, withFiles: true, entry: e.id }, parts, step: e.steps.length === 0 ? null : e.steps.join(", "), stepIn: e.steps.length === 0 ? null : { file: tasks, workspace, names: e.steps }, without: [] });
    }
    for (const name of startTasks(tasks, read.entries.flatMap((e) => e.steps))) {
      if (readTask(tasks, workspace, name, "/bin/sh") === null) continue;
      const id = `task:${folder}#${name}`;
      launched.push({ id, kind: "launch", name: folder === "" ? name : `${name} (${folder})`, command: { command: "", folder: "", port: null, withFiles: true, entry: id }, parts: [], step: name, stepIn: { file: tasks, workspace, names: [name] }, without: [] });
    }
  }
  const pages = launched.filter((p) => p.parts.some((x) => x.page));
  // Two that start the same: the one that needs no step before.
  const same = (p: Plan) => p.parts.map((x) => `${x.cwd} ${x.words.join(" ")}`).sort().join("\n");
  pages.sort((a, b) => Number(b.parts.length > 1) - Number(a.parts.length > 1) || (same(a) === same(b) ? Number(a.step !== null) - Number(b.step !== null) : 0));
  const noSteps = pages.filter((p) => p.step === null || !pages.some((o) => o !== p && o.step === null && same(o) === same(p)));
  const withSteps = pages.filter((p) => !noSteps.includes(p));

  const all = together(root, apps, noSteps, launched);
  const strong = apps.filter((a) => a.score >= 35);
  // The launch file forgot a page: only all together is the whole project.
  const plans = [...(all && pages.length > 0 ? [all] : []), ...noSteps, ...withSteps, ...(all && pages.length === 0 && all.parts.length <= 4 ? [all] : []), ...strong, ...(all && pages.length === 0 && all.parts.length > 4 ? [all] : []), ...launched.filter((p) => !pages.includes(p)), ...apps.filter((a) => a.score < 35)];
  return { plans: plans.map(({ id, kind, name, command, parts, step, stepIn, without }) => ({ id: id || `app:${command.folder}:${command.command}`, kind, name, command, parts, step, stepIn, without })), hasPage: strong.length > 0 || launched.length > 0, leftOut };
}

/** Everything that belongs to the project: what the launch file starts together with the page it does not know, else every app with a page. */
function together(root: string, apps: readonly (Plan & { score: number })[], launched: readonly Plan[], entries: readonly Plan[]): Plan | null {
  const base = launched.filter((p) => p.parts.length > 1).sort((a, b) => b.parts.length - a.parts.length)[0]?.parts ?? launched.filter((p) => p.step === null).flatMap((p) => p.parts).filter((p, i, all) => p.page && all.findIndex((o) => o.folder === p.folder) === i);
  const known = new Set(base.map((p) => p.folder));
  const more = apps.filter((a, i) => a.score >= (base.length > 0 ? 80 : 50) && a.parts.length > 0 && !known.has(a.command.folder) && !BESIDE.test(a.command.folder) && apps.findIndex((o) => o.command.folder === a.command.folder) === i);
  // One that was never set up on this computer is not in the way of the others.
  const ready = more.filter((a) => !existsSync(join(root, a.command.folder, "package.json")) || existsSync(join(root, a.command.folder, "node_modules")));
  const picked = (ready.length + base.length >= 2 ? ready : more).flatMap((a) => a.parts);
  const parts = [...base, ...picked];
  const inIt = new Set(parts.map((p) => p.folder));
  const same = (p: Part) => `${p.cwd} ${p.words.join(" ")}`;
  const others = apps.filter((a, i) => a.parts.length > 0 && !inIt.has(a.command.folder) && apps.findIndex((o) => o.command.folder === a.command.folder) === i);
  // Of the folders that are in it only what has no page: another way to start the same page is no loss.
  const alone = entries.filter((e) => e.parts.length === 1).map((e) => e.parts[0]!).filter((p) => !(p.page && inIt.has(p.folder)) && !others.some((o) => o.command.folder === p.folder) && !parts.some((x) => same(x) === same(p)));
  const without = [...others.map((a) => ({ name: a.command.folder.includes("/") ? `${a.name} (${a.command.folder})` : a.name, bare: more.includes(a) })), ...alone.map((p) => ({ name: p.name, bare: false }))];
  if (parts.length < 2 || (picked.length === 0 && without.length === 0)) return null;
  return { id: "all", kind: "all", name: "All apps", command: { command: "", folder: "", port: null, withFiles: true, entry: "all" }, parts, step: null, stepIn: null, without };
}

/** What "All apps" leaves out, for the user. */
export function withoutText(without: readonly Without[]): string[] {
  const names = (all: readonly Without[]) => listed(all.length > 8 ? [...all.slice(0, 7).map((w) => w.name), `${all.length - 7} more`] : all.map((w) => w.name));
  const bare = without.filter((w) => w.bare);
  const beside = without.filter((w) => !w.bare);
  return [
    ...(bare.length > 0 ? [`Not started with it: ${names(bare)}. The packages are not installed yet. Tick ${bare.length === 1 ? "it" : "one"} below to install and start it too.`] : []),
    ...(beside.length > 0 ? [`Not started with it: ${names(beside)}. Tick ${beside.length === 1 ? "it" : "one"} below to start it too.`] : []),
  ];
}
export const listed = (names: readonly string[]) => (names.length < 2 ? names.join() : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/** A command as one program. */
export function partOf(root: string, c: PreviewCommand, name: string, score = 60): Part {
  const words = wordsOf(c.command);
  const cwd = join(root, c.folder);
  const { port } = portIn(words.map((w) => (w === "{port}" ? "" : w)).filter(Boolean), cwd);
  return { name, folder: c.folder, cwd, words, kind: kindOf(words), python: null, env: {}, envFile: null, page: true, score, port };
}
const kindOf = (words: readonly string[]): Part["kind"] => (/^(python[\d.]*|pip|celery|uvicorn|flask|streamlit|gunicorn|pytest)$/.test(basename(words[0] ?? "")) ? "python" : /^(node|npm|npx|pnpm|yarn|bun|bunx|next|vite|tsx|nodemon)$/.test(words[0] ?? "") ? "node" : "other");

function launchParts(root: string, programs: readonly LaunchProgram[]): Part[] {
  const opens = programs.find((p) => p.words === null)?.opens ?? null;
  const parts = programs.filter((p) => p.words !== null).map((p): Part => {
    const words = p.words!;
    const { port } = portIn(words, p.cwd);
    const own = /^\d{2,5}$/.test(p.env.PORT ?? "") ? Number(p.env.PORT) : null;
    const file = words.find((w) => w.endsWith(".py"));
    const path = file === undefined ? null : isAbsolute(file) ? file : join(p.cwd, file);
    const isServer = path !== null && path.startsWith(`${root}${sep}`) && existsSync(path) && !/manage\.py$/.test(path) && guessAll(root, [relative(root, path)]).length > 0;
    const page = p.serves || showsPage(words, p.cwd) || isServer;
    const score = !page ? 0 : p.kind === "node" ? 100 : words.includes("runserver") ? 70 : 55;
    // A program is about the folder it runs in; started from the top, about the one its file is in.
    const at = p.cwd === root && path !== null && existsSync(path) ? repoAbove(root, dirname(path)) : p.cwd;
    return { name: p.name, folder: at.startsWith(`${root}${sep}`) ? relative(root, at) : "", cwd: p.cwd, words, kind: p.kind, python: p.python, env: p.env, envFile: p.envFile, page, score, port: own ?? (page ? port : null) };
  });
  if (opens !== null) {
    const it = parts.find((p) => p.port === opens) ?? (parts.filter((p) => !p.page).length === 1 ? parts.find((p) => !p.page) : undefined);
    if (it) Object.assign(it, { page: true, score: 1000, port: opens });
  }
  return parts;
}

/** What is not there of a program, for the user: nothing is started then. `inner` = folders whose own repo has not come along. */
export function missingOf(root: string, part: Pick<Part, "cwd" | "words" | "name">, inner: readonly string[] = []): string | null {
  const folder = relative(root, part.cwd);
  const own = inner.find((f) => folder === f || folder.startsWith(`${f}/`));
  if (own !== undefined) return `The code of ${own} is not in this chat's copy, so ${part.name} can't start here. It is a repo of its own that could not be brought along. Start a chat that works in your own folder, or look whether ${own} is there.`;
  if (!isFolder(part.cwd)) return `The folder ${folder} is not in this chat's files, so ${part.name} can't start.`;
  const [program = "", ...rest] = part.words;
  let file: string | undefined;
  if (/^(npm|pnpm|yarn|bun)$/.test(program) && !rest.some((w) => /^(exec|dlx|x|create)$/.test(w))) file = "package.json";
  else if (/^(python[\d.]*|node|bun|deno)$/.test(basename(program))) {
    const at = rest.findIndex((w) => !w.startsWith("-") || w === "-m" || w === "-c" || w === "-e");
    if (at >= 0 && /\.(py|m?js|c?js|ts|mts)$/.test(rest[at]!)) file = rest[at];
  } else if (program.includes("/")) file = program;
  if (file === undefined) return null;
  const path = isAbsolute(file) ? file : join(part.cwd, file);
  if (existsSync(path)) return null;
  return `${path.startsWith(`${root}${sep}`) ? relative(root, path) : basename(path)} is not in this chat's files, so ${part.name} can't start.`;
}

const isFolder = (path: string) => statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
