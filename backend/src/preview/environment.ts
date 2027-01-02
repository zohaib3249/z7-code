import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join, relative, sep } from "node:path";
import { realPath } from "../lib/realPath.ts";

// Which Python an app is run with, and what has to be installed when there is none.

export interface PythonEnv {
  /** Its folder, with `bin` in it. */
  home: string;
  /** How it is called to the user, like "ecom-be/.venv". */
  name: string;
  /** Its Python is gone, so nothing in it runs. */
  broken: boolean;
}

export const readSmall = (path: string): string => {
  try {
    return statSync(path).size > 512 * 1024 ? "" : readFileSync(path, "utf8");
  } catch {
    return "";
  }
};
const isFolder = (path: string) => statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
const names = (folder: string): string[] => {
  try {
    return readdirSync(folder);
  } catch {
    return [];
  }
};

/** From `folder` up to `root`, both with. */
export function* upTo(root: string, folder: string): Generator<string> {
  for (let at = folder; ; at = dirname(at)) {
    yield at;
    if (at === root || !at.startsWith(`${root}${sep}`)) return;
  }
}

/** Where the programs of an environment are: `bin`, and on Windows `Scripts`. */
export const envBin = (home: string, platform: NodeJS.Platform = process.platform): string => join(home, platform === "win32" ? "Scripts" : "bin");
/** One program of an environment: bin/python, on Windows Scripts\python.exe. */
export const envProgram = (home: string, name: string, platform: NodeJS.Platform = process.platform): string => join(envBin(home, platform), platform === "win32" ? `${name}.exe` : name);
/** The Python that makes a new environment: python3, on Windows python. */
export const systemPython = (platform: NodeJS.Platform = process.platform): string => (platform === "win32" ? "python" : "python3");

const isEnv = (home: string) => existsSync(join(home, "pyvenv.cfg")) || existsSync(envProgram(home, "python")) || existsSync(join(home, "conda-meta"));

/** The nearest one, not further up than `root`. Null = there is none. */
export function pythonEnvOf(root: string, folder: string): PythonEnv | null {
  for (const at of upTo(root, folder)) {
    const inside = [".venv", "venv"].map((n) => join(at, n)).find((p) => isEnv(p) || names(p).includes("pyvenv.cfg"));
    const home = inside ?? elsewhereOf(at);
    if (home !== null) return { home, name: inside ? relative(root, inside) || basename(inside) : basename(home), broken: !existsSync(envProgram(home, "python")) };
  }
  return null;
}

