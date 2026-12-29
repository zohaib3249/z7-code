import { type Api, keyOf } from "./apis.ts";
import { type Field, merged, type Shape, type Way } from "./shape.ts";
import type { DataRow, Sym } from "./store.ts";
import type { View } from "./view.ts";

// What an API takes and what it gives back. The code says it in pieces: the function names a serializer, that one names a model,
// and a part of it is another serializer. Here they are put together.

const DEEPEST = 4;

/** With everything looked up: only fields. */
export type Fields = Shape & { f: Field[] };
export interface ApiData {
  verb: string;
  /** Behind the "?". */
  query: Field[];
  takes: Fields | null;
  /** More than one when it answers in different ways. */
  gives: Fields[];
}

/** Django REST framework: which method answers a verb, at the list and at one of it. */
const METHODS: Record<string, Record<string, string>> = { list: { GET: "list", POST: "create" }, detail: { GET: "retrieve", PUT: "update", PATCH: "partial_update", DELETE: "destroy" } };

interface At {
  path: string;
  by: number | null;
  /** Of a method: who answers, for "self.get_serializer()". */
  handler: Sym | null;
  /** A function or serializer it was handed, and where. */
  hand?: { name: string; at: At };
}

export class Data {
  private readonly view: View;
  private readonly rows = new Map<string, DataRow[]>();
  private readonly known = new Map<string, Fields | null>();
  private readonly apis = new Map<Api, ApiData[]>();
  /** What a call sends, by its place. */
  private readonly calls = new Map<string, DataRow[]>();

  constructor(view: View, rows: readonly DataRow[]) {
    this.view = view;
    for (const r of rows) {
      if (r.way === "sends" || r.way === "params" || r.way === "wants") put(this.calls, `${r.path}\0${r.line}`, r);
      else if (r.by !== null) put(this.rows, `${r.path}\0${r.by}`, r);
    }
  }

  private of(s: Pick<Sym, "path" | "id">, ...ways: Way[]): DataRow[] {
    return (this.rows.get(keyOf(s)) ?? []).filter((r) => ways.includes(r.way));
  }

  /** The fields of a class, with those of what it extends. */
  fieldsOf(s: Sym, side: "in" | "out" = "out", deep = 0): Fields | null {
    const key = `${keyOf(s)}\0${side}\0${deep}`;
    const known = this.known.get(key);
    if (known !== undefined) return known;
    this.known.set(key, null); // in a ring it says nothing
    const [own] = this.of(s, "has");
    const at: At = { path: s.path, by: s.parent, handler: null };
    const above = (this.view.bases().get(keyOf(s)) ?? []).flatMap((b) => this.typeNamed(b, at) ?? []).filter((o) => o.id !== s.id);
    const before = above.flatMap((b) => this.all(b));
    const shape = own?.shape;
    if (!shape && before.length === 0) return null;
    const out = this.look({ ...shape, f: [...before, ...(shape?.f ?? [])] }, at, side, deep, s);
    this.known.set(key, out);
    return out;
  }

  /** As it is written, nothing left out: for those that extend it. */
  private all(s: Sym, deep = 0): Field[] {
    if (deep > 5) return [];
    const at: At = { path: s.path, by: s.parent, handler: null };
    const above = (this.view.bases().get(keyOf(s)) ?? []).flatMap((b) => this.typeNamed(b, at) ?? []).filter((o) => o.id !== s.id);
    return [...above.flatMap((b) => this.all(b, deep + 1)), ...this.of(s, "has").flatMap((r) => r.shape.f ?? [])];
  }

  private typeNamed(name: string, at: At): Sym | null {
    const dot = name.lastIndexOf(".");
    const has = (s: Sym) => this.of(s, "has").length > 0 || (/^(class|interface|type)$/.test(s.kind) && this.view.bases().has(keyOf(s)));
    const found = (this.view.meant({ path: at.path, by: at.by, how: "names", line: 0, name: name.slice(dot + 1), on: dot === -1 ? "" : name.slice(0, dot) }) ?? []).find(has);
    if (found) return found;
    // Django names a model by its text, and generated code by its name alone: when there is only one.
    const all = (this.view.byName.get(name.slice(dot + 1)) ?? []).filter(has);
    return all.length === 1 ? all[0]! : null;
  }

