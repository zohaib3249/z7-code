import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import type { PreviewCommand } from "../../../shared/work.ts";
import { AppError } from "../lib/errors.ts";

/** Lock files, and who writes them. */
const LOCKS = [
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
  ["package-lock.json", "npm"],
  ["npm-shrinkwrap.json", "npm"],
] as const;
type Manager = (typeof LOCKS)[number][1];
const INSTALL: Record<Manager, string[]> = { pnpm: ["pnpm", "install"], yarn: ["yarn", "install"], bun: ["bun", "install"], npm: ["npm", "install"] };

/** Programs that show a page, and how they are told the port. */
const TOOLS: readonly { is: RegExp; port: (n: string) => string[] }[] = [
  { is: /\bvite\b(?!\s+build)|\bastro\b|\bnuxi?\b|\breact-router\s+dev\b|\bremix\s+vite:dev\b|\bvinxi\b|\brsbuild\b|\brspack\b|\bng\s+serve\b|\bvue-cli-service\s+serve\b|\bwebpack(-dev-server|\s+serve)\b|\bdocusaurus\s+start\b/, port: (n) => ["--port", n] },
  { is: /\bnext\b(?!\s+(build|lint))|\bgatsby\s+develop\b|\bparcel\b|\bstorybook\s+dev\b/, port: (n) => ["-p", n] },
  { is: /\bhttp-server\b/, port: (n) => ["-p", n] },
  { is: /\blive-server\b|\beleventy\b.*--serve/, port: (n) => [`--port=${n}`] },
  // They look at PORT.
  { is: /\breact-scripts\s+start\b|\bserve\b|\bbrowser-sync\b|\bexpo\s+start\b|\bsvelte-kit\b/, port: () => [] },
];
const SCRIPTS = ["dev", "start", "serve", "develop", "dev:web", "web", "storybook"];
const PAGE_LIBRARY = /^(react|react-dom|vue|svelte|preact|solid-js|@angular\/core|next|nuxt|astro|vite|gatsby|lit)$/;

interface Package {
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}
function readPackage(folder: string): Package | null {
  try {
    const path = join(folder, "package.json");
    return statSync(path).size > 1024 * 1024 ? null : (JSON.parse(readFileSync(path, "utf8")) as Package);
  } catch {
    return null;
  }
}

/** The nearest one going up, not further than `root`. */
export function lockOf(root: string, folder: string): { folder: string; file: string | null; manager: Manager } {
  for (let at = folder; ; at = dirname(at)) {
    const lock = LOCKS.find(([file]) => existsSync(join(at, file)));
    if (lock) return { folder: at, file: lock[0], manager: lock[1] };
    if (at === root || !at.startsWith(root)) return { folder, file: null, manager: "npm" };
  }
}
export const installCommand = (manager: Manager): string[] => INSTALL[manager];

export interface Guess {
  command: string;
  folder: string;
  /** 35 and more = it looks like a page. */
  score: number;
}
const NOT_HERE = /(^|\/)(node_modules|test|tests|fixtures|__tests__|dist|build|vendor|site-packages|__pycache__)\//;

