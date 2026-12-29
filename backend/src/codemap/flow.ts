import { type Api, keyOf } from "./apis.ts";
import type { ApiData, Fields } from "./data.ts";
import { type Field, plainName } from "./shape.ts";
import type { Sym, Use } from "./store.ts";
import { isTestFile } from "./types.ts";
import type { View } from "./view.ts";

// From a page the user sees, through its components and the functions they call, to the APIs it asks and to the fields it reads of
// them. The pages and the APIs may lie in one folder, or in two repos or worktrees that belong together.

export interface Spot {
  title: string;
  folder: string;
  view: View;
}
export interface Hit {
  spot: Spot;
  api: Api;
}
export interface Asked {
  spot: Spot;
  use: Use;
}
export interface Page {
  spot: Spot;
  api: Api;
  /** What it asks for, and from where. */
  asks: { hit: Hit; by: Sym | null }[];
  /** Addresses nobody here answers. */
  unknown: string[];
}
export interface Spare {
  /** No code that asks reads a field with this name. */
  nobody: string[];
  /** It is read somewhere, but on no page that asks for this. */
  elsewhere: string[];
}

const MOST_STEPS = 2_500;
/** What answers are wrapped in: nobody would leave them out. */
const WRAPS = new Set("success ok status message detail details error errors code data results result items count total next previous page pages pagesize perpage limit offset totalpages totalcount hasmore hasnext hasprevious cursor nextcursor meta pagination".split(" "));

interface Walked {
  /** What the page is made of. */
  all: Set<string>;
  asks: { use: Use; by: Sym }[];
}

export class World {
  readonly here: Spot;
  readonly others: readonly Spot[];
  private readonly answered = new Map<string, Hit[]>();
  private readonly users = new Map<Api, Asked[]>();
  private readonly tests = new Map<Api, Asked[]>();
  private walks: Map<Api, { spot: Spot; walked: Walked }> | null = null;
  private pagesBy: Map<Api, Set<Api>> | null = null;
  private readonly spares = new Map<string, Spare>();
  private readonly marks = new Map<View, Marks>();

  constructor(here: Spot, others: readonly Spot[]) {
    this.here = here;
    this.others = others;
    for (const spot of this.spots) for (const use of spot.view.addresses.asks) for (const { api } of this.answers(spot, use)) put(isTestFile(use.path) ? this.tests : this.users, api, { spot, use });
  }

  get spots(): Spot[] {
    return [this.here, ...this.others];
  }

  /** Who answers it: in its own folder, else in those that belong to it. Of two copies of one repo the other one is meant. */
  answers(spot: Spot, use: Use): Hit[] {
    const { view } = spot;
    const text = view.addresses.textFor(use);
    if (text === null) return [];
    const key = `${spot.folder}\0${use.on}\0${text}`;
    let hit = this.answered.get(key);
    if (!hit) {
      hit = [];
      const rest = this.spots.filter((s) => s !== spot);
      for (const s of use.on === "PAGE" ? [spot] : [...rest.filter((s) => s.title === spot.title), spot, ...rest.filter((s) => s.title !== spot.title)]) {
        hit = s.view.addresses.look(text, use.on).map((api) => ({ spot: s, api }));
        if (hit.length > 0) break;
      }
      this.answered.set(key, hit);
    }
    return hit;
  }

  usersOf(api: Api): readonly Asked[] {
    return this.users.get(api) ?? [];
  }

  testsOf(api: Api): readonly Asked[] {
    return this.tests.get(api) ?? [];
  }

  private marksOf(view: View): Marks {
    let m = this.marks.get(view);
    if (!m) this.marks.set(view, (m = new Marks(view)));
    return m;
  }