  /** Puts everything into fields. Null = nothing is known about it. */
  look(shape: Shape, at: At, side: "in" | "out", deep = 0, self: Sym | null = null): Fields | null {
    let f: Field[] = [];
    let more = shape.more === true;
    let isMany = shape.many === true;
    let known = false;
    const take = (s: Fields | null) => {
      if (!s) return void (more = true);
      known = true;
      f.push(...s.f);
      more ||= s.more === true;
      return s;
    };
    if (shape.of === "#") {
      const s = this.serializerOf(at.handler, side);
      if (s) take(this.fieldsOf(s, side, deep));
      else more = true;
    } else if (shape.of) {
      const s = deep >= DEEPEST ? null : this.typeNamed(shape.of, at);
      const got = s && s.id !== self?.id ? this.fieldsOf(s, side, deep) : null;
      if (got) {
        known = true;
        let own = got.f;
        // Page<Order>: what is a T in there is an Order.
        if (shape.arg) own = own.map((o) => (o.s?.of && /^T\w?$|^Item$|^Data$/.test(o.s.of) ? { ...o, s: { ...(this.look(shape.arg!, at, side, deep + 1) ?? { f: [] }), ...(o.s.many || shape.arg!.many ? { many: true as const } : {}) } } : o));
        f.push(...own);
        more ||= got.more === true;
        isMany ||= got.many === true;
      } else if (shape.arg) take(this.look(shape.arg, at, side, deep));
      else more = true;
    }
    if (shape.call) {
      const got = this.given(shape.call, at, side, deep, shape.hand);
      if (got) {
        take(got);
        isMany ||= got.many === true;
      } else more = true;
    }
    if (shape.model || shape.pickOf) f.push(...this.picked(shape, at));
    for (const w of shape.with ?? []) take(this.look(w, at, side, deep));
    if (shape.f) {
      known = true;
      f.push(...shape.f);
    }
    if (shape.model || shape.pickOf) {
      known = true;
      if (Array.isArray(shape.pick)) {
        const names = new Set([...shape.pick, ...this.pickOf(shape, at)]);
        f = f.filter((o) => names.has(o.n));
      }
    } else if (Array.isArray(shape.pick)) f = f.filter((o) => (shape.pick as string[]).includes(o.n));
    if (shape.drop) f = f.filter((o) => !shape.drop!.includes(o.n));
    if (!known) return null;
    // Marked later as only to be read: read_only_fields.
    const locked = new Set(f.filter((o) => o.t === "?").map((o) => o.n));
    const fields = merged(f.filter((o) => o.t !== "?"))
      .filter((o) => (side === "in" ? o.only !== "r" && !locked.has(o.n) : o.only !== "w"))
      .map((o): Field => {
        if (!o.s || deep >= DEEPEST) return o;
        const inner = o.s.f?.some((x) => x.n === "") ? null : this.look(o.s, at, side, deep + 1);
        const kept = inner && inner.f.length > 0 ? { f: inner.f, ...(inner.more ? { more: true as const } : {}) } : { ...(o.s.f ? { f: o.s.f } : {}), ...(o.s.of && o.s.of !== "#" ? { of: o.s.of } : {}) };
        return { ...o, s: { ...kept, ...(o.s.many || inner?.many ? { many: true } : {}) } };
      });
    return { f: fields, ...(isMany ? { many: true } : {}), ...(more ? { more: true } : {}) };
  }

