import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { homedir } from "node:os";
import type { PythonChoice } from "../../../shared/work.ts";
import type { ChatStore } from "../chats/store.ts";
import type { QuestionPayload } from "../chats/types.ts";
import { AppError } from "../lib/errors.ts";
import { elsewhereOf, envBin, envProgram, pythonEnvOf, type PythonEnv, readSmall, upTo } from "../preview/environment.ts";
import { system } from "../system/index.ts";
import { ASK_USER } from "../tools/askUser.ts";
import { sharedFrom, venvsIn } from "./packages.ts";

const LOOK_AGAIN_MS = 15_000;
/** After such a command there may be another Python. */
const MAKES_ENV = /venv|virtualenv|poetry|pipenv|\buv\b|conda|\bpdm\b|\btox\b|install|\bmake\b|\.sh\b|\b(rm|mv|cp|ln)\b/;

// Which Python runs in a folder, the same for the preview, agents, the user's terminal and programs of a chat:
// what the user picked for it; the nearest .venv going up to the opened folder; the only one in the whole folder;
// with several the user is asked once. Commands find it through small programs that come first in PATH (`FINDER`).

/** The computer's own Python was picked. */
const NONE = "-";
const USUAL = ["python", "python3", "pip", "pip3", "pytest", "celery", "django-admin", "uvicorn", "gunicorn", "flask", "streamlit", "alembic", "mypy", "ruff", "black", "isort", "flake8", "pylint", "ipython", "jupyter", "coverage", "tox", "nox", "poe", "daphne", "hypercorn", "fastapi", "scrapy", "pre-commit"];
const NOT_OURS = /^(activate.*|Activate.*|deactivate|.*\.(fish|csh|ps1|nu|bat)|python\d.*|pip\d.*)$/;
/** A package may bring programs with such names; they would stand in for the system's everywhere. */
const SYSTEM = new Set(["sh", "bash", "zsh", "env", "git", "ls", "cat", "cp", "mv", "rm", "ps", "node", "npm", "npx", "claude", "gh", "head", "tr", "dirname", "find", "grep", "sed", "awk", "test", "uv", "make"]);
/** What only makes sense with the right Python: one of these in a command of an agent, and the user is asked if need be. */
const RUNS_PYTHON = /^(python3?|pip3?|pytest|celery|django-admin|uvicorn|gunicorn|flask|streamlit|alembic|daphne|hypercorn|fastapi|coverage|tox|nox)$/;