  private walked(): Map<Api, { spot: Spot; walked: Walked }> {
    if (!this.walks) {
      this.walks = new Map();
      for (const spot of this.spots) for (const api of spot.view.apis()) if (api.page) {
        const { view } = spot;
        const own = (view.byFile.get(api.file) ?? []).filter((s) => s.parent === null && s.kind !== "route");
        const start = api.handlers.length > 0 ? api.handlers : api.s && api.s.kind !== "route" ? [api.s] : api.s ? [] : own;
        this.walks.set(api, { spot, walked: this.marksOf(view).walk(start) });
      }
    }
    return this.walks;
  }

  /** Every page with what it asks for. */
  pages(): Page[] {
    return [...this.walked()].map(([api, { spot, walked }]) => {
      const asks = new Map<Api, { hit: Hit; by: Sym | null }>();
      const unknown = new Set<string>();
      for (const { use, by } of walked.asks) {
        if (use.on === "PAGE") continue;
        const hits = this.answers(spot, use).filter((h) => !h.api.page);
        for (const hit of hits) if (!asks.has(hit.api)) asks.set(hit.api, { hit, by });
        if (hits.length === 0) unknown.add(`${use.on ? `${use.on} ` : ""}${spot.view.addresses.textFor(use) ?? use.name}`);
      }
      return { spot, api, asks: [...asks.values()], unknown: [...unknown] };
    });
  }

  /** The pages that need it. */
  pagesOf(api: Api): Api[] {
    if (!this.pagesBy) {
      this.pagesBy = new Map();
      for (const p of this.pages()) for (const { hit } of p.asks) this.pagesBy.set(hit.api, (this.pagesBy.get(hit.api) ?? new Set()).add(p.api));
    }
    return [...(this.pagesBy.get(api) ?? [])];
  }

  /** Fields it gives that the code that asks does not read. */
  spare({ spot, api }: Hit, data: ApiData): Spare {
    const users = this.usersOf(api);
    if (users.length === 0 || data.gives.length === 0) return { nobody: [], elsewhere: [] };
    const key = `${spot.folder}\0${data.verb}\0${api.path}\0${api.file}:${api.line}`;
    const known = this.spares.get(key);
    if (known) return known;
    // Not what the API itself reads of its own data.
    const own = new Set([api.file, ...api.handlers.map((h) => h.path), ...spot.view.data.filesOf(api)]);
    const all = new Set<string>();
    for (const u of new Map(users.map((u) => [`${u.spot.folder}\0${this.marksOf(u.spot.view).projectOf(u.use.path)}`, u])).values()) {
      const marks = this.marksOf(u.spot.view);
      for (const [file, names] of marks.readsBelow(marks.projectOf(u.use.path))) if (u.spot !== spot || !own.has(file)) for (const n of names) all.add(n);
    }
    const pages = this.pagesOf(api);
    let near: Set<string> | null = null;
    if (pages.length > 0) {
      near = new Set();
      for (const p of pages) {
        const { spot: at, walked } = this.walked().get(p)!;
        for (const k of walked.all) for (const n of this.marksOf(at.view).readsAt(k)) near.add(n);
      }
    }
    const out: Spare = { nobody: [], elsewhere: [] };
    const look = (fields: readonly Field[], before: string) => {
      for (const f of fields) {
        if (f.n === "") continue;
        const name = plainName(f.n);
        const at = `${before}${f.n}`;
        if (!WRAPS.has(name) && !all.has(name)) out.nobody.push(at);
        else if (!WRAPS.has(name) && near && !near.has(name)) out.elsewhere.push(at);
        else if (f.s?.f) look(f.s.f, `${at}${f.s.many ? "[]" : ""}.`);
      }
    };
    for (const g of data.gives as readonly Fields[]) look(g.f, "");
    for (const k of ["nobody", "elsewhere"] as const) out[k] = [...new Set(out[k])];
    this.spares.set(key, out);
    return out;
  }
}

/** What one state of a folder says about who stands in what. */
class Marks {
  private readonly view: View;
  private readonly asks = new Map<string, Use[]>();
  private readonly reads = new Map<string, string[]>();
  private readonly byFile = new Map<string, Set<string>>();
  private readonly next = new Map<string, Sym[]>();
  private readonly projects = new Map<string, Map<string, Set<string>>>();
  private readonly roots: string[];

