import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { delimiter, dirname, extname, isAbsolute, join } from "node:path";
import { homedir } from "node:os";
import { withInstalled } from "../providers/install.ts";
import { findProgram } from "../lib/onWindows.ts";
import { envProgram, readSmall, upTo } from "../preview/environment.ts";
import type { Pythons } from "../workspace/pythons.ts";

// What checks and helps in a folder: always the project's own tools, in the version it has.

const SCRIPTS: Record<string, string> = { ".ts": "typescript", ".mts": "typescript", ".cts": "typescript", ".tsx": "typescriptreact", ".js": "javascript", ".mjs": "javascript", ".cjs": "javascript", ".jsx": "javascriptreact" };
const PYTHON = new Set([".py", ".pyi"]);
const LINTED = /\.([cm]?[jt]sx?|vue|svelte|astro)$/;
export const LINT_CONFIG = /^(eslint\.config\.[cm]?[jt]s|\.eslintrc(\.(js|cjs|json|ya?ml))?)$/;
const LINT_NAMES = [...["js", "mjs", "cjs", "ts", "mts", "cts"].map((e) => `eslint.config.${e}`), ".eslintrc", ...["js", "cjs", "json", "yml", "yaml"].map((e) => `.eslintrc.${e}`)];
const FORMAT_NAMES = [".prettierrc", ...["json", "json5", "yml", "yaml", "toml", "js", "mjs", "cjs", "ts", "mts", "cts"].map((e) => `.prettierrc.${e}`), ...["js", "mjs", "cjs", "ts", "mts", "cts"].map((e) => `prettier.config.${e}`)];
/** When one of these changes, what was loaded is old. */
export const RELOADS = /(^|\/)(package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|pyproject\.toml|uv\.lock|requirements[^/]*\.txt|\.eslintignore|\.prettierignore|\.editorconfig|eslint\.config\.[cm]?[jt]s|\.eslintrc[^/]*|\.?oxlint[^/]+|\.prettierrc[^/]*|prettier\.config\.[^/]+)$/;

export const languageOf = (path: string): string | null => SCRIPTS[extname(path).toLowerCase()] ?? (PYTHON.has(extname(path).toLowerCase()) ? "python" : null);
export const isPython = (path: string): boolean => PYTHON.has(extname(path).toLowerCase());

export interface TypeScript {
  folder: string;
  version: string;
}
const versionIn = (folder: string): string | null => {
  try {
    return (JSON.parse(readFileSync(join(folder, "package.json"), "utf8")) as { version?: string }).version ?? null;
  } catch {
    return null;
  }
};
export function typeScriptFor(root: string, path: string): TypeScript | null {
  for (const at of upTo(root, dirname(join(root, path)))) {
    const folder = join(at, "node_modules/typescript");
    const version = versionIn(folder);
    if (version) return { folder, version };
  }
  return null;
}
export const isNative = (ts: TypeScript): boolean => Number(ts.version.split(".")[0]) >= 7;
/** The program that makes an older TypeScript speak like a language server. */
export const adapter = (): string => join(dirname(createRequire(import.meta.url).resolve("typescript-language-server/package.json")), "lib/cli.mjs");

/** The folder whose ESLint settings hold for a file; null = there are none, or ESLint is not installed. */
export function lintFolder(root: string, path: string): string | null {
  if (!LINTED.test(path)) return null;
  for (const at of upTo(root, dirname(join(root, path)))) if (LINT_NAMES.some((n) => existsSync(join(at, n))) || /"eslintConfig"\s*:/.test(readSmall(join(at, "package.json")))) return has(at, "eslint") ? at : null;
  return null;
}
const OX_NAMES = [".oxlintrc.json", ".oxlintrc.jsonc", "oxlint.config.ts"];
/** For files no ESLint looks at: the project's own Oxlint and its rules, where it has some. Null = something else is meant to look. */
export function oxlintFor(root: string, path: string): { own: string | null; config: string | null } | null {
  if (!LINTED.test(path) || /\.min\.js$/.test(path) || lintFolder(root, path) !== null) return null;
  const folders = [...upTo(root, dirname(join(root, path)))];
  if (folders.some((at) => ["biome.json", "biome.jsonc"].some((n) => existsSync(join(at, n))))) return null;
  const first = (names: string[]) => folders.flatMap((at) => names.map((n) => join(at, n))).find((f) => existsSync(f)) ?? null;
  return { own: first(["node_modules/oxlint/bin/oxlint"]), config: first(OX_NAMES) };
}
/** Where the project's own Prettier is found from; null = it does not use it. */
export function formatFolder(root: string, path: string): string | null {
  const folders = [...upTo(root, dirname(join(root, path)))];
  const uses = folders.some((at) => FORMAT_NAMES.some((n) => existsSync(join(at, n))) || /"prettier"\s*:/.test(readSmall(join(at, "package.json"))));
  return uses && has(folders[0]!, "prettier") ? folders[0]! : null;
}
function has(from: string, name: string): boolean {
  try {
    createRequire(join(from, "x.js")).resolve(name);
    return true;
  } catch {
    return false;
  }
}

function onPath(name: string): string | null {
  // Windows: with its endings, like ruff.exe.
  if (process.platform === "win32") return findProgram(name, { ...process.env, PATH: withInstalled(process.env, homedir()) });
  for (const d of withInstalled(process.env, homedir()).split(delimiter)) if (isAbsolute(d) && existsSync(join(d, name))) return join(d, name);
  return null;
}

export interface PythonTools {
  /** Its folder, with `bin` in it. */
  home: string | null;
  ruff: string | null;
  /** The repo says itself how strict it wants to be. */
  strict: boolean;
}
export function pythonTools(pythons: Pick<Pythons, "pick">, root: string, folder: string): PythonTools {
  const picked = pythons.pick(root, folder);
  const home = "env" in picked && picked.env && !picked.env.broken ? picked.env.home : null;
  const own = home === null ? null : envProgram(home, "ruff");
  const above = [...upTo(root, folder)];
  const says = (names: string[], section: string) => above.some((at) => names.some((n) => existsSync(join(at, n))) || readSmall(join(at, "pyproject.toml")).includes(section));
  return { home, ruff: own && existsSync(own) ? own : says(["ruff.toml", ".ruff.toml"], "[tool.ruff") ? onPath("ruff") : null, strict: says(["pyrightconfig.json"], "[tool.pyright") };
}
