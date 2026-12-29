import { dirname } from "node:path";
import { ImportPaths } from "./imports.ts";
import type { Bring, MapStore, Sym, Use } from "./store.ts";
import { isTestFile, langOf } from "./types.ts";

const DEEPEST = 6;
const OWN = new Set(["this", "self", "cls", "super", "super()"]);

export interface User {
  use: Use;
  /** False = it has this name, and what it is called on is not known. */
  sure: boolean;
}

/** One state of a folder: which one is meant when a file says a name. Made again when a file changes. */
export class View {
  readonly folder: number;
  readonly paths: ImportPaths;
  readonly byId = new Map<number, Sym>();
  readonly byFile = new Map<string, Sym[]>();
  readonly byName = new Map<string, Sym[]>();
  private readonly imports = new Map<string, Bring[]>();
  /** Who imports which file. */
  private users: Map<string, Set<string>> | null = null;
  private readonly store: MapStore;
  private readonly folders = new Map<string, string[]>();
  readonly files: ReadonlySet<string>;
  private counts: Map<string, number> | null = null;

  constructor(store: MapStore, folder: number, root: string, named: readonly string[]) {
    this.store = store;
    this.folder = folder;
    const files = store.files(folder).map((f) => f.path);
    this.files = new Set(files);
    for (const f of files) push(this.folders, dirname(f), f);
    this.paths = new ImportPaths(root, files, named);
    for (const s of store.symbols(folder)) {
      // Files with the same content share their symbols; what one stands in is the same in each.
      this.byId.set(s.id, s);
      push(this.byFile, s.path, s);
      push(this.byName, s.name, s);
    }
    for (const i of store.imports(folder)) push(this.imports, i.path, i);
  }

  named(name: string): Sym[] {
    return this.store.named(this.folder, name);
  }

  search(words: string, most: number): Sym[] {
    return this.store.search(this.folder, words, most);
  }

  docOf(path: string): string {
    return this.store.all<{ doc: string }>("SELECT b.doc FROM files f JOIN blobs b ON b.id = f.blob WHERE f.folder = ? AND f.path = ?", this.folder, path)[0]?.doc ?? "";
  }

  routes(): Sym[] {
    return [...this.byFile.values()].flatMap((all) => all.filter((s) => s.kind === "route" && !isTestFile(s.path)));
  }

  /** How many files name it, its own too. */
  countAll(name: string): number {
    this.counts ??= new Map(this.store.all<{ name: string; n: number }>("SELECT u.name, COUNT(*) AS n FROM (SELECT DISTINCT name, blob FROM uses) u WHERE u.blob IN (SELECT blob FROM files WHERE folder = ?) GROUP BY u.name", this.folder).map((r) => [r.name, r.n]));
    return this.counts.get(name) ?? 0;
  }

  /** Without its own. */
  countFiles(name: string, own: string): number {
    const n = this.countAll(name);
    return n > 0 && this.store.usesIn(this.folder, own).some((u) => u.name === name) ? n - 1 : n;
  }

  importsOf(path: string): readonly Bring[] {
    return this.imports.get(path) ?? [];
  }

  /** The files an import means; for Python also "from jobs import run" where run is a file. */
  filesOf(i: Bring): string[] {
    if (i.from === "=") return [i.path];
    if (langOf(i.path) === "python" && i.name !== "*") {
      const inside = this.paths.of(i.path, i.from.endsWith(".") ? `${i.from}${i.name}` : `${i.from}.${i.name}`);
      if (inside.length > 0) return inside;
    }
    return this.paths.of(i.path, i.from);
  }

  importersOf(path: string): string[] {
    if (!this.users) {
      this.users = new Map();
      for (const list of this.imports.values()) for (const i of list) for (const f of i.from === "=" ? [] : this.filesOf(i)) {
        const all = this.users.get(f) ?? new Set();
        this.users.set(f, all.add(i.path));
      }
    }
    return [...(this.users.get(path) ?? [])].filter((p) => p !== path).sort();
  }