/** What most likely shows a page, the best first. `files` = names of files, from `root`. */
export function guessAll(root: string, files: readonly string[]): Guess[] {
  const found: Guess[] = [];
  const near = files.filter((f) => f.split("/").length <= 4 && !NOT_HERE.test(f));
  const folderOf = (f: string) => (dirname(f) === "." ? "" : dirname(f));
  const pages: Guess[] = [];
  for (const f of near) {
    // Git still names what was just deleted.
    if (!APP_FILE.test(f) || !existsSync(join(root, f))) continue;
    const name = f.split("/").at(-1)!;
    const folder = folderOf(f);
    const deep = folder === "" ? 0 : folder.split("/").length;
    if (name === "package.json") {
      const pack = readPackage(join(root, folder));
      if (typeof pack?.scripts !== "object" || pack.scripts === null) continue;
      const { manager } = lockOf(repoAbove(root, join(root, folder)), join(root, folder));
      const shows = Object.keys({ ...pack.dependencies, ...pack.devDependencies }).some((d) => PAGE_LIBRARY.test(d));
      SCRIPTS.forEach((script, at) => {
        const text = pack.scripts![script];
        if (typeof text !== "string") return;
        const page = TOOLS.some((t) => t.is.test(text));
        found.push({ command: `${manager} run ${script}`, folder, score: (page ? 100 : shows && at < 4 ? 60 : 10) - at - deep * 3 });
      });
    } else if (name === "manage.py") found.push({ command: "python manage.py runserver {port}", folder, score: 70 - deep * 3 });
    else if (f.endsWith("bin/rails")) found.push({ command: "bin/rails server -p {port}", folder: folder.replace(/\/?bin$/, ""), score: 70 - deep * 3 });
    else if (name.endsWith(".py")) {
      const app = pythonApp(root, f);
      if (app && !near.includes(join(app.folder, "manage.py"))) found.push({ ...app, score: app.score - deep * 3 });
    } else pages.push({ command: "", folder, score: 50 - deep * 3 });
  }
  // Of a page that is built or sent by a program, it is only a part.
  const above = (folder: string) => near.includes(join(folder, "package.json")) || found.some((g) => g.score >= 35 && (folder === g.folder || g.folder === "" ? folder === g.folder : folder.startsWith(`${g.folder}/`)));
  found.push(...pages.filter((p) => !above(p.folder)));
  return found.sort((a, b) => b.score - a.score || a.folder.localeCompare(b.folder)).filter((g, i, all) => all.findIndex((o) => o.command === g.command && o.folder === g.folder) === i);
}
/** What says that an app is in this folder. */
export const APP_FILE = /(^|\/)(package\.json|manage\.py|index\.html|bin\/rails|(app|main|server|api|web|asgi|wsgi|run|streamlit_app|dashboard)\.py)$/;

/** The nearest folder going up with a repo of its own: what lies above belongs to another one. */
export function repoAbove(root: string, folder: string): string {
  for (let at = folder; at.startsWith(`${root}${sep}`); at = dirname(at)) if (existsSync(join(at, ".git"))) return at;
  return root;
}

