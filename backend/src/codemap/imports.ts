import { readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { langOf } from "./types.ts";

// Which file of the repo an import means. Null = it comes from outside, or can't be known.

const SCRIPT = ["", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts", ".d.ts", ".vue", ".svelte", "/index.ts", "/index.tsx", "/index.js", "/index.jsx", "/index.mjs"];

export class ImportPaths {
  private readonly files: ReadonlySet<string>;
  private readonly folder: string;
  /** Endings of files that are named by a part of their path: "jobs/run.py" → where it is. */
  private readonly endings = new Map<string, string[]>();
  private readonly known = new Map<string, string[]>();
  private readonly aliases: { from: string; before: string; after: string; to: string[] }[] = [];
  /** Packages of this repo itself, by name. */
  private readonly packages = new Map<string, string>();
  private readonly dart = new Map<string, string>();
  /** What each package.json asks for, by its folder. */
  private readonly needs = new Map<string, ReadonlySet<string>>();
  private go: { name: string; at: string }[] = [];

  constructor(folder: string, files: readonly string[], /** Files that say what packages are called. */ named: readonly string[]) {
    this.folder = folder;
    this.files = new Set(files);
    for (const f of files) if (/^(python|c|cpp|php|ruby)$/.test(langOf(f) ?? "")) for (let at = f; ; at = at.slice(at.indexOf("/") + 1)) {
      const all = this.endings.get(at);
      if (all) all.push(f);
      else this.endings.set(at, [f]);
      if (!at.includes("/")) break;
    }
    for (const n of named) this.name(n);
  }

  private name(path: string): void {
    let text: string;
    try {
      text = readFileSync(join(this.folder, path), "utf8");
    } catch {
      return;
    }
    const at = dirname(path) === "." ? "" : dirname(path);
    if (path.endsWith("pubspec.yaml")) {
      const name = /^name:\s*["']?([\w-]+)/m.exec(text)?.[1];
      if (name) this.dart.set(name, at);
    } else if (path.endsWith("go.mod")) {
      const name = /^module\s+(\S+)/m.exec(text)?.[1];
      if (name) this.go.push({ name, at });
    } else if (path.endsWith("package.json")) {
      try {
        const { name, ...rest } = JSON.parse(text) as { name?: unknown; dependencies?: object; devDependencies?: object };
        this.needs.set(at, new Set([...Object.keys(rest.dependencies ?? {}), ...Object.keys(rest.devDependencies ?? {})]));
        if (typeof name === "string") this.packages.set(name, at);
      } catch { /* being written */ }
    } else {
      try {
        // Comments and commas at the end are fine in there. A "/*" inside of a text such as "@/*" is none.
        const plain = text.replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, said: string | undefined) => said ?? "").replace(/,(\s*[}\]])/g, "$1");
        const { compilerOptions: o } = JSON.parse(plain) as { compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> } };
        const base = join(at, o?.baseUrl ?? ".");
        for (const [key, to] of Object.entries(o?.paths ?? {})) {
          const [before = "", after = ""] = key.split("*");
          this.aliases.push({ from: at, before, after: key.includes("*") ? after : "\0", to: to.map((t) => normalize(join(base, t))) });
        }
        if (o?.baseUrl) this.aliases.push({ from: at, before: "", after: "", to: [normalize(join(base, "*"))] });
      } catch { /* being written */ }
    }
  }

  /** Whether the project a file is in has this package; a project may be a folder of the repo. */
  has(file: string, name: string): boolean {
    for (let at = dirname(file); ; at = dirname(at)) {
      if (this.needs.get(at === "." ? "" : at)?.has(name)) return true;
      if (at === "." || at === "/") return false;
    }
  }

  /** The files it may mean. For Go that is a whole folder. */
  of(from: string, source: string): string[] {
    const key = `${dirname(from)}\0${source}\0${langOf(from)}`;
    let found = this.known.get(key);
    if (!found) this.known.set(key, (found = this.look(from, source)));
    return found;
  }

  private look(from: string, source: string): string[] {
    const here = dirname(from) === "." ? "" : dirname(from);
    switch (langOf(from)) {
      case "python":
        return this.python(here, source);
      case "dart": {
        const pack = /^package:([^/]+)\/(.*)$/.exec(source);
        const at = pack ? (this.dart.has(pack[1]!) ? join(this.dart.get(pack[1]!)!, "lib", pack[2]!) : null) : source.startsWith("dart:") ? null : join(here, source);
        return at !== null && this.files.has(at) ? [at] : [];
      }
      case "go": {
        const mod = this.go.filter((g) => source === g.name || source.startsWith(`${g.name}/`)).sort((a, b) => b.name.length - a.name.length)[0];
        if (!mod) return [];
        const at = join(mod.at, source.slice(mod.name.length + 1));
        return [...this.files].filter((f) => f.endsWith(".go") && (dirname(f) === "." ? "" : dirname(f)) === (at === "." ? "" : at));
      }
      case "c":
      case "cpp":
      case "php":
      case "ruby": {
        const name = /\.\w+$/.test(source) || langOf(from) !== "ruby" ? source : `${source}.rb`;
        const beside = normalize(join(here, name));
        if (this.files.has(beside)) return [beside];
        const all = this.endings.get(name.replace(/^(\.{1,2}\/)+/, "").replace(/^\//, "")) ?? [];
        return [...all].sort((a, b) => a.length - b.length).slice(0, 1);
      }
      case "javascript":
      case "typescript":
      case "tsx":
      case "vue":
      case "svelte":
      case "astro":
        return this.script(here, source);
      default:
        return [];
    }
  }

  private script(here: string, source: string): string[] {
    const plain = source.replace(/[?#].*$/, "");
    const fits = (at: string): string[] => {
      const path = normalize(at).replace(/\/$/, "");
      if (path.startsWith("..")) return [];
      // TypeScript lets "./a.js" mean a.ts.
      const bare = path.replace(/\.([cm]?)jsx?$/, "");
      const hit = [...SCRIPT.map((e) => path + e), ...(bare === path ? [] : [`${bare}.ts`, `${bare}.tsx`, `${bare}.mts`])].find((p) => this.files.has(p));
      return hit === undefined ? [] : [hit];
    };
    if (/^\.{1,2}(\/|$)/.test(plain)) return fits(join(here, plain));
    // The nearest tsconfig first.
    const near = this.aliases.filter((a) => a.from === "." || a.from === "" || here === a.from || here.startsWith(`${a.from}/`)).sort((a, b) => b.from.length - a.from.length || b.before.length - a.before.length);
    for (const a of near) {
      const whole = a.after === "\0";
      if (whole ? plain !== a.before : !(plain.startsWith(a.before) && plain.endsWith(a.after))) continue;
      const star = whole ? "" : plain.slice(a.before.length, plain.length - a.after.length);
      for (const to of a.to) {
        const hit = fits(to.replace("*", star));
        if (hit.length > 0) return hit;
      }
    }
    for (const [name, at] of this.packages) {
      if (plain !== name && !plain.startsWith(`${name}/`)) continue;
      const rest = plain.slice(name.length + 1);
      const hit = (rest === "" ? ["", "src", "src/index", "index", "lib"] : [rest, `src/${rest}`]).map((r) => fits(join(at, r))).find((h) => h.length > 0);
      if (hit) return hit;
    }
    // Usual without saying so: "@/components/Row", "~/lib/api", "src/lib/api"
    const usual = /^(?:@|~)\/(.+)$/.exec(plain)?.[1] ?? (plain.startsWith("src/") ? plain.slice(4) : null);
    if (usual === null) return [];
    for (let at = here; ; at = dirname(at) === "." ? "" : dirname(at)) {
      for (const in_ of ["src", "app", ""]) {
        const hit = fits(join(at, in_, usual));
        if (hit.length > 0) return hit;
      }
      if (at === "") return [];
    }
  }

  private python(here: string, source: string): string[] {
    const dots = /^\.+/.exec(source)?.[0].length ?? 0;
    const rest = source.slice(dots).replaceAll(".", "/");
    if (dots > 0) {
      let at = here;
      for (let i = 1; i < dots; i++) at = dirname(at) === "." ? "" : dirname(at);
      const base = join(at, rest);
      return [`${base}.py`, `${base}.pyi`, join(base, "__init__.py")].filter((p) => this.files.has(p)).slice(0, 1);
    }
    // From where Python is started is not known: the one that shares most of its folders is meant.
    const all = [...(this.endings.get(`${rest}.py`) ?? []), ...(this.endings.get(`${rest}/__init__.py`) ?? [])];
    // Its own ways from the top folder go before a folder deep inside that ends alike.
    const share = (p: string) => p.split("/").findIndex((part, i) => part !== here.split("/")[i]);
    const best = all.sort((a, b) => share(b) - share(a) || a.length - b.length)[0];
    // "import json" is not the file tools/json.py of somebody else's folder.
    if (best !== undefined && !rest.includes("/") && !["", here].includes(dirname(best) === "." ? "" : dirname(best)) && !/^(src|app|lib)$/.test(dirname(best)) && !best.endsWith(`${rest}/__init__.py`)) return [];
    return best === undefined ? [] : [best];
  }
}