const FINDER = `#!/bin/sh
# Put here by Z7 Code: runs this program from the Python environment of the folder it is for.
name=\${0##*/}
here=$(cd "$(dirname "$0")" && pwd)
tab='	'
from=$PWD
case "$name" in python*|pytest)
  for a in "$@"; do
    case "$a" in -c|-m) break ;; -*) continue ;; esac
    if [ -f "$a" ]; then from=$(cd "$(dirname "$a")" && pwd); break; elif [ -d "$a" ]; then from=$(cd "$a" && pwd); break; fi
  done ;;
esac
at=$from; env=; own=; asks=
while :; do
  home=; more=
  if [ -f "$here/.map" ]; then
    while IFS="$tab" read -r folder h m; do [ "$folder" = "$at" ] && home=$h && more=$m; done < "$here/.map"
  fi
  if [ "$home" = "${NONE}" ]; then own=yes; break; fi
  if [ -n "$home" ] && [ "$home" != "?" ] && [ -x "$home/bin/python" ]; then env=$home; break; fi
  for v in "$at/.venv" "$at/venv"; do [ -x "$v/bin/python" ] && env=$v && break 2; done
  if [ "$home" = "?" ]; then asks=$here/$more; break; fi
  case "$at" in "$HOME"|/|"") break ;; esac
  at=\${at%/*}
done
if [ -n "$asks" ] && [ -f "$asks" ] && [ -z "$GIT_DIR$GIT_INDEX_FILE" ]; then
  if [ -t 0 ] && [ -t 2 ] && [ -w "$here" ]; then
    {
      echo "Which Python should be used here? You are asked once."
      n=0
      while IFS="$tab" read -r label h rel; do [ $n -gt 0 ] && echo "  $n  $label"; n=$((n+1)); done < "$asks"
      printf 'Number: '
    } >&2
    read -r picked
    n=0
    while IFS="$tab" read -r label h rel; do
      [ $n -eq 0 ] && root=$label
      if [ $n -gt 0 ] && [ "$n" = "$picked" ]; then
        in=\${from#"$at"}
        printf '%s\\t%s\\t%s\\n' "$root" "\${in#/}" "$rel" >> "$here/.chosen"
        printf '%s\\t%s\\n' "$from" "$h" >> "$here/.map"
        if [ "$h" = "${NONE}" ]; then own=yes; else env=$h; fi
      fi
      n=$((n+1))
    done < "$asks"
  fi
  if [ -z "$env$own" ]; then
    echo "$name was not started: this folder has several Python environments and nobody said which one to use. Run it in the folder of the service it is for, or ask the user." >&2
    exit 1
  fi
fi
if [ -n "$env" ]; then
  VIRTUAL_ENV=$env PATH=$env/bin:$PATH
  export VIRTUAL_ENV PATH
  [ -x "$env/bin/$name" ] && exec "$env/bin/$name" "$@"
  case "$name" in pip|pip3)
    # Another pip would install into another Python.
    command -v uv >/dev/null 2>&1 && exec uv pip "$@"
    echo "There is no pip in $env. Add it with: python -m ensurepip" >&2
    exit 1 ;;
  esac
fi
IFS=:
for d in $PATH; do
  [ "$d" = "$here" ] && continue
  if [ -f "$d/$name" ] && [ -x "$d/$name" ]; then unset IFS; exec "$d/$name" "$@"; fi
done
echo "$name: command not found" >&2
exit 127
`;

/**
 * The same for Windows, where a script with "#!" runs only in Git's bash: in Node, which runs the app anyway, started by
 * `name.cmd` (PowerShell, cmd, the preview) and by `name` (Git's bash, where Claude Code runs its commands).
 */
