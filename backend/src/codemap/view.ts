import { dirname } from "node:path";
import { ImportPaths } from "./imports.ts";
import type { Bring, MapStore, Sym, Use } from "./store.ts";
import { Apis, type Api, keyOf } from "./apis.ts";
import { Data } from "./data.ts";
import { groupsOf } from "./groups.ts";
import { DIMS } from "./meaning.ts";
import { FAMILY, isTestFile, langOf } from "./types.ts";

const DEEPEST = 6;
/** So many files are looked at in one go. */
const PIECE = 200;
const OWN = new Set(["Self", "static", "parent", "base", "this", "self", "cls", "super", "super()"]);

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
  private shaped: Data | null = null;
  private meaning: { all: Int8Array; who: Sym[] } | null = null;
  private readonly inFile = new Map<string, readonly Use[]>();
  private readonly folders = new Map<string, string[]>();
  readonly files: ReadonlySet<string>;
  /** Files that name the packages of a project. */
  readonly manifests: readonly string[];
  private counts: Map<string, number> | null = null;
  private routing: Apis | null = null;
  private based: Map<string, string[]> | null = null;
  /** Made by groups.ts. */
  groups: { name: string; all: Sym[] }[] | null = null;
  /** Methods written beside their type: Go, Rust, and C++ in another file. */
  private beside: Map<string, Sym[]> | null = null;

  /** With all that a page asks for first. It takes a moment in a big repo, so others get their turn between two pieces. */
  static *inPieces(store: MapStore, folder: number, root: string, named: readonly string[]): Generator<void, View, void> {
    const files = store.files(folder).map((f) => f.path);
    const symbols: Sym[][] = [];
    const imports: Bring[][] = [];
    for (let i = 0; i < files.length; i += PIECE) {
      const range = [files[i]!, files[Math.min(files.length, i + PIECE) - 1]!] as const;
      symbols.push(store.symbols(folder, "f.path BETWEEN ? AND ?", ...range));
      imports.push(store.imports(folder, "f.path BETWEEN ? AND ?", ...range));
      yield;
    }
    const view = new View(store, folder, root, named, { symbols: symbols.flat(), imports: imports.flat() });
    yield;
    void view.addresses;
    yield;
    view.linked();
    yield;
    yield* view.counting();
    groupsOf(view);
    yield;
    return view;
  }

  constructor(store: MapStore, folder: number, root: string, named: readonly string[], known?: { symbols: readonly Sym[]; imports: readonly Bring[] }) {
    this.store = store;
    this.manifests = named.filter((n) => !/[tj]sconfig|libs\.versions/.test(n));
    this.folder = folder;
    const files = store.files(folder).map((f) => f.path);
    this.files = new Set(files);
    for (const f of files) push(this.folders, dirname(f), f);
    this.paths = new ImportPaths(root, files, named);
    for (const s of known?.symbols ?? store.symbols(folder)) {
      // Files with the same content share their symbols; what one stands in is the same in each.
      this.byId.set(s.id, s);
      push(this.byFile, s.path, s);
      push(this.byName, s.name, s);
    }
    for (const i of known?.imports ?? store.imports(folder)) push(this.imports, i.path, i);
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

  /** Everything that answers under an address, and who asks for it. */
  get addresses(): Apis {
    return (this.routing ??= new Apis(this, this.store.joins(this.folder), this.store.texts(this.folder), this.store.usesHow(this.folder, "asks")));
  }

  /** What the APIs take and give. */
  get data(): Data {
    return (this.shaped ??= new Data(this, this.store.shapes(this.folder)));
  }

  /** The names of fields each place reads. */
  fieldsRead(): { path: string; by: number | null; names: string }[] {
    return this.store.reads(this.folder);
  }

  /** What everything means, one after the other. */
  means(): { all: Int8Array; who: readonly Sym[] } {
    if (!this.meaning) {
      const rows = this.store.means(this.folder);
      const at = new Map([...this.byFile.values()].flat().map((s) => [keyOf(s), s]));
      const all = new Int8Array(rows.length * DIMS);
      const who: Sym[] = [];
      for (const r of rows) {
        const s = at.get(keyOf(r));
        if (!s) continue;
        all.set(new Int8Array(r.mean.buffer, r.mean.byteOffset, DIMS), who.length * DIMS);
        who.push(s);
      }
      this.meaning = { all, who };
    }
    return this.meaning;
  }

  /** Kept: walking from page to page comes by the same files again and again. */
  private usesInFile(path: string): readonly Use[] {
    let all = this.inFile.get(path);
    if (!all) this.inFile.set(path, (all = this.store.usesIn(this.folder, path)));
    return all;
  }

  /** What stands in it uses, only where it is sure. Not through "asks". */
  directly(s: Sym): Sym[] {
    const out = new Map<string, Sym>();
    for (const u of this.usesInFile(s.path)) if (u.how !== "asks" && this.isInside(u.by, s.id)) for (const w of this.meant(u) ?? []) if (w.id !== s.id && !this.isInside(w.id, s.id)) out.set(keyOf(w), w);
    return [...out.values()];
  }

  apis(): readonly Api[] {
    return this.addresses.all;
  }

  /** The addresses of a route or of the function that answers. */
  apisOf(s: Sym): readonly Api[] {
    return this.addresses.of.get(keyOf(s)) ?? [];
  }

  /** Which file asks which one. */
  askLinks(): [string, string][] {
    const seen = new Set<string>();
    return this.apis().flatMap((a) => {
      const to = a.handlers[0]?.path ?? a.file;
      return a.users.flatMap((u) => {
        const key = `${u.path}\0${to}`;
        if (u.path === to || seen.has(key)) return [];
        seen.add(key);
        return [[u.path, to] as [string, string]];
      });
    });
  }

  /** The project of this file has this package. */
  uses(file: string, name: string): boolean {
    return this.paths.has(file, name);
  }

  /** What each class extends, by its last name. */
  bases(): ReadonlyMap<string, string[]> {
    if (!this.based) {
      this.based = new Map();
      for (const u of this.store.usesHow(this.folder, "extends")) if (u.by !== null) push(this.based, `${u.path}\0${u.by}`, u.name);
    }
    return this.based;
  }

  /** How many files name it, its own too. */
  countAll(name: string): number {
    if (!this.counts) for (const _ of this.counting());
    return this.counts!.get(name) ?? 0;
  }
  private *counting(): Generator<void, void, void> {
    const blobs = [...new Set(this.store.files(this.folder).map((f) => f.blob))];
    const counts = new Map<string, number>();
    for (let i = 0; i < blobs.length; i += PIECE) {
      for (const name of this.store.namesIn(blobs.slice(i, i + PIECE))) counts.set(name, (counts.get(name) ?? 0) + 1);
      yield;
    }
    this.counts = counts;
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

  private linked(): Map<string, Set<string>> {
    if (this.users) return this.users;
    const users = (this.users = new Map<string, Set<string>>());
    const link = (by: string, to: string) => by !== to && users.set(to, (users.get(to) ?? new Set()).add(by));
    for (const list of this.imports.values()) for (const i of list) for (const f of i.from === "=" ? [] : this.filesOf(i)) link(i.path, f);
    // Where a name counts everywhere, a file uses another one by naming what is in it.
    for (const { path, name, on } of this.store.namesUsed(this.folder, Object.keys(FAMILY))) {
      const first = on === "" ? name : on.replace(/^:/, "").split(".")[0]!;
      for (const s of this.near(path, first)) link(path, s.path);
    }
    return users;
  }

  importersOf(path: string): string[] {
    return [...(this.linked().get(path) ?? [])].sort();
  }

  /** The files it uses. */
  usedFiles(path: string): string[] {
    return [...this.linked()].flatMap(([to, by]) => (by.has(path) ? [to] : [])).sort();
  }

  /** In these languages a name is not tied to a file: the one that is closest. */
  private near(path: string, name: string): Sym[] {
    const family = FAMILY[langOf(path)!];
    if (!family) return [];
    const all = (this.byName.get(name) ?? []).filter((s) => s.kind !== "method" && s.kind !== "route" && FAMILY[langOf(s.path)!] === family && (s.parent === null || s.kind !== "constant"));
    if (all.length < 2) return all;
    const from = this.importsOf(path).filter((i) => i.as === name || i.name === "*").flatMap((i) => i.from.split(/[./\\:]+/));
    const mine = path.split("/");
    const worth = (s: Sym) => {
      const parts = s.path.split("/");
      let share = 0;
      while (share < mine.length - 1 && parts[share] === mine[share]) share++;
      return (s.path === path ? 1000 : 0) + (dirname(s.path) === dirname(path) ? 100 : 0) + parts.filter((p) => from.includes(p.replace(/\.\w+$/, ""))).length * 20 + share - (isTestFile(s.path) ? 50 : 0);
    };
    const best = Math.max(...all.map(worth));
    return all.filter((s) => worth(s) === best).slice(0, 3);
  }

  /** What a file hands out under a name, also when it only hands it on. */
  handed(path: string, name: string, deep = 0): Sym[] {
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
    const hit = all.flatMap((s) => (this.byFile.get(s.path) ?? []).filter((c) => c.parent === s.id && c.name === name && c.kind !== "route").concat(s.kind === "constant" ? [] : this.besideOf(s, name)));
    if (hit.length > 0 || deep > DEEPEST) return hit;
    // const api = { users: usersApi, ...base }
    const kept = all.filter((s) => s.kind === "constant").flatMap((s) => {
      const parent = s.parent === null ? null : this.byId.get(s.parent);
      const whole = parent ? `${parent.name}.${s.name}` : s.name;
      const mine = (this.byBrought(s.path).get(`${whole}.${name}`) ?? []).flatMap((i) => this.said(s.path, i.name));
      return mine.length > 0 ? mine : (this.byBrought(s.path).get(`${whole}.*`) ?? []).flatMap((i) => this.inside(this.said(s.path, i.name).filter((o) => o.id !== s.id), name, deep + 1));
    });
    if (kept.length > 0) return kept;
    // From the class it extends.
    const above = all.filter((s) => s.kind !== "constant").flatMap((s) => this.usesInFile(s.path).filter((u) => u.by === s.id && u.how === "extends").flatMap((u) => this.meant(u) ?? [])).filter((s) => !all.includes(s));
    return above.length === 0 ? [] : this.inside(above, name, deep + 1);
  }

  private readonly brought = new Map<string, Map<string, Bring[]>>();
  /** What the objects of a file only hand on. */
  private byBrought(path: string): Map<string, Bring[]> {
    let all = this.brought.get(path);
    if (!all) {
      this.brought.set(path, (all = new Map()));
      for (const i of this.importsOf(path)) if (i.from === "=" && i.as.includes(".")) push(all, i.as, i);
    }
    return all;
  }

  private said(path: string, name: string): Sym[] {
    const dot = name.lastIndexOf(".");
    return this.meant({ path, by: null, how: "names", line: 0, name: name.slice(dot + 1), on: dot === -1 ? "" : name.slice(0, dot) }) ?? [];
  }

  private besideOf(s: Sym, name: string): Sym[] {
    if (!this.beside) {
      this.beside = new Map();
      for (const all of this.byFile.values()) for (const m of all) {
        const type = m.kind === "method" && m.parent === null ? /^\([^)]*?(\w+)(?:\[[^\]]*\])?\)/.exec(m.note)?.[1] : undefined;
        if (type) push(this.beside, `${type}.${m.name}`, m);
      }
    }
    return (this.beside.get(`${s.name}.${name}`) ?? []).filter((m) => langOf(m.path) === langOf(s.path) || FAMILY[langOf(m.path)!] === FAMILY[langOf(s.path)!]);
  }

  /** The type of a method that is written beside it. */
  ownerOf(s: Sym): string | null {
    return s.kind === "method" && s.parent === null ? (/^\([^)]*?(\w+)(?:\[[^\]]*\])?\)/.exec(s.note)?.[1] ?? null) : null;
  }

  /** The class or object it stands in. */
  private around(id: number | null): Sym | null {
    for (let at = id === null ? undefined : this.byId.get(id); at; at = at.parent === null ? undefined : this.byId.get(at.parent)) {
      if (/^(class|widget|enum|interface|constant|component)$/.test(at.kind)) return at;
      const owner = this.ownerOf(at);
      if (owner) return this.typeNamed(at.path, owner);
    }
    return null;
  }

  private typeNamed(path: string, name: string): Sym | null {
    return this.meant({ path, by: null, name, on: "", how: "names", line: 0 })?.find((s) => /^(class|interface|enum|type)$/.test(s.kind)) ?? null;
  }

  /** Whom a name means. Empty = something from outside. Null = can't be known from the text. */
  meant(use: Use): Sym[] | null {
    const { path, name, on } = use;
    if (use.how === "asks") return this.addresses.answers(use).flatMap((a) => (a.handlers.length > 0 ? a.handlers : a.s ? [a.s] : []));
    const imports = this.importsOf(path);
    if (on === "") {
      const here = (this.byFile.get(path) ?? []).filter((s) => s.name === name && s.kind !== "method" && s.kind !== "route");
      const near = here.filter((s) => s.parent !== null && this.isInside(use.by, s.parent));
      if (near.length > 0) return near;
      const top = here.filter((s) => s.parent === null);
      if (top.length > 0) return top;
      const named = imports.find((i) => i.as === name && i.name !== "*");
      if (named && !FAMILY[langOf(path)!]) return this.filesOf(named).flatMap((f) => this.handed(f, named.name)).slice(0, 4);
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
      if (lang && FAMILY[lang]) {
        // Without saying "this": a method of its own class.
        const own = use.how === "calls" ? this.around(use.by) : null;
        const mine = own ? this.inside([own], name) : [];
        return mine.length > 0 ? mine : this.near(path, name);
      }
      return [];
    }
    if (on.startsWith(":")) {
      // What it is called on is known by its type.
      const dot = on.lastIndexOf(".");
      const type = this.meant({ ...use, how: "names", name: on.slice(dot === -1 ? 1 : dot + 1), on: dot === -1 ? "" : on.slice(1, dot) });
      return type === null ? null : type.length === 0 ? [] : orUnknown(this.inside(type, name));
    }
    if (OWN.has(on) || (langOf(path) === "go" && on.length <= 3 && this.receives(use.by, on))) {
      const own = this.around(use.by);
      const hit = own ? this.inside([own], name) : [];
      return hit.length > 0 ? hit : null;
    }
    if (/^(rust|cpp|c)$/.test(langOf(path)!)) {
      // db.put(): from the file or folder that is called that.
      const last = on.split(".").at(-1)!;
      const type = this.near(path, last);
      if (type.length > 0) return orUnknown(this.inside(type, name));
      const inFile = (this.byName.get(name) ?? []).filter((s) => s.kind === "function" && new RegExp(`(^|/)${last.replace(/\W/g, "")}(\\.\\w+|/mod\\.rs|/lib\\.rs)$`).test(s.path));
      if (inFile.length > 0) return inFile.slice(0, 3);
      return langOf(path) === "rust" ? null : orUnknown(this.near(path, name).filter((s) => s.kind === "function"));
    }
    if (FAMILY[langOf(path)!] && /(^|\.)[A-Z]\w*$/.test(on)) {
      const type = this.near(path, on.split(".").at(-1)!);
      return type.length > 0 ? orUnknown(this.inside(type, name)) : [];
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
      return orUnknown(this.inside(this.down(start, steps), name));
    }
    const start = this.meant({ ...use, name: first, on: "" }) ?? [];
    return start.length > 0 ? orUnknown(this.inside(this.down(start, rest), name)) : null;
  }

  private down(start: Sym[], steps: readonly string[]): Sym[] {
    return steps.reduce((all, step) => (all.length === 0 ? all : this.inside(all, step)), start);
  }

  private receives(by: number | null, name: string): boolean {
    const s = by === null ? undefined : this.byId.get(by);
    return s?.kind === "method" && s.note.startsWith(`(${name} `);
  }

  isInside(id: number | null, of: number): boolean {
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
    // Called through what it stands for: orders is an IOrders, and this is its Orders.
    if (s.kind === "method" && s.parent !== null) {
      const type = this.byId.get(s.parent);
      const above = type ? (this.bases().get(`${type.path}\0${type.id}`) ?? []).flatMap((b) => this.near(s.path, b).concat(this.typeNamed(s.path, b) ?? [])).filter((t) => t.kind === "interface" || t.kind === "class") : [];
      const same = new Set(this.inside([...new Set(above)], s.name).map(keyOf));
      if (same.size > 0) for (const use of this.store.usesOf(this.folder, s.name)) {
        if (!use.on.startsWith(":") || out.some((o) => o.use.path === use.path && o.use.line === use.line)) continue;
        if (this.meant(use)?.some((w) => same.has(keyOf(w)))) out.push({ use, sure: true });
      }
    }
    for (const use of this.addresses.askers.get(keyOf(s)) ?? []) out.push({ use, sure: true });
    // Only one is called that, so it is most likely the one.
    const only = (this.byName.get(s.name) ?? []).filter((o) => o.kind !== "route").length === 1;
    return out.map((u) => (u.sure || !only || COMMON.has(s.name) ? u : { ...u, sure: true })).sort((a, b) => Number(b.sure) - Number(a.sure));
  }

  /** What it uses of this repo, with what stands inside of it. */
  usedBy(s: Sym): Sym[] {
    const out = new Map<string, Sym>();
    if (s.kind === "route") for (const h of this.apisOf(s).flatMap((a) => a.handlers)) out.set(keyOf(h), h);
    for (const u of this.usesInFile(s.path)) {
      if (!this.isInside(u.by, s.id)) continue;
      let who = this.meant(u);
      if (who === null && !COMMON.has(u.name)) {
        const all = (this.byName.get(u.name) ?? []).filter((o) => o.kind === "method");
        who = all.length === 1 ? all : [];
      }
      for (const w of who ?? []) if (w.id !== s.id && !this.isInside(w.id, s.id)) out.set(keyOf(w), w);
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
