import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, extname, join, relative } from "node:path";
import type { Play } from "../../../shared/work.ts";
import { AppError } from "../lib/errors.ts";
import { lockOf } from "../preview/command.ts";
import { readSmall, upTo } from "../preview/environment.ts";
import type { ByHand } from "./terminals.ts";

// What the play buttons of an open file start: the file itself, its tests, the scripts of a package.json. Each is one
// command, typed into the user's terminal as they would type it, so it is theirs to stop, change and repeat.

interface Run extends Play {
  cwd: string;
  words: string[];
}
type Pythons = { pick(root: string, folder: string): { env: { home: string } | null } | { ask: unknown[] } };

const MOST = 400;
const PYTHON_TOP = ["pyproject.toml", "manage.py", "setup.py", "setup.cfg", "requirements.txt", "Pipfile", "pytest.ini", "tox.ini"];
const EXEC = { npm: ["npx"], pnpm: ["pnpm", "exec"], yarn: ["yarn"], bun: ["bunx"] } as const;

export function playsOf(root: string, path: string, text: string, pythons: Pythons): Play[] {
  return runsOf(root, path, text, pythons).map(({ id, text: words, line, about }) => ({ id, text: words, line, about }));
}

/** The command behind one of them, for a terminal. */
export function playByHand(root: string, path: string, text: string, id: string, pythons: Pythons): ByHand {
  const run = runsOf(root, path, text, pythons).find((r) => r.id === id);
  if (!run) throw new AppError("conflict", "This is not in the file any more. Save the file and press play again.");
  return { cwd: run.cwd, env: {}, text: commandOf(run), run: true, shared: true };
}

const commandOf = (r: Run) => r.words.map(inShell).join(" ");
export const inShell = (w: string): string => (/^[\w@%+=:,./-]+$/.test(w) ? w : `'${w.replaceAll("'", "'\\''")}'`);