const FINDER_JS = `// Put here by Z7 Code: runs this program from the Python environment of the folder it is for.
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const NONE = "${NONE}";
const here = dirname(fileURLToPath(import.meta.url));
const [name = "", ...args] = process.argv.slice(2);
const same = (a, b) => resolve(a).toLowerCase() === resolve(b).toLowerCase();
const rows = (file) => { try { return readFileSync(file, "utf8").split("\\n").filter(Boolean).map((l) => l.replace(/\\r$/, "").split("\\t")); } catch { return []; } };
const python = (env) => join(env, "Scripts", "python.exe");
let from = process.cwd();
if (/^python|^pytest$/i.test(name))
  for (const a of args) {
    if (a === "-c" || a === "-m") break;
    if (a.startsWith("-")) continue;
    const s = statSync(resolve(a), { throwIfNoEntry: false });
    if (s) { from = s.isDirectory() ? resolve(a) : dirname(resolve(a)); break; }
  }
let at = from, env = null, own = false, asks = null;
const map = rows(join(here, ".map"));
for (;;) {
  let home = "", more = "";
  for (const [f = "", h = "", m = ""] of map) if (same(f, at)) [home, more] = [h, m];
  if (home === NONE) { own = true; break; }
  if (home !== "" && home !== "?" && existsSync(python(home))) { env = home; break; }
  const v = [".venv", "venv"].map((n) => join(at, n)).find((p) => existsSync(python(p)));
  if (v) { env = v; break; }
  if (home === "?") { asks = join(here, more); break; }
  if (same(at, homedir()) || dirname(at) === at) break;
  at = dirname(at);
}
const line = () => {
  const one = Buffer.alloc(1);
  let text = "";
  try { while (readSync(0, one, 0, 1, null) === 1 && one[0] !== 10) text += String.fromCharCode(one[0]); } catch {}
  return text.trim();
};
if (asks && existsSync(asks) && !process.env.GIT_DIR && !process.env.GIT_INDEX_FILE) {
  const list = rows(asks);
  if (process.stdin.isTTY && process.stderr.isTTY) {
    process.stderr.write("Which Python should be used here? You are asked once.\\n" + list.slice(1).map((r, i) => "  " + (i + 1) + "  " + r[0] + "\\n").join("") + "Number: ");
    const picked = line();
    const row = /^\\d+$/.test(picked) && Number(picked) >= 1 ? list[Number(picked)] : undefined;
    if (row) {
      appendFileSync(join(here, ".chosen"), list[0][0] + "\\t" + from.slice(at.length).replace(/^[\\\\/]/, "") + "\\t" + row[2] + "\\n");
      appendFileSync(join(here, ".map"), from + "\\t" + row[1] + "\\n");
      if (row[1] === NONE) own = true; else env = row[1];
    }
  }
  if (!env && !own) {
    process.stderr.write(name + " was not started: this folder has several Python environments and nobody said which one to use. Run it in the folder of the service it is for, or ask the user.\\n");
    process.exit(1);
  }
}
const endings = (process.env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean).map((e) => e.toLowerCase());
const findIn = (dir) => endings.map((e) => join(dir, name + e)).find((f) => statSync(f, { throwIfNoEntry: false })?.isFile());
const run = (file, words) => {
  const quoted = (w) => '"' + w.replaceAll('"', '""') + '"';
  const r = /\\.(cmd|bat)$/i.test(file) ? spawnSync(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", '"' + [file, ...words].map(quoted).join(" ") + '"'], { stdio: "inherit", windowsVerbatimArguments: true }) : spawnSync(file, words, { stdio: "inherit" });
  if (r.error) { process.stderr.write(name + " could not be started: " + r.error.message + "\\n"); process.exit(126); }
  process.exit(r.status ?? 1);
};
if (env) {
  process.env.VIRTUAL_ENV = env;
  process.env.PATH = join(env, "Scripts") + ";" + (process.env.PATH || "");
  const mine = findIn(join(env, "Scripts"));
  if (mine) run(mine, args);
  if (/^pip3?$/i.test(name)) {
    // Another pip would install into another Python.
    const uv = (process.env.PATH || "").split(";").filter(Boolean).map((d) => ["uv.exe", "uv.cmd"].map((f) => join(d, f)).find((f) => existsSync(f))).find(Boolean);
    if (uv) run(uv, ["pip", ...args]);
    process.stderr.write("There is no pip in " + env + ". Add it with: python -m ensurepip\\n");
    process.exit(1);
  }
}
for (const d of (process.env.PATH || "").split(";")) {
  if (d === "" || same(d, here)) continue;
  const found = findIn(d);
  if (found) run(found, args);
}
process.stderr.write(name + ": command not found\\n");
process.exit(127);
`;

export type Picked = { env: PythonEnv | null; /** The user said so. */ said: boolean } | { ask: PythonChoice[] };

export class Pythons {
  private readonly at: string;
  /** The user's own folder of the repo a copy is made from; else the folder itself. */
  private readonly ownOf: (root: string) => string;

  constructor(dataDir: string, ownOf: (root: string) => string = (r) => r) {
    this.at = join(dataDir, "bin", "python");
    this.ownOf = ownOf;
  }