/** Poetry, Pipenv and conda keep theirs outside of the project, under a name made from its place. */
export function elsewhereOf(folder: string, home = homedir()): string | null {
  const real = realPath(folder);
  const hash = (text: string) => createHash("sha256").update(text).digest("base64url").slice(0, 8);
  if (existsSync(join(folder, "poetry.lock")) || /^\[tool\.poetry\]/m.test(readSmall(join(folder, "pyproject.toml")))) {
    const name = /^name\s*=\s*["']([^"']+)/m.exec(readSmall(join(folder, "pyproject.toml")))?.[1] ?? basename(folder);
    const begins = `${name.toLowerCase().replace(/[ $`!*@"\\\r\n\t]/g, "_").slice(0, 42)}-${hash(real)}-py`;
    for (const at of [join(home, "Library/Caches/pypoetry/virtualenvs"), join(home, ".cache/pypoetry/virtualenvs")]) {
      const found = names(at).filter((n) => n.startsWith(begins)).sort().at(-1);
      if (found) return join(at, found);
    }
  }
  if (existsSync(join(folder, "Pipfile"))) {
    const name = `${basename(real).replace(/[ &$`!*@"()[\]\\\r\n\t]/g, "_").slice(0, 42)}-${hash(join(real, "Pipfile"))}`;
    const at = join(home, ".local/share/virtualenvs", name);
    if (isEnv(at)) return at;
  }
  const conda = ["environment.yml", "environment.yaml"].map((f) => /^name:\s*["']?([\w.-]+)/m.exec(readSmall(join(folder, f)))?.[1]).find(Boolean);
  if (conda) for (const base of ["miniconda3", "anaconda3", "miniforge3", "mambaforge", ".conda", "opt/miniconda3", "opt/anaconda3"].map((b) => join(home, b))) if (isEnv(join(base, "envs", conda))) return join(base, "envs", conda);
  return null;
}

export interface Need {
  /** What is missing, for the user. */
  text: string;
  /** Run one after the other in `at`. */
  steps: string[][];
  at: string;
  env: Record<string, string>;
  /** The steps in words. */
  command: string;
}

/** What says which Python packages are needed, the nearest first. Null = nothing does. */
function pythonFiles(root: string, folder: string): { at: string; file: string } | null {
  for (const at of upTo(root, folder)) {
    const file = ["uv.lock", "poetry.lock", "Pipfile", "requirements.txt", "requirements/development.txt", "requirements/dev.txt", "requirements/local.txt", "requirements/base.txt", "environment.yml", "environment.yaml", "pyproject.toml"].find((f) => existsSync(join(at, f)));
    if (file) return { at, file };
  }
  return null;
}

/** Null = all is there, or nothing says what is needed. `app` = its name for the user. */
export function pythonNeed(root: string, folder: string, app: string, anyway = false): Need | null {
  const env = pythonEnvOf(root, folder);
  if (env && !env.broken && !anyway) return null;
  const files = pythonFiles(root, folder);
  if (!files) return env?.broken ? { text: `The Python environment ${env.name} of ${app} is broken: the Python it was made with is gone. Make it again, then start ${app}.`, steps: [], at: folder, env: {}, command: "" } : null;
  const { at, file } = files;
  const venv = join(at, ".venv");
  const where = relative(root, venv) || ".venv";
  const text = env?.broken ? `The Python environment ${env.name} of ${app} is broken: the Python it was made with is gone. It can be made again from ${file}.` : env ? `A Python package that ${app} needs is not in ${env.name}. It can be installed from ${file}.` : `${app} needs Python packages that are not installed yet: there is no environment for it. It gets one in ${where}, from ${file}.`;
  const pip = (...more: string[]) => {
    const own = env !== null && !env.broken;
    return [...(own ? [] : [[systemPython(), "-m", "venv", ...(isFolder(venv) ? ["--clear"] : []), ".venv"]]), [own ? envProgram(env.home, "python") : envProgram(".venv", "python"), "-m", "pip", "install", ...more]];
  };
  const [steps, more]: [string[][], Record<string, string>] =
    file === "uv.lock" ? [[["uv", "sync"]], {}] : file === "poetry.lock" ? [[["poetry", "install"]], { POETRY_VIRTUALENVS_IN_PROJECT: "true" }] : file === "Pipfile" ? [[["pipenv", "install", "--dev"]], { PIPENV_VENV_IN_PROJECT: "1" }] : file.startsWith("environment.") ? [[["conda", "env", "create", "--prefix", ".venv", "-f", file]], {}] : file === "pyproject.toml" ? [pip("-e", "."), {}] : [pip("-r", file), {}];
  return { text, steps, at, env: more, command: steps.map((s) => s.map((w) => (w.startsWith(at) ? relative(at, w) : w)).join(" ")).join(", then ") };
}

/** Its programs first, as after "activate". What another environment put into `env` goes. */
export function withPython(env: Record<string, string>, python: PythonEnv | null): Record<string, string> {
  const { VIRTUAL_ENV, VIRTUAL_ENV_PROMPT: _, PYTHONHOME: __, CONDA_PREFIX: ___, ...rest } = env;
  const path = (env.PATH ?? "").split(delimiter).filter((p) => VIRTUAL_ENV === undefined || p !== envBin(VIRTUAL_ENV));
  return python === null || python.broken ? { ...rest, PATH: path.join(delimiter) } : { ...rest, VIRTUAL_ENV: python.home, PATH: [envBin(python.home), ...path].join(delimiter) };
}