/** A single file that is a web app of Python, by what is in it. */
function pythonApp(root: string, file: string): Guess | null {
  const path = join(root, file);
  if (statSync(path).size > 512 * 1024) return null;
  const text = readFileSync(path, "utf8");
  const name = file.split("/").at(-1)!;
  if (/^\s*(import streamlit|from streamlit)\b/m.test(text)) return { command: `python -m streamlit run ${name} --server.port {port} --server.headless true`, folder: dirname(file) === "." ? "" : dirname(file), score: 68 };
  // In a package it is named from above it, or its own imports fail.
  let folder = dirname(path);
  let module = name.slice(0, -3);
  while (folder !== root && existsSync(join(folder, "__init__.py"))) {
    module = `${folder.split("/").at(-1)}.${module}`;
    folder = dirname(folder);
  }
  const at = folder === root ? "" : folder.slice(root.length + 1);
  const asgi = /^(\w+)\s*(?::[^=\n]+)?=\s*(?:\w+\.)?(?:FastAPI|Starlette|Quart|Litestar)\(/m.exec(text)?.[1];
  if (asgi) return { command: `python -m uvicorn ${module}:${asgi} --port {port}`, folder: at, score: 55 };
  const flask = /^(\w+)\s*(?::[^=\n]+)?=\s*(?:\w+\.)?Flask\(/m.exec(text)?.[1];
  if (flask || /^def create_app\(/m.test(text)) return { command: `python -m flask --app ${module}${flask && flask !== "app" ? `:${flask}` : ""} run --port {port}`, folder: at, score: 60 };
  if (/\b(uvicorn\.run|web\.run_app|HTTPServer)\(/.test(text) && /__main__/.test(text)) return { command: `python ${name}`, folder: dirname(file) === "." ? "" : dirname(file), score: 45 };
  return null;
}

/** The best ones as commands. `hasPage` is false when nothing looks like a page. */
export function guessCommands(root: string, files: readonly string[]): { guesses: PreviewCommand[]; hasPage: boolean } {
  const found = guessAll(root, files);
  return { guesses: found.slice(0, 6).map(({ command, folder }) => ({ command, folder, port: null, withFiles: true })), hasPage: (found[0]?.score ?? 0) >= 35 };
}

/** `a "b c"` → ["a", "b c"]. It is started as it is, not through a shell. */
export function wordsOf(command: string): string[] {
  if (command.length > 500 || /[\n\0]/.test(command)) throw new AppError("bad_request", "Write one command on one line.");
  const words: string[] = [];
  let word: string | null = null;
  let quote = "";
  for (const c of command) {
    if (quote !== "") {
      if (c === quote) quote = "";
      else word += c;
    } else if (c === '"' || c === "'") [quote, word] = [c, word ?? ""];
    else if (/\s/.test(c)) {
      if (word !== null) words.push(word);
      word = null;
    } else if (/[&|;<>`$()]/.test(c)) throw new AppError("bad_request", `Write one command without ${c}. For something longer, put it into a script in package.json and start that.`);
    else word = (word ?? "") + c;
  }
  if (quote !== "") throw new AppError("bad_request", `The ${quote} is not closed.`);
  if (word !== null) words.push(word);
  return words;
}

/** Programs of Python that show a page, where they are when nobody says a port, and how they are told one. */
const SERVERS: readonly { is: RegExp; usual: number; port: (n: string) => string[] }[] = [
  { is: /\brunserver\b/, usual: 8000, port: (n) => [n] },
  { is: /\bstreamlit\s+run\b/, usual: 8501, port: (n) => ["--server.port", n] },
  { is: /\bflask\b.*\brun\b/, usual: 5000, port: (n) => ["--port", n] },
  { is: /\b(uvicorn|fastapi\s+(dev|run)|quart\b.*\brun)\b/, usual: 8000, port: (n) => ["--port", n] },
  { is: /\b(gunicorn|hypercorn)\b/, usual: 8000, port: (n) => ["--bind", `127.0.0.1:${n}`] },
  { is: /\bdaphne\b/, usual: 8000, port: (n) => ["-p", n] },
  { is: /\bmkdocs\s+serve\b/, usual: 8000, port: (n) => ["-a", `localhost:${n}`] },
  { is: /\bhttp\.server\b/, usual: 8000, port: (n) => [n] },
];

/** Does this program, by its words, show a page? A script of package.json is looked up. */
export function showsPage(words: readonly string[], folder: string): boolean {
  const text = textOf(words, folder);
  return SERVERS.some((s) => s.is.test(text)) || TOOLS.some((t) => t.is.test(text));
}
function textOf(words: readonly string[], folder: string): string {
  const pack = /^(npm|pnpm|yarn|bun)$/.test(words[0] ?? "") ? readPackage(folder) : null;
  const script = words.slice(1).find((w) => typeof pack?.scripts?.[w] === "string");
  return `${words.join(" ")}${script === undefined ? "" : ` ${pack!.scripts![script]}`}`;
}

/** The port in the words of a program, and the same words with another one. `move` is null when it can't be told one. */
export function portIn(words: readonly string[], folder: string): { port: number | null; move: ((n: number) => string[]) | null } {
  const put = (at: number, text: string) => (n: number) => words.map((w, i) => (i === at ? text.replace("{port}", String(n)) : w));
  for (let i = 0; i < words.length; i++) {
    const [w, next = ""] = [words[i]!, words[i + 1]];
    const near = /^(--port|--server\.port|-p|-b|--bind|-a|--dev-addr|-l|--listen)(?:=(.+))?$/.exec(w);
    const value = near ? (near[2] ?? next) : i > 0 && /^(runserver|http\.server)$/.test(words[i - 1]!) ? w : "";
    const m = /^((?:.*:)?)(\d{2,5})$/.exec(value);
    if (m) return { port: Number(m[2]), move: near?.[2] === undefined ? put(near ? i + 1 : i, `${m[1]}{port}`) : put(i, `${near[1]}=${m[1]}{port}`) };
  }
  const text = textOf(words, folder);
  const server = SERVERS.find((s) => s.is.test(text));
  if (server) {
    if (words[0] === "npm" || words[0] === "pnpm" || words[0] === "yarn") return { port: usualPort(words.join(" "), folder), move: null };
    const at = words.findIndex((w) => /^(runserver|http\.server)$/.test(w));
    // Its number stands right behind it, before other options.
    return { port: server.usual, move: (n) => (at >= 0 ? [...words.slice(0, at + 1), ...server.port(String(n)), ...words.slice(at + 1)] : [...words, ...server.port(String(n))]) };
  }
  let port: number | null = null;
  try {
    port = usualPort(words.join(" "), folder);
  } catch {
    // words that can't be written as one command
  }
  const tool = TOOLS.find((t) => t.is.test(text));
  if (!tool) return { port, move: null };
  const told = (n: number) => {
    try {
      return withPort(words.join(" "), folder, n);
    } catch {
      return [...words];
    }
  };
  // `react-scripts` and the like look at PORT.
  return { port, move: tool.port("1").length === 0 || told(1).length > words.length ? told : null };
}

/** Where it is when nobody says a port. Null = not known. */
const USUAL: readonly [RegExp, number][] = [
  [/\bstreamlit\b/, 8501],
  [/\bflask\b/, 5000],
  [/\b(uvicorn|gunicorn|daphne|hypercorn)\b/, 8000],
  [/\b(next|nuxi?|react-scripts|remix|rsbuild|docusaurus|serve|browser-sync)\b/, 3000],
  [/\b(vite|react-router\s+dev|vinxi)\b/, 5173],
  [/\bastro\b/, 4321],
  [/\bng\s+serve\b/, 4200],
  [/\bgatsby\b|\bmanage\.py\b/, 8000],
  [/\b(vue-cli-service|webpack|rspack|http-server|live-server|eleventy)\b/, 8080],
  [/\bparcel\b/, 1234],
  [/\bstorybook\b/, 6006],
];
/** The port this page has outside of the preview: its own code may have it written in it. */
export function usualPort(command: string, folder: string): number | null {
  const words = wordsOf(command);
  const pack = readPackage(folder);
  const script = words.find((w) => pack?.scripts?.[w] !== undefined);
  const text = script === undefined ? command : `${command} ${pack!.scripts![script]}`;
  const said = /(?:--port|\s-p)[\s=](\d{2,5})\b|\bPORT=(\d{2,5})\b/.exec(text);
  if (said) return Number(said[1] ?? said[2]);
  if (/\bvite\b/.test(text))
    for (const end of ["ts", "js", "mts", "mjs", "cts", "cjs"]) {
      const path = join(folder, `vite.config.${end}`);
      if (!existsSync(path) || statSync(path).size > 256 * 1024) continue;
      // The first one in `server`; a port of a server behind it has an address around it.
      const port = /\bserver\s*:\s*\{[\s\S]*?\bport\s*:\s*(\d{2,5})\b/.exec(readFileSync(path, "utf8"))?.[1];
      if (port !== undefined) return Number(port);
    }
  return USUAL.find(([is]) => is.test(text))?.[1] ?? null;
}

/** With the port in it, where the program wants it. */
export function withPort(command: string, folder: string, port: number): string[] {
  const words = wordsOf(command);
  const n = String(port);
  if (command.includes("{port}")) return words.map((w) => w.replaceAll("{port}", n));
  const [program = "", ...rest] = words;
  if (["npm", "pnpm", "yarn", "bun"].includes(program)) {
    const script = rest[0] === "run" ? rest[1] : rest[0] === "start" || program !== "npm" ? rest[0] : undefined;
    const text = script === undefined ? undefined : readPackage(folder)?.scripts?.[script];
    // Of several programs in one script, the wrong one could get it.
    if (typeof text !== "string" || /[&|;]|\b(concurrently|turbo|nx|lerna|run-[ps]|npm-run-all)\b/.test(text) || /--port|\s-p[\s=]/.test(text)) return words;
    const more = TOOLS.find((t) => t.is.test(text))?.port(n) ?? [];
    return more.length === 0 ? words : [...words, ...(program === "npm" ? ["--"] : []), ...more];
  }
  if (/--port|\s-p[\s=]/.test(command)) return words;
  return [...words, ...(TOOLS.find((t) => t.is.test(command))?.port(n) ?? [])];
}