  /** For a program in `folder`, somewhere in `root`, the folder that was opened. */
  pick(root: string, folder: string): Picked {
    const said = this.said(root);
    for (const at of upTo(root, folder)) {
      const rel = said.get(relative(root, at));
      if (rel === NONE) return { env: null, said: true };
      const picked = rel === undefined ? null : envAt(root, rel);
      if (picked) return { env: picked, said: true };
      const env = pythonEnvOf(at, at);
      if (env) return { env: { ...env, name: relative(root, env.home).startsWith("..") ? env.name : relative(root, env.home) }, said: false };
    }
    const all = this.allIn(root);
    return all.length > 1 ? { ask: this.choices(root, all) } : { env: all[0] ?? null, said: false };
  }

  /** What can be picked for a folder, also when nothing has to be asked. */
  choices(root: string, all = this.allIn(root)): PythonChoice[] {
    return [...all.map((e) => ({ id: relative(root, e.home), name: dirname(relative(root, e.home)) === "." ? "The top folder" : dirname(relative(root, e.home)), folder: relative(root, e.home) })), { id: NONE, name: `${system.places.theComputer}'s own Python`, folder: "" }];
  }

  /** What the user picked for exactly this folder. */
  saidFor(root: string, folder: string): string | null {
    return this.said(root).get(folder) ?? null;
  }

  /** For this folder of the repo and what is in it, from now on, also in every copy. Null = no longer. */
  say(root: string, folder: string, choice: string | null): void {
    if (choice !== null && !this.choices(root).some((c) => c.id === choice)) throw new AppError("bad_request", "This Python is not there any more. Pick another one.");
    if (/[\t\n]/.test(folder + root)) throw new AppError("bad_request", "This folder has a name that can't be kept. Rename it, then pick again.");
    const own = this.ownOf(root);
    const rest = this.rows(".chosen").filter(([r, f]) => r !== own || f !== folder);
    this.put(".chosen", [...rest, ...(choice === null ? [] : [[own, folder, choice]])].map((l) => `${l.join("\t")}\n`).join(""), 0o644);
    this.look(root);
  }

  /** Commands in this folder find the right one from now on. Gives back what goes first in PATH. */
  look(root: string): string {
    this.found.delete(root);
    const all = this.allIn(root);
    const lines: string[][] = [];
    const atTop = pythonEnvOf(root, root);
    if (!atTop && all.length === 1) lines.push([root, all[0]!.home]);
    if (!atTop && all.length > 1) {
      const file = `.asks-${createHash("sha256").update(root).digest("hex").slice(0, 16)}`;
      this.put(file, [[this.ownOf(root)], ...this.choices(root, all).map((c) => [c.folder === "" ? c.name : `${c.name} (${c.folder})`, c.id === NONE ? NONE : join(root, c.id), c.id])].map((l) => `${l.join("\t")}\n`).join(""), 0o644);
      lines.push([root, "?", file]);
    }
    // Poetry and the like keep theirs outside of the project.
    for (const folder of new Set([root, ...all.map((e) => dirname(e.home))])) {
      const outside = elsewhereOf(folder);
      if (outside && pythonEnvOf(folder, folder)?.home === outside) lines.push([folder, outside]);
    }
    for (const [folder, rel] of this.said(root)) if (rel === NONE || envAt(root, rel)) lines.push([join(root, folder), rel === NONE ? NONE : join(root, rel)]);
    const others = this.rows(".map").filter(([f = ""]) => f !== root && !f.startsWith(`${root}${sep}`) && existsSync(f));
    this.put(".map", [...others, ...lines.filter((l) => !l.some((p) => /[\t\n]/.test(p)))].map((l) => `${l.join("\t")}\n`).join(""), 0o644);
    // Windows: pytest.exe, or pytest.cmd and pytest.pyz of a copied environment (system/launchers.ts).
    const plain = (n: string) => (system.places.runsShebang ? n : n.replace(/\.(exe|cmd|pyz)$/i, ""));
    const programs = all.flatMap((e) => names(system.places.envBin(sharedFrom(e.home) ?? e.home)).map(plain)).filter((n) => /^[\w][\w.-]*$/.test(n) && !NOT_OURS.test(n) && !SYSTEM.has(n));
    if (!system.places.runsShebang) this.put(".finder.mjs", FINDER_JS, 0o644);
    for (const name of new Set([...USUAL, ...programs])) {
      if (system.places.runsShebang) this.put(name, FINDER, 0o755);
      else for (const [file, text] of Object.entries(system.places.linkFiles(process.execPath, name, [join(this.at, ".finder.mjs"), name]))) this.put(file, text, 0o755);
    }
    return this.at;
  }