function runsOf(root: string, path: string, text: string, pythons: Pythons): Run[] {
  const full = join(root, path);
  const name = basename(path);
  const found =
    name === "package.json" ? scripts(root, full, text)
    : /\.py$/.test(name) ? python(root, full, text, pythons)
    : /(?<!\.d)\.[cm]?[jt]sx?$/.test(name) ? script(root, full, text)
    : /\.(sh|bash|zsh)$/.test(name) ? [file(dirname(full), full, [name.endsWith(".zsh") ? "zsh" : /^#!.*\bzsh\b/.test(text) ? "zsh" : "bash"])]
    : /\.go$/.test(name) ? go(full, text)
    : /\.rs$/.test(name) ? rust(root, full, text)
    : /\.(rb|php)$/.test(name) ? [file(root, full, [name.endsWith(".rb") ? "ruby" : "php"])]
    : /^(GNUm|M|m)akefile$/.test(name) ? targets(full, text)
    : [];
  // It is typed into a terminal: a sign that can't be seen would do something there.
  return found.filter((r) => !/[\u0000-\u001f\u007f]/.test(commandOf(r)) && commandOf(r).length < 2000).slice(0, MOST);
}

const run = (id: string, text: string, line: number | null, cwd: string, words: string[]): Run => ({ id, text, line, about: words.map(inShell).join(" "), cwd, words });
/** Never read as an option. */
const pathFrom = (cwd: string, full: string) => {
  const at = relative(cwd, full);
  return at.startsWith("-") ? `./${at}` : at;
};
const file = (cwd: string, full: string, by: string[]) => run("file", "Run this file", null, cwd, [...by, pathFrom(cwd, full)]);
const nearest = (root: string, full: string, names: readonly string[]) => [...upTo(root, dirname(full))].find((at) => names.some((n) => existsSync(join(at, n)))) ?? null;
const linesOf = (text: string) => text.split(/\r\n?|\n/);
const forPattern = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// ---------- Python ----------

function python(root: string, full: string, text: string, pythons: Pythons): Run[] {
  const cwd = nearest(root, full, PYTHON_TOP) ?? root;
  const picked = pythons.pick(root, cwd);
  // A Mac by itself has only `python3`.
  const py = "ask" in picked || picked.env !== null ? "python" : "python3";
  const path = pathFrom(cwd, full);
  if (path === "manage.py") return [run("serve", "Start the server", null, cwd, [py, path, "runserver"]), run("tests", "Run all tests", null, cwd, [py, path, "test"])];
  if (!/^(test_.*|.*_test|tests)\.py$/.test(basename(full))) return [file(cwd, full, [py])];

  const home = "env" in picked ? picked.env?.home : undefined;
  const usesPytest = (home !== undefined && existsSync(join(home, "bin", "pytest"))) || nearest(root, full, ["pytest.ini", "conftest.py"]) !== null || /^\s*(import|from) pytest\b/m.test(text) || [...upTo(root, cwd)].some((at) => readSmall(join(at, "pyproject.toml")).includes("[tool.pytest"));
  const dotted = path.replace(/\.py$/, "").split("/").join(".");
  const command = (parts: string[]) => (usesPytest ? [py, "-m", "pytest", [path, ...parts].join("::")] : existsSync(join(cwd, "manage.py")) ? [py, "manage.py", "test", [dotted, ...parts].join(".")] : [py, "-m", "unittest", [dotted, ...parts].join(".")]);
  const out = [run("tests", "Run the tests in this file", null, cwd, command([]))];
  let inside: { name: string; deep: number; tests: boolean } | null = null;
  linesOf(text).forEach((l, i) => {
    const deep = /^\s*/.exec(l)![0].length;
    if (l.trim() !== "" && !/^\s*[#)\]}]/.test(l) && inside && deep <= inside.deep) inside = null;
    const cls = /^class\s+(\w+)\s*(?:\(([^)]*)\))?/.exec(l);
    if (cls) {
      inside = { name: cls[1]!, deep, tests: /^Test/.test(cls[1]!) || /Test(Case|s)?\b/.test(cls[2] ?? "") };
      if (inside.tests) out.push(run(`test:${inside.name}`, `Run the tests of ${inside.name}`, i + 1, cwd, command([inside.name])));
      return;
    }
    const name = /^\s*(?:async\s+)?def\s+(test\w*)\s*\(/.exec(l)?.[1];
    if (name === undefined || (deep > 0 && !inside?.tests) || (deep === 0 && !usesPytest)) return;
    const parts = deep > 0 ? [inside!.name, name] : [name];
    out.push(run(`test:${parts.join(".")}`, `Run ${name}`, i + 1, cwd, command(parts)));
  });
  return once(out);
}

// ---------- JavaScript and TypeScript ----------

interface Pack {
  scripts?: Record<string, unknown>;
  dependencies?: Record<string, unknown>;
  devDependencies?: Record<string, unknown>;
}
const packAt = (folder: string): Pack => {
  try {
    const read = JSON.parse(readFileSync(join(folder, "package.json"), "utf8")) as unknown;
    return typeof read === "object" && read !== null ? (read as Pack) : {};
  } catch {
    return {};
  }
};

function scripts(root: string, full: string, text: string): Run[] {
  const cwd = dirname(full);
  let pack: Pack;
  try {
    pack = JSON.parse(text) as Pack;
  } catch {
    return [];
  }
  if (typeof pack?.scripts !== "object" || pack.scripts === null) return [];
  const { manager } = lockOf(root, cwd);
  const lines = linesOf(text);
  const start = lines.findIndex((l) => /"scripts"\s*:\s*\{/.test(l));
  return Object.entries(pack.scripts).flatMap(([name, what]) => {
    if (typeof what !== "string" || name.startsWith("-")) return [];
    const at = lines.findIndex((l, i) => i >= start && l.includes(`${JSON.stringify(name)}`) && new RegExp(`${forPattern(JSON.stringify(name))}\\s*:`).test(l));
    return [run(`script:${name}`, `Run ${name}`, start < 0 || at < 0 ? null : at + 1, cwd, [manager, "run", name])];
  });
}

type Runner = "vitest" | "jest" | "playwright" | "mocha" | "bun" | "node";
const IMPORTS: [RegExp, Runner][] = [[/["']@playwright\/test["']/, "playwright"], [/["']vitest["']/, "vitest"], [/["']node:test["']/, "node"], [/["']bun:test["']/, "bun"], [/["']@jest\/globals["']/, "jest"]];
const PACKAGES: [string, Runner][] = [["vitest", "vitest"], ["jest", "jest"], ["react-scripts", "jest"], ["mocha", "mocha"], ["@playwright/test", "playwright"]];

function script(root: string, full: string, text: string): Run[] {
  const cwd = nearest(root, full, ["package.json"]) ?? root;
  const { manager } = lockOf(root, cwd);
  const has = (name: string) => [...upTo(root, cwd)].some((at) => { const p = packAt(at); return p.dependencies?.[name] !== undefined || p.devDependencies?.[name] !== undefined; });
  const exec = EXEC[manager];
  const path = pathFrom(cwd, full);
  if (!/\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)__tests__\//.test(relative(root, full))) {
    if (/\.config\.[cm]?[jt]s$/.test(path) || /x$/.test(extname(path))) return [];
    const by = !/ts$/.test(path) ? ["node"] : manager === "bun" ? ["bun"] : has("tsx") ? [...exec, "tsx"] : has("ts-node") ? [...exec, "ts-node"] : ["node"];
    return [file(cwd, full, by)];
  }
  const runner = IMPORTS.find(([re]) => re.test(text))?.[1] ?? PACKAGES.find(([name]) => has(name))?.[1] ?? (manager === "bun" ? "bun" : "node");
  const command = (one: { name: string; line: number } | null): string[] => {
    const like = one === null ? "" : forPattern(one.name);
    const only = (option: string) => (one === null ? [] : [option, like]);
    switch (runner) {
      case "vitest":
        return [...exec, "vitest", "run", path, ...only("-t")];
      case "jest":
        return [...exec, "jest", "--runTestsByPath", path, ...only("-t")];
      case "playwright":
        return [...exec, "playwright", "test", one === null ? path : `${path}:${one.line}`];
      case "mocha":
        return [...exec, "mocha", path, ...only("-g")];
      case "bun":
        return ["bun", "test", path.startsWith(".") ? path : `./${path}`, ...only("-t")];
      case "node":
        return ["node", "--test", ...(one === null ? [] : [`--test-name-pattern=${like}`]), path];
    }
  };
  const out = [run("tests", "Run the tests in this file", null, cwd, command(null))];
  linesOf(text).forEach((l, i) => {
    const [, kind, , name] = /^\s*(test|it|describe|suite)(?:\.(?:only|skip|concurrent|serial))?\(\s*(["'`])((?:\\.|(?!\2).)+)\2/.exec(l) ?? [];
    // Put together while it runs, so its name is not known.
    if (kind === undefined || name === undefined || name.includes("${") || name.includes("\\")) return;
    const short = name.length > 60 ? `${name.slice(0, 58)}…` : name;
    out.push(run(`test:${name}`, kind === "describe" || kind === "suite" ? `Run the tests of “${short}”` : `Run “${short}”`, i + 1, cwd, command({ name, line: i + 1 })));
  });
  return once(out);
}

// ---------- others ----------

function go(full: string, text: string): Run[] {
  const cwd = dirname(full);
  if (!full.endsWith("_test.go")) return /^package main\b/m.test(text) && /^func main\(/m.test(text) ? [run("file", "Run this program", null, cwd, ["go", "run", "."])] : [];
  const out = [run("tests", "Run the tests in this folder", null, cwd, ["go", "test", "."])];
  linesOf(text).forEach((l, i) => {
    const name = /^func\s+(Test\w+)\s*\(/.exec(l)?.[1];
    if (name !== undefined) out.push(run(`test:${name}`, `Run ${name}`, i + 1, cwd, ["go", "test", "-v", "-run", `^${name}$`, "."]));
  });
  return out;
}

function rust(root: string, full: string, text: string): Run[] {
  const cwd = nearest(root, full, ["Cargo.toml"]);
  if (cwd === null) return [];
  const out = basename(full) === "main.rs" ? [run("file", "Run this program", null, cwd, ["cargo", "run"])] : [];
  const lines = linesOf(text);
  lines.forEach((l, i) => {
    const name = /^\s*(?:pub\s+)?(?:async\s+)?fn\s+(\w+)/.exec(l)?.[1];
    if (name !== undefined && lines.slice(Math.max(0, i - 3), i).some((b) => /#\[(\w+::)?test\b/.test(b))) out.push(run(`test:${name}`, `Run ${name}`, i + 1, cwd, ["cargo", "test", name]));
  });
  return once(out);
}

function targets(full: string, text: string): Run[] {
  const out: Run[] = [];
  linesOf(text).forEach((l, i) => {
    const name = /^([A-Za-z0-9][\w.-]*)\s*:(?![:=])/.exec(l)?.[1];
    if (name !== undefined) out.push(run(`script:${name}`, `Run ${name}`, i + 1, dirname(full), ["make", name]));
  });
  return once(out);
}

/** Two of one name can't be told apart by the program that runs them. */
const once = (runs: Run[]): Run[] => runs.filter((r, i) => runs.findIndex((o) => o.id === r.id) === i);