  private pickOf(shape: Shape, at: At): string[] {
    const s = shape.pickOf ? this.typeNamed(shape.pickOf, at) : null;
    const own = s ? this.of(s, "has")[0]?.shape : undefined;
    return own ? [...(Array.isArray(own.pick) ? own.pick : []), ...(own.pickOf && own.pickOf !== shape.pickOf ? this.pickOf(own, at) : [])] : [];
  }

  /** What Django takes from the model. Of a field that is not one of it only the name is known. */
  private picked(shape: Shape, at: At): Field[] {
    const model = shape.model ? this.typeNamed(shape.model, at) : null;
    const all = model ? this.all(model) : [];
    const names = Array.isArray(shape.pick) ? [...shape.pick, ...this.pickOf(shape, at)] : null;
    // Another table is given as its key.
    const plain = (f: Field): Field => ({ n: f.n, ...(f.t ? { t: f.t } : {}), ...(f.o ? { o: true as const } : {}), ...(f.only ? { only: f.only } : {}), ...(f.s?.many ? { s: { many: true } } : {}) });
    if (!names) return [{ n: "id", only: "r" }, ...all.map(plain)];
    return names.map((n) => {
      const f = all.find((o) => o.n === n);
      return f ? plain(f) : { n, ...(/^(id|uuid|pk|created_at|updated_at|created|modified)$/.test(n) ? { only: "r" as const } : {}) };
    });
  }

  /** What a function gives back. */
  private given(name: string, at: At, side: "in" | "out", deep: number, hand?: string): Fields | null {
    if (deep >= DEEPEST) return null;
    const dot = name.lastIndexOf(".");
    const found = (this.view.meant({ path: at.path, by: at.by, how: "calls", line: 0, name: name.slice(dot + 1), on: dot === -1 ? "" : name.slice(0, dot) }) ?? []).filter((s) => /^(function|method|hook)$/.test(s.kind)).slice(0, 2);
    for (const s of found) {
      if (s.id === at.by) continue;
      const got = this.answersOf(s, { path: s.path, by: s.id, handler: s, ...(hand ? { hand: { name: hand, at } } : {}) }, deep + 1);
      if (got.length > 0) return got.length === 1 ? got[0]! : { f: merged(got.flatMap((g) => g.f)), ...(got.some((g) => g.many) ? { many: true } : {}), ...(got.some((g) => g.more) ? { more: true } : {}) };
    }
    if (!found.length && at.hand && dot === -1) {
      const { name: other, at: from } = at.hand;
      return /Serializer$/.test(other) ? this.look({ of: other }, from, side, deep + 1) : this.given(other, from, side, deep + 1);
    }
    return null;
  }

  private answersOf(s: Sym, at: At, deep = 0): Fields[] {
    const by = (way: Way) => this.of(s, way).flatMap((r) => this.look(r.shape, at, "out", deep) ?? []).filter((g) => g.f.length > 0);
    // What the framework is told counts more than what the text looks like, when it says what is in it.
    const said = by("back");
    return said.length > 0 ? said.slice(0, 1) : unlike(by("gives"));
  }

  private classOf(s: Sym | null): Sym | null {
    for (let at = s; at; at = at.parent === null ? null : (this.view.byId.get(at.parent) ?? null)) if (at.kind === "class") return at;
    return null;
  }

  /** The class and all it extends in this repo. */
  private line(s: Sym | null, deep = 0): Sym[] {
    if (!s || deep > 5) return [];
    return [s, ...(this.view.bases().get(keyOf(s)) ?? []).flatMap((b) => (this.view.meant({ path: s.path, by: null, how: "names", line: 0, name: b, on: "" }) ?? this.view.byName.get(b) ?? []).filter((o) => o.kind === "class" && o.id !== s.id).slice(0, 1)).flatMap((o) => this.line(o, deep + 1))];
  }

  private methodOf(klass: Sym, name: string): Sym | null {
    for (const c of this.line(klass)) {
      const hit = (this.view.byFile.get(c.path) ?? []).find((m) => m.parent === c.id && m.name === name && m.kind === "method");
      if (hit) return hit;
    }
    return null;
  }