  /** Read by Claude Code before each command, after the user's own shell settings. */
  envFile(before = process.env.CLAUDE_ENV_FILE): string {
    // Git's bash on Windows writes the folders of PATH as /c/Users/….
    const [was, at] = [before === undefined ? "" : system.places.bashPath(before), system.places.bashPath(this.at)];
    this.put(".env.sh", `${before === undefined || before.startsWith(this.at) ? "" : `[ -f ${quoted(was)} ] && . ${quoted(was)}\n`}export PATH=${quoted(at)}:"$PATH"\n`, 0o644);
    return join(this.at, ".env.sh");
  }

  /**
   * Which folder of `root` a command of an agent needs a Python for that nobody picked yet. Null = there is nothing to ask.
   */
  open(root: string, cwd: string, command: string): { folder: string; choices: PythonChoice[] } | null {
    for (const at of pythonPlaces(command, cwd)) {
      const folder = at === root || at.startsWith(`${root}${sep}`) ? at : null;
      if (folder === null) continue;
      const picked = this.pick(root, folder);
      if ("ask" in picked) return { folder: relative(root, folder), choices: picked.ask };
    }
    return null;
  }

  /** Before a command: the whole repo is not looked through again when that was done a moment ago and nothing made a new one since. */
  lookSoon(root: string, command: string): void {
    if (!this.found.has(root) || Date.now() - this.found.get(root)!.at > LOOK_AGAIN_MS) this.look(root);
    if (MAKES_ENV.test(command)) this.found.delete(root);
  }
  private readonly found = new Map<string, { at: number; all: PythonEnv[] }>();

  private allIn(root: string): PythonEnv[] {
    const known = this.found.get(root);
    if (known && Date.now() - known.at < LOOK_AGAIN_MS && known.all.every((e) => existsSync(envProgram(e.home, "python")))) return known.all;
    const all = this.search(root);
    this.found.set(root, { at: Date.now(), all });
    return all;
  }
  private search(root: string): PythonEnv[] {
    return venvsIn(root).map((rel) => envAt(root, rel)).filter((e): e is PythonEnv => e !== null && !e.broken);
  }

  private said(root: string): Map<string, string> {
    const own = this.ownOf(root);
    return new Map(this.rows(".chosen").filter(([r]) => r === own).map(([, folder = "", rel = ""]) => [folder, rel]));
  }
  private rows(file: string): string[][] {
    return readSmall(join(this.at, file)).split("\n").filter(Boolean).map((l) => l.split("\t"));
  }
  private put(name: string, text: string, mode: number): void {
    const file = join(this.at, name);
    if (existsSync(file) && readSmall(file) === text) return;
    mkdirSync(this.at, { recursive: true });
    // Whole at once: one may be running right now.
    writeFileSync(`${file}.new`, text);
    chmodSync(`${file}.new`, mode);
    renameSync(`${file}.new`, file);
  }
}