  constructor(view: View) {
    this.view = view;
    this.roots = [...new Set(view.manifests.map((m) => m.slice(0, Math.max(0, m.lastIndexOf("/")))))].sort((a, b) => b.length - a.length);
    for (const u of view.addresses.asks) if (!isTestFile(u.path)) for (const id of this.around(u.by)) put(this.asks, `${u.path}\0${id}`, u);
    for (const r of view.fieldsRead()) {
      if (isTestFile(r.path)) continue;
      const names = r.names.split(" ").map(plainName);
      const file = this.byFile.get(r.path) ?? new Set();
      for (const n of names) file.add(n);
      this.byFile.set(r.path, file);
      for (const id of this.around(r.by)) this.reads.set(`${r.path}\0${id}`, [...(this.reads.get(`${r.path}\0${id}`) ?? []), ...names]);
    }
  }

  private around(by: number | null): number[] {
    const out: number[] = [];
    for (let at = by; at !== null; at = this.view.byId.get(at)?.parent ?? null) out.push(at);
    return out;
  }

  readsAt(key: string): readonly string[] {
    return this.reads.get(key) ?? [];
  }

  /** The folder with the file that names its packages. */
  projectOf(path: string): string {
    return this.roots.find((r) => r === "" || path.startsWith(`${r}/`)) ?? "";
  }

  readsBelow(root: string): ReadonlyMap<string, Set<string>> {
    let all = this.projects.get(root);
    if (!all) this.projects.set(root, (all = new Map([...this.byFile].filter(([f]) => root === "" || f.startsWith(`${root}/`)))));
    return all;
  }

  private from(s: Sym): Sym[] {
    const key = keyOf(s);
    let all = this.next.get(key);
    if (!all) this.next.set(key, (all = this.view.directly(s).filter((o) => o.kind !== "route" && !isTestFile(o.path))));
    return all;
  }

  walk(start: readonly Sym[]): Walked {
    const all = new Set(start.map(keyOf));
    const asks: Walked["asks"] = [];
    const seen = new Set<Use>();
    let now = [...start];
    while (now.length > 0 && all.size < MOST_STEPS) {
      const next: Sym[] = [];
      for (const s of now) {
        for (const use of this.asks.get(keyOf(s)) ?? []) if (!seen.has(use)) {
          seen.add(use);
          asks.push({ use, by: s });
        }
        for (const o of this.from(s)) {
          if (all.has(keyOf(o))) continue;
          all.add(keyOf(o));
          if (this.goesOn(o)) next.push(o);
        }
      }
      now = next;
    }
    return { all, asks };
  }

  /** Not into all of a service or a list of all routes because one of it is used: that one is walked by itself. */
  private goesOn(s: Sym): boolean {
    if (/^(interface|type|enum)$/.test(s.kind)) return false;
    if (s.kind !== "constant" && s.kind !== "class") return true;
    if (/^use[A-Z]/.test(s.name)) return true;
    if (s.kind === "class" || /^[A-Z][A-Z0-9_]*$|[rR]oute|[nN]av|[mM]enu/.test(s.name)) return false;
    return !(this.view.byFile.get(s.path) ?? []).some((c) => c.parent === s.id && c.kind === "method");
  }
}

const worlds = new WeakMap<View, World>();
/** Kept as long as nothing in these folders changes. */
export function worldOf(here: Spot, others: readonly Spot[]): World {
  const old = worlds.get(here.view);
  if (old && old.others.length === others.length && old.others.every((o, i) => o.view === others[i]!.view)) return old;
  const world = new World(here, others);
  worlds.set(here.view, world);
  return world;
}

function put<K, T>(map: Map<K, T[]>, key: K, one: T): void {
  const all = map.get(key);
  if (all) all.push(one);
  else map.set(key, [one]);
}