  private serializerOf(handler: Sym | null, side: "in" | "out"): Sym | null {
    const klass = this.classOf(handler);
    const pick = (s: Sym | null): Sym | null => {
      if (!s) return null;
      const all = this.of(s, "serializer").flatMap((r) => this.typeNamed(r.shape.of!, { path: s.path, by: s.parent, handler: null }) ?? []);
      if (all.length < 2) return all[0] ?? null;
      const words = side === "in" ? /create|update|input|write|request/i : /detail|list|output|read|response/i;
      const wanted = handler && /^(list|retrieve|create|update|partial_update)$/.test(handler.name) ? all.find((o) => o.name.toLowerCase().includes(handler.name === "retrieve" ? "detail" : handler.name.replace("partial_", ""))) : undefined;
      return wanted ?? all.find((o) => words.test(o.name)) ?? all.at(-1)!;
    };
    const own = handler && handler.kind !== "class" ? pick(handler) : null;
    if (own || !klass) return own;
    return pick(this.methodOf(klass, "get_serializer_class")) ?? this.line(klass).map(pick).find((s) => s !== null) ?? null;
  }

  /** Where what it answers with is written. */
  filesOf(a: Api): string[] {
    const out = new Set<string>();
    for (const h of a.handlers) for (const s of [this.serializerOf(h, "out"), ...this.of(h, "gives", "back").flatMap((r) => (r.shape.of && r.shape.of !== "#" ? [this.typeNamed(r.shape.of, { path: h.path, by: h.id, handler: h })] : []))]) if (s) out.add(s.path);
    return [...out];
  }

  /** Per verb. */
  forApi(a: Api): ApiData[] {
    const known = this.apis.get(a);
    if (known) return known;
    const verbs = a.verb === "" ? [""] : a.verb.split("|");
    const out = a.page ? [] : verbs.map((v) => this.api(a, v));
    this.apis.set(a, out);
    return out;
  }