  /** What a file hands out under a name, also when it only hands it on. */
  private handed(path: string, name: string, deep = 0): Sym[] {
    if (deep > DEEPEST) return [];
    const own = (this.byFile.get(path) ?? []).filter((s) => s.parent === null && s.name === name && s.kind !== "route");
    if (own.length > 0) return own;
    for (const i of this.importsOf(path)) {
      if (!i.out || (i.as !== name && i.as !== "*")) continue;
      for (const f of this.filesOf(i)) {
        if (f === path && i.name === name) continue;
        const hit = this.handed(f, i.as === "*" ? name : i.name, deep + 1);
        if (hit.length > 0) return hit;
      }
    }
    return [];
  }

  private inside(all: readonly Sym[], name: string, deep = 0): Sym[] {
    const hit = all.flatMap((s) => (this.byFile.get(s.path) ?? []).filter((c) => c.parent === s.id && c.name === name && c.kind !== "route"));
    if (hit.length > 0 || deep > DEEPEST) return hit;
    // From the class it extends.
    const above = all.filter((s) => s.kind !== "constant").flatMap((s) => this.store.usesIn(this.folder, s.path).filter((u) => u.by === s.id && u.how === "extends").flatMap((u) => this.meant(u) ?? [])).filter((s) => !all.includes(s));
    return above.length === 0 ? [] : this.inside(above, name, deep + 1);
  }

  /** The class or object it stands in. */
  private around(id: number | null): Sym | null {
    for (let at = id === null ? undefined : this.byId.get(id); at; at = at.parent === null ? undefined : this.byId.get(at.parent)) if (/^(class|widget|enum|interface|constant)$/.test(at.kind)) return at;
    return null;
  }

  /** Whom a name means. Empty = something from outside. Null = can't be known from the text. */
  meant(use: Use): Sym[] | null {
    const { path, name, on } = use;
    const imports = this.importsOf(path);
    if (on === "") {
      const here = (this.byFile.get(path) ?? []).filter((s) => s.name === name && s.kind !== "method" && s.kind !== "route");
      const near = here.filter((s) => s.parent !== null && this.isInside(use.by, s.parent));
      if (near.length > 0) return near;
      const top = here.filter((s) => s.parent === null);
      if (top.length > 0) return top;
      const named = imports.find((i) => i.as === name && i.name !== "*");
      if (named) return this.filesOf(named).flatMap((f) => this.handed(f, named.name)).slice(0, 4);
      for (const i of imports) if (i.as === "*") for (const f of this.filesOf(i)) {
        const hit = this.handed(f, name);
        if (hit.length > 0) return hit;
      }
      // Files of one Go package, and of one Dart library, see each other.
      const lang = langOf(path);
      if (lang === "go") return (this.folders.get(dirname(path)) ?? []).filter((f) => f.endsWith(".go")).flatMap((f) => this.handed(f, name));
      if (lang === "dart") for (const f of this.importersOf(path)) if (this.importsOf(f).some((i) => i.out && this.filesOf(i).includes(path))) {
        const hit = this.handed(f, name);
        if (hit.length > 0) return hit;
      }
      return [];
    }
    if (OWN.has(on) || (langOf(path) === "go" && on.length <= 3 && this.receives(use.by, on))) {
      const own = langOf(path) === "go" ? null : this.around(use.by);
      const hit = own ? this.inside([own], name) : [];
      return hit.length > 0 ? hit : null;
    }
    // api.users.save: `api` was imported, the rest hangs on it.
    const [first = "", ...rest] = on.split(".");
    const whole = imports.find((i) => i.as === on) ?? imports.find((i) => i.as === first);
    if (whole) {
      const files = this.filesOf(whole);
      if (files.length === 0) return [];
      const steps = whole.as === on ? [] : rest;
      const isFile = whole.name === "*" || (langOf(path) === "python" && files.every((f) => this.handed(f, whole.name).length === 0));
      if (isFile && steps.length === 0) return files.flatMap((f) => this.handed(f, name));
      const start = files.flatMap((f) => (isFile ? this.handed(f, steps.shift() ?? "") : this.handed(f, whole.name)));
      return steps.length === 0 && start.length > 0 ? orUnknown(this.inside(start, name)) : null;
    }
    if (rest.length === 0) {
      const start = this.meant({ ...use, name: first, on: "" }) ?? [];
      if (start.length > 0) return orUnknown(this.inside(start, name));
    }
    return null;
  }