/** The folders a command line runs Python in: where the script is, else where the command is. */
export function pythonPlaces(command: string, cwd: string): string[] {
  const out: string[] = [];
  let at = cwd;
  for (const part of command.split(/&&|\|\|?|[;\n()]/)) {
    const words = part.trim().split(/\s+/).map((w) => w.replace(/^["']|["']$/g, ""));
    while (words.length > 0 && (/^\w+=/.test(words[0]!) || /^(time|nohup|exec|env|command|sudo|then|do|else|if|!)$/.test(words[0]!))) words.shift();
    const [program = "", ...rest] = words;
    if (program === "cd" || program === "pushd") at = resolve(at, (rest[0] ?? "").replace(/^~(?=\/|$)/, homedir()));
    else if (RUNS_PYTHON.test(program)) {
      let there = at;
      if (/^(python|pytest)/.test(program))
        for (const w of rest) {
          if (w === "-c" || w === "-m") break;
          const path = isAbsolute(w) ? w : join(at, w);
          const s = w.startsWith("-") ? undefined : statSync(path, { throwIfNoEntry: false });
          if (!s) continue;
          there = s.isDirectory() ? path : dirname(path);
          break;
        }
      out.push(there);
    }
  }
  return out;
}

function envAt(root: string, rel: string): PythonEnv | null {
  const home = join(root, rel);
  return existsSync(join(home, "pyvenv.cfg")) || existsSync(envBin(home)) ? { home, name: rel, broken: !existsSync(envProgram(home, "python")) } : null;
}
const quoted = (path: string) => `'${path.replaceAll("'", `'\\''`)}'`;
const names = (folder: string): string[] => {
  try {
    return readdirSync(folder);
  } catch {
    return [];
  }
};

/** What an agent is told in place of its command. The question goes through the chat's own card, so in an automation it waits in the Inbox. */
export function pythonQuestion(folder: string, repo: string, choices: readonly PythonChoice[]): { question: string; reason: string } {
  const question = `Which Python should be used in “${folder === "" ? repo : folder}”?`;
  const shown = choices.length > 4 ? [...choices.slice(0, 3), choices.at(-1)!] : choices;
  return {
    question,
    reason: `The command was not run yet: this folder has several Python environments and none on the way up from where the command runs. Don't pick one yourself. Ask the user once with mcp__user__ask (as a helper: with ${ASK_USER}), with exactly this question: ${question} And exactly these options:\n${shown.map((c) => `- ${c.name}${c.folder === "" ? "" : ` (${c.folder})`}`).join("\n")}\nThen run the same command again. The answer is remembered for this folder. A command for one service can also run in that service's folder; then nothing has to be asked.`,
  };
}
/** The choice behind an answer: its label comes back, or the user's own words name the folder. */
export const choiceIn = (answer: string, choices: readonly PythonChoice[]): PythonChoice | null =>
  choices.find((c) => answer === c.name || answer === `${c.name} (${c.folder})`) ?? choices.find((c) => c.folder !== "" && answer.includes(c.folder)) ?? choices.find((c) => answer.toLowerCase().includes(c.name.toLowerCase())) ?? null;

/**
 * Before a command of an agent: the right Python is found by it, or it is told to ask the user first. Null = it can run.
 * An answer is taken from the chat's question card, which only the user can fill in.
 */
export function pythonFirst(pythons: Pythons, store: Pick<ChatStore, "getSnapshot">, { threadId, root, cwd, command }: { threadId: string; root: string; cwd: string; command: string }): string | null {
  const at = cwd === root || cwd.startsWith(`${root}${sep}`) ? cwd : root;
  pythons.lookSoon(root, command);
  for (let tries = 0; tries < 5; tries++) {
    const open = pythons.open(root, at, command);
    if (!open) return null;
    const { question, reason } = pythonQuestion(open.folder, basename(root), open.choices);
    const answer = store
      .getSnapshot(threadId)
      ?.items.filter((i) => i.type === "user_input_request")
      .flatMap((i) => {
        const { questions = [], answers, text } = i.payload as unknown as Partial<QuestionPayload>;
        const q = questions.find((x) => x.question === question);
        return q && answers ? [(answers[q.id] ?? []).join(", ") || (text ?? "")] : [];
      })
      .at(-1);
    const choice = answer === undefined ? null : choiceIn(answer, open.choices);
    if (!choice) return reason;
    pythons.say(root, open.folder, choice.id);
  }
  return null;
}