  private api(a: Api, verb: string): ApiData {
    const set = /#(list|detail)$/.exec(a.s?.note ?? "")?.[1];
    const first = a.handlers[0] ?? null;
    const klass = first?.kind === "class" ? first : null;
    const name = klass ? (set ? METHODS[set]?.[verb] : verb.toLowerCase()) : undefined;
    const method = klass && name ? this.methodOf(klass, name) : null;
    const route = a.s && a.s.kind === "route" ? a.s : null;
    const who = [...(method ? [method] : klass ? [] : a.handlers), ...(route ? [route] : [])];
    const out: ApiData = { verb, query: [], takes: null, gives: [] };
    const takes: Fields[] = [];
    const inPath = new Set([...a.path.matchAll(/\{(\w+)\*?\}/g)].map((m) => m[1]!));
    for (const s of who) {
      const at: At = { path: s.path, by: s.id, handler: method ?? first ?? s };
      const args = this.of(s, "args").flatMap((r) => r.shape.f ?? []).filter((f) => !inPath.has(f.n));
      for (const f of args) {
        const body = f.t !== "query" && f.only !== "r" && (f.only === "w" || f.s !== undefined || f.t === "file");
        const { only: _, ...plain } = f;
        const inner = f.s ? this.look(f.s, at, "in") : null;
        if (f.t === "query") out.query.push(...(inner?.f ?? []));
        // One body is taken as it is, several by their names.
        else if (body) takes.push(inner && args.filter((o) => o.s?.of).length === 1 && !f.s?.many ? inner : { f: [{ ...plain, ...(inner ? { s: inner } : {}) }] });
        else out.query.push(plain);
      }
      for (const r of this.of(s, "takes")) {
        const got = this.look(r.shape, at, "in");
        if (got && got.f.length > 0) takes.push(got);
      }
      out.query.push(...this.of(s, "query").flatMap((r) => this.look(r.shape, at, "in")?.f ?? []));
      out.gives.push(...this.answersOf(s, at));
      // What it hands the request on to.
      for (const u of this.helpers(s)) {
        out.query.push(...this.of(u, "query").flatMap((r) => r.shape.f ?? []));
        if (takes.length === 0 && /^(POST|PUT|PATCH|)$/.test(verb)) for (const r of this.of(u, "takes")) {
          const got = this.look(r.shape, { path: u.path, by: u.id, handler: u }, "in");
          if (got && got.f.length > 0) takes.push(got);
        }
      }
    }
    if (klass) {
      const isList = name === "list" || (!set && verb === "GET" && !/\{\w+\*?\}\/?$/.test(a.path));
      if (verb === "GET" && isList) for (const c of this.line(klass)) {
        out.query.push(...this.of(c, "query").flatMap((r) => r.shape.f ?? []));
        const own = (this.view.byFile.get(c.path) ?? []).filter((m) => m.parent === c.id && /^(get_queryset|filter_queryset|get_serializer_context)$/.test(m.name));
        for (const m of own) out.query.push(...this.of(m, "query").flatMap((r) => r.shape.f ?? []));
      }
      // Nothing is written there: the framework does it with the serializer.
      const usual = method === null || out.gives.length === 0;
      if (usual && verb !== "DELETE") {
        const s = this.serializerOf(method ?? klass, "out");
        const got = s ? this.fieldsOf(s, "out") : null;
        if (got && out.gives.length === 0) out.gives.push(isList && verb === "GET" ? { ...got, many: true } : got);
      }
      if (takes.length === 0 && method === null && /^(POST|PUT|PATCH)$/.test(verb)) {
        const s = this.serializerOf(klass, "in");
        const got = s ? this.fieldsOf(s, "in") : null;
        if (got) takes.push(got);
      }
    }
    out.query = merged(out.query).map(({ only: _, ...f }) => ({ ...f, o: true }));
    if (takes.length > 0 && verb !== "GET" && verb !== "HEAD") out.takes = { f: merged(takes.flatMap((t) => t.f)), ...(takes[0]!.many ? { many: true } : {}), ...(takes.some((t) => t.more) ? { more: true } : {}) };
    out.gives = unlike(out.gives);
    return out;
  }

  /** Functions of this repo it calls that look at the request themselves. */
  private helpers(s: Sym): Sym[] {
    const seen = new Set<number>([s.id]);
    const out: Sym[] = [];
    let now = [s];
    for (let deep = 0; deep < 2 && now.length > 0; deep++) {
      const next: Sym[] = [];
      for (const o of now) for (const u of this.view.directly(o)) {
        if (seen.has(u.id) || !/^(function|method)$/.test(u.kind)) continue;
        seen.add(u.id);
        next.push(u);
        if (this.of(u, "query", "takes").length > 0) out.push(u);
      }
      now = next;
    }
    return out;
  }

  /** What a call sends, puts behind the "?", and says it gets. */
  sentAt(path: string, line: number): { sends: Fields | null; params: Field[]; wants: Fields | null } {
    const rows = this.calls.get(`${path}\0${line}`) ?? [];
    const one = (way: Way) => {
      const r = rows.find((o) => o.way === way);
      return r ? this.look(r.shape, { path, by: r.by, handler: null }, way === "wants" ? "out" : "in") : null;
    };
    return { sends: one("sends"), params: one("params")?.f ?? [], wants: one("wants") };
  }
}

/** Those with the same fields once; what is only a part of another one is not another answer. */
function unlike(all: readonly Fields[]): Fields[] {
  const out: Fields[] = [];
  for (const g of [...all].sort((a, b) => b.f.length - a.f.length)) if (g.f.length > 0 && !out.some((o) => g.f.every((f) => o.f.some((x) => x.n === f.n)))) out.push(g);
  return out.slice(0, 3);
}
function put<T>(map: Map<string, T[]>, key: string, one: T): void {
  const all = map.get(key);
  if (all) all.push(one);
  else map.set(key, [one]);
}