  private receives(by: number | null, name: string): boolean {
    const s = by === null ? undefined : this.byId.get(by);
    return s?.kind === "method" && s.note.startsWith(`(${name} `);
  }

  private isInside(id: number | null, of: number): boolean {
    for (let at = id; at !== null; at = this.byId.get(at)?.parent ?? null) if (at === of) return true;
    return false;
  }

  /** All that use it, by any name it was imported as. */
  usersOf(s: Sym): User[] {
    const seen = new Set<string>();
    const out: User[] = [];
    const take = (uses: readonly Use[]) => {
      for (const use of uses) {
        const key = `${use.path}:${use.line}:${use.by}:${use.how}:${use.name}`;
        // Itself: a function that calls itself.
        if (seen.has(key) || (use.by === s.id && use.path === s.path)) continue;
        const who = this.meant(use);
        const sure = who?.some((w) => w.id === s.id && w.path === s.path) === true;
        // Called on something of an unknown kind: only what stands in a class can be meant.
        if (!sure && !(who === null && s.parent !== null && s.kind !== "constant")) continue;
        seen.add(key);
        out.push({ use, sure });
      }
    };
    // Also by the names it was imported or handed on as.
    const names = new Set([s.name]);
    for (let more = s.parent === null; more; ) {
      more = false;
      for (const list of this.imports.values()) for (const i of list) {
        if (i.as === "" || i.as === "*" || names.has(i.as) || (!names.has(i.name) && i.name !== "default")) continue;
        if (!this.filesOf(i).some((f) => this.handed(f, i.name).some((h) => h.id === s.id && h.path === s.path))) continue;
        names.add(i.as);
        more = true;
      }
    }
    for (const name of names) take(this.store.usesOf(this.folder, name));
    // Only one is called that, so it is most likely the one.
    const only = (this.byName.get(s.name) ?? []).filter((o) => o.kind !== "route").length === 1;
    return out.map((u) => (u.sure || !only || COMMON.has(s.name) ? u : { ...u, sure: true })).sort((a, b) => Number(b.sure) - Number(a.sure));
  }

  /** What it uses of this repo, with what stands inside of it. */
  usedBy(s: Sym): Sym[] {
    const out = new Map<string, Sym>();
    for (const u of this.store.usesIn(this.folder, s.path)) {
      if (!this.isInside(u.by, s.id)) continue;
      let who = this.meant(u);
      if (who === null && !COMMON.has(u.name)) {
        const all = (this.byName.get(u.name) ?? []).filter((o) => o.kind === "method");
        who = all.length === 1 ? all : [];
      }
      for (const w of who ?? []) if (w.id !== s.id && !this.isInside(w.id, s.id)) out.set(`${w.path}:${w.id}`, w);
    }
    return [...out.values()];
  }
}

/** Every list, map and stream has these. */
const COMMON = new Set("get set add has map filter find forEach push pop then catch run call apply send close open read write delete remove update save load start stop init create list items keys values next join split append extend format index count copy clear test exec toString build dispose emit on off end".split(" "));
const orUnknown = (all: Sym[]): Sym[] | null => (all.length === 0 ? null : all);
function push<T>(map: Map<string, T[]>, key: string, one: T): void {
  const all = map.get(key);
  if (all) all.push(one);
  else map.set(key, [one]);
}
