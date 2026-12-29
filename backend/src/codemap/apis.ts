import { basename, dirname } from "node:path";
import { askedPath, fits, joinPath, partsOf } from "./paths.ts";
import type { Join, Sym, Use } from "./store.ts";
import { isTestFile } from "./types.ts";
import type { View } from "./view.ts";

// Under which addresses the code answers, and who asks for them. A route stands in one file, its router may hang on another
// one in the next file, and the page that asks for it is written in another language: here they come together.

export interface Api {
  verb: string;
  path: string;
  page: boolean;
  answer: string;
  file: string;
  line: number;
  /** The route, or the function that is it. Null = the file. */
  s: Sym | null;
  /** The functions or classes that answer. */
  handlers: Sym[];
  /** Without those in tests. */
  users: Use[];
  tests: Use[];
  parts: string[];
}

const MOST_PREFIXES = 12;
const VERB = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/;
/** A route with this in place of its router is a page. */
export const PAGE = "#page";
/** …and one with this before a class only counts when that class hangs somewhere. */
export const IF_USED = "@";

interface Hang {
  join: Join;
  from: string;
  /** What hangs there: all of a file, a router by its name, or all that is written in a function or class. */
  all: boolean;
  group: string | null;
  sym: Sym | null;
}

export class Apis {
  readonly all: Api[] = [];
  readonly asks: readonly Use[];
  private readonly view: View;
  private readonly hangs = new Map<string, Hang[]>();
  private readonly own = new Map<string, Join[]>();
  /** Said once for a whole app: app.setGlobalPrefix("api") */
  private readonly everywhere: Join[] = [];
  private readonly ends = new Map<string, string | null>();
  private readonly known = new Map<string, string[]>();
  private readonly texts: Map<string, Map<string, string>>;
  private readonly byLength = new Map<number, Api[]>();
  private readonly open: Api[] = [];
  private readonly asked = new Map<string, Api[]>();
  /** Who asks for what a function answers. */
  readonly askers = new Map<string, Use[]>();
  readonly of = new Map<string, Api[]>();

  constructor(view: View, joins: readonly Join[], texts: Map<string, Map<string, string>>, asks: readonly Use[]) {
    this.view = view;
    this.texts = texts;
    this.asks = asks;
    for (const all of texts.values()) for (const [key, text] of all) {
      const end = key.slice(key.lastIndexOf(".") + 1);
      this.ends.set(end, this.ends.has(end) && this.ends.get(end) !== text ? null : text);
    }
    for (const j of joins) {
      if (j.into === null && j.name.startsWith("#")) this.everywhere.push(j);
      else if (j.into === null) push(this.own, j.path, j);
      else for (const { file, ...rest } of this.meant(j)) push(this.hangs, file, { join: j, from: j.path, ...rest });
    }
    for (const s of [...view.byFile.values()].flat()) if (s.kind === "route" && !isTestFile(s.path)) this.route(s);
    for (const p of filePages(view)) this.add(p);
    this.all.sort((a, b) => a.path.localeCompare(b.path) || a.verb.localeCompare(b.verb));
    for (const a of this.all) {
      if (a.parts.includes("**")) this.open.push(a);
      else push(this.byLength, a.parts.length, a);
    }
    for (const u of asks) for (const a of this.answers(u)) {
      (isTestFile(u.path) ? a.tests : a.users).push(u);
      for (const s of new Set([...(a.s ? [a.s] : []), ...a.handlers])) push(this.askers, keyOf(s), u);
    }
  }

  /** What an ask reaches. */
  answers(u: Use): Api[] {
    const text = this.textFor(u);
    return text === null ? [] : this.look(text, u.on);
  }

  /** The address as it is written, with what is kept under a name put in. Null = not known. */
  textFor(u: Use): string | null {
    if (!u.name.startsWith("@")) return u.name;
    const [, name = "", rest = ""] = /^@([\w$.]+)(.*)$/.exec(u.name) ?? [];
    const found = this.textOf(u.path, name, u);
    return found === null && !rest.startsWith("/") ? null : (found ?? "") + rest;
  }

  look(text: string, verb: string): Api[] {
    const key = `${verb} ${text}`;
    let hit = this.asked.get(key);
    if (!hit) this.asked.set(key, (hit = this.find(text, verb)));
    return hit;
  }

  /** "/@settings.API/users": a part that is kept under a name. */
  private said(file: string, by: number | null, path: string): string {
    return !path.includes("@") ? path : path.replace(/\/?@([\w$.]+)/g, (all, name: string) => {
      const text = this.textOf(file, name, { path: file, by, how: "names", name, on: "", line: 0 }) ?? this.ends.get(name.slice(name.lastIndexOf(".") + 1)) ?? null;
      return text !== null ? joinPath(text) : /[A-Z.]/.test(name) ? `/{${name}}` : all;
    });
  }

  /** API.USERS.ONE → what is written there. */
  private textOf(path: string, name: string, use: Use): string | null {
    const [first = ""] = name.split(".");
    const mine = /^(?:self|cls|this|static)\.(\w+)$/.exec(name)?.[1];
    if (mine) {
      // Kept in its own class, or in one it extends.
      for (let at = use.by; at !== null; at = this.view.byId.get(at)?.parent ?? null) {
        const text = this.texts.get(path)?.get(`${this.view.byId.get(at)!.name}.${mine}`);
        if (text !== undefined) return text;
      }
      return null;
    }
    const own = this.texts.get(path)?.get(name);
    if (own !== undefined) return own;
    for (const s of this.view.meant({ ...use, how: "names", name: first, on: "" }) ?? []) {
      const text = this.texts.get(s.path)?.get(s.name === first ? name : [s.name, ...name.split(".").slice(1)].join("."));
      if (text !== undefined) return text;
    }
    return null;
  }

  private find(text: string, verb: string): Api[] {
    const path = askedPath(text);
    if (path === null) return [];
    const asked = partsOf(path.replaceAll("{}", "*"));
    const page = verb === "PAGE";
    const may = (a: Api) => a.page === page && (page || verb === "" || a.verb === "" || a.verb.split("|").includes(verb));
    const best = (all: readonly Api[], parts: (a: Api) => string[] | null) => {
      let top = 0;
      let out: Api[] = [];
      for (const a of all) {
        const p = may(a) ? parts(a) : null;
        const n = p === null ? 0 : fits(asked, p);
        if (n > top) [top, out] = [n, [a]];
        else if (n > 0 && n === top) out.push(a);
      }
      return out.slice(0, 6);
    };
    const exact = best([...(this.byLength.get(asked.length) ?? []), ...this.open], (a) => a.parts);
    if (exact.length > 0 || page) return exact;
    if (!asked.some((p) => p !== "*" && p !== "**")) return [];
    // The client has the first part from its settings ("/api"), or a server in between takes it away.
    const longer = this.all.filter((a) => a.parts.length > asked.length && a.parts.length <= asked.length + 3);
    const more = best(longer, (a) => (a.parts.slice(0, a.parts.length - asked.length).includes("*") ? null : a.parts.slice(-asked.length)));
    // More than one ends like that: which one is not known.
    if (more.length > 0) return new Set(more.map((a) => a.path)).size === 1 ? more : [];
    if (!/^(api|backend|proxy|bff|server|v\d+)$/.test(asked[0] ?? "") || asked.length < 2) return [];
    const [, ...rest] = asked;
    return this.all.filter((a) => may(a) && a.parts.length === rest.length && fits(rest, a.parts) > rest.filter((p) => p !== "*").length * 3);
  }

  private add(a: Omit<Api, "users" | "tests" | "parts">): void {
    const one: Api = { ...a, users: [], tests: [], parts: partsOf(a.path) };
    this.all.push(one);
    for (const s of new Set([...(a.s ? [a.s] : []), ...a.handlers])) push(this.of, keyOf(s), one);
  }

  private route(s: Sym): void {
    const cut = /^([A-Z|]+) (.*)$/.exec(s.name);
    const [verb, path] = cut ? [cut[1]!, cut[2]!] : ["", s.name];
    const page = s.group === PAGE;
    const handlers = this.handlersOf(s);
    const verbs = verb !== "" || page ? verb : this.verbsOf(handlers, /#(list|detail)$/.exec(s.note)?.[1] ?? "");
    // A set of views that has only actions answers nothing at its list and at one of it.
    if (verbs === "" && /#(list|detail)$/.test(s.note) && handlers.length > 0 && handlers.every((h) => [...this.above(h, new Set())].every((b) => /^(Generic)?ViewSet$|^object$/.test(b) || this.view.byName.has(b)))) return;
    const prefixes = this.prefixes(s.path, s.group, s.parent, s.line, []);
    if (s.group.startsWith(IF_USED) && prefixes.length === 0) return;
    const app = s.group.startsWith("#") ? this.everywhere.filter((j) => j.name === s.group).sort((a, b) => shared(b.path, s.path) - shared(a.path, s.path))[0] : undefined;
    for (const p of prefixes.length > 0 ? prefixes : [""]) this.add({ verb: verbs, path: joinPath(usualPrefix(s.path), app ? this.said(app.path, app.by, app.prefix) : "", p, this.said(s.path, s.parent, path)) || "/", page, answer: s.note, file: s.path, line: s.line, s, handlers });
  }

  /** Where the address doesn't say it: from the class or function that answers. */
  private verbsOf(handlers: readonly Sym[], set: string): string {
    const out = new Set<string>();
    for (const h of handlers) {
      if (h.kind === "function" || h.kind === "method") {
        for (const m of h.note.matchAll(/@(?:api_view|require_http_methods)\(([^)]*)\)|@require_(GET|POST|safe)\b/g)) for (const v of m[2] === "safe" ? ["GET"] : (m[1] ?? m[2] ?? "").match(/[A-Z]{3,}/g) ?? []) out.add(v);
        continue;
      }
      const has = new Set<string>();
      const above = this.above(h, has);
      if (set !== "") {
        const all = SETS[set]!;
        const usual = above.has("ModelViewSet") ? Object.keys(all) : above.has("ReadOnlyModelViewSet") ? ["list", "retrieve"] : [...above].flatMap((b) => MIXINS[b] ?? []);
        for (const [name, v] of Object.entries(all)) if (has.has(name) || usual.includes(name)) out.add(v);
        continue;
      }
      for (const name of has) {
        const v = name.replace(/^on_/, "").toUpperCase();
        if (VERB.test(v)) out.add(v);
      }
      for (const b of above) for (const v of VIEWS.find(([re]) => re.test(b))?.[1] ?? []) out.add(v);
    }
    return ORDER.filter((v) => out.has(v)).join("|");
  }

  /** The names of all it extends; `has` gets the methods of those in this repo. */
  private above(s: Sym, has: Set<string>, deep = 0): Set<string> {
    const names = new Set<string>();
    for (const m of this.view.byFile.get(s.path) ?? []) if (m.parent === s.id && m.kind === "method") has.add(m.name);
    if (deep > 5) return names;
    for (const b of this.view.bases().get(keyOf(s)) ?? []) {
      names.add(b);
      const own = (this.view.byName.get(b) ?? []).filter((o) => o.kind === "class" && o.id !== s.id);
      const near = own.find((o) => o.path === s.path) ?? own[0];
      if (near) for (const n of this.above(near, has, deep + 1)) names.add(n);
    }
    return names;
  }

  private handlersOf(s: Sym): Sym[] {
    const text = s.note.replace(/#(list|detail)$/, "").replace(/@|::|#/g, ".").replace(/\(.*$/, "");
    if (!/^[\w$.\\]+$/.test(text)) return [];
    const [name = "", ...before] = text.split(".").reverse();
    const on = before.reverse().join(".");
    const beside = s.parent === null ? [] : (this.view.byFile.get(s.path) ?? []).filter((o) => o.parent === s.parent && o.name === name && o.kind !== "route");
    if (beside.length > 0) return beside;
    const use = { path: s.path, by: s.parent, how: "names" as const, line: s.line };
    const found = this.view.meant({ ...use, name, on }) ?? [];
    if (found.length > 0 || on === "") return found.filter((f) => f.kind !== "route").slice(0, 3);
    const dot = on.lastIndexOf(".");
    return (this.view.meant({ ...use, name: on.slice(dot + 1), on: dot === -1 ? "" : on.slice(0, dot) }) ?? []).slice(0, 1);
  }

  /** What a join hangs up. */
  private meant(j: Join): { file: string; all: boolean; group: string | null; sym: Sym | null }[] {
    const { view } = this;
    if (j.name.startsWith("from:")) return view.paths.of(j.path, j.name.slice(5)).map((file) => ({ file, all: true, group: null, sym: null }));
    const [first = "", ...rest] = j.name.split(".");
    const i = view.importsOf(j.path).find((o) => o.as === j.name) ?? view.importsOf(j.path).find((o) => o.as === first);
    const sym = (s: Sym) => ({ file: s.path, all: false, group: null, sym: s });
    if (i && i.from !== "=") {
      const files = view.filesOf(i);
      const asked = i.as === j.name ? [] : rest;
      const isFile = i.name === "*" || files.every((f) => view.handed(f, i.name).length === 0);
      const name = isFile ? (asked[0] ?? null) : i.name;
      if (files.length > 0) return files.flatMap((file): { file: string; all: boolean; group: string | null; sym: Sym | null }[] => {
        const got = name === null ? [] : view.handed(file, name);
        return got.length > 0 ? got.map(sym) : [{ file, all: name === null, group: name, sym: null }];
      });
    }
    const local = { file: j.path, all: false, group: first, sym: null };
    const here = (view.byFile.get(j.path) ?? []).filter((s) => s.name === first && s.parent === null && /^(function|class)$/.test(s.kind));
    if (here.length > 0) return here.map(sym);
    const near = (view.meant({ path: j.path, by: j.by, how: "calls", line: j.line, name: rest.at(-1) ?? first, on: [first, ...rest].slice(0, -1).join(".") }) ?? []).filter((s) => /^(function|class|method)$/.test(s.kind));
    return near.length > 0 ? near.map(sym) : [local];
  }

  /** What stands before the address of something at this place. Empty = nothing hangs it up. */
  private prefixes(file: string, group: string, by: number | null, line: number, seen: readonly Join[]): string[] {
    const key = `${file}\0${group}\0${by}\0${line}`;
    const known = this.known.get(key);
    if (known) return known;
    const { view } = this;
    /** A group that is kept under a name holds for all beside that name. */
    const within = (id: number | null): number | null => {
      const s = id === null ? undefined : view.byId.get(id);
      return s?.kind === "constant" ? within(s.parent) : id;
    };
    const own = (this.own.get(file) ?? []).filter((j) => j.name === group && (within(j.by) === null || view.isInside(by, within(j.by)!))).map((j) => this.said(file, j.by, j.prefix)).at(-1) ?? "";
    const out = new Set<string>();
    for (const h of this.hangs.get(file) ?? []) {
      if (seen.includes(h.join)) continue;
      const fits =
        (h.all && (group === "" || group === PAGE || !(this.hangs.get(file) ?? []).some((o) => o.from === file && o.group === group))) ||
        (h.sym
          ? h.sym.kind === "constant" ? h.sym.name === group || view.isInside(by, h.sym.id) : view.isInside(by, h.sym.id) || (line >= h.sym.line && line <= h.sym.end)
          : h.group === group && (h.from !== file || within(h.join.by) === null || view.isInside(by, within(h.join.by)!)));
      if (!fits) continue;
      const above = this.prefixes(h.from, h.join.into!, h.join.by, h.join.line, [...seen, h.join]);
      for (const a of above.length > 0 ? above : [""]) if (out.size < MOST_PREFIXES) {
        const prefix = this.said(h.from, h.join.by, h.join.prefix);
        // Flask: what is said here counts in place of what the blueprint says of itself.
        out.add(/^\/?!/.test(prefix) ? joinPath(a, prefix.replace(/^\/?!/, "")) : joinPath(a, prefix, own));
      }
    }
    const all = out.size > 0 ? [...out] : own !== "" ? [own] : [];
    // In the middle of a ring it would be only half of the truth.
    if (seen.length === 0) this.known.set(key, all);
    return all;
  }
}

const ORDER = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];
/** Django REST framework: what a set of views answers, at the list and at one of it. */
const SETS: Record<string, Record<string, string>> = { list: { list: "GET", create: "POST" }, detail: { retrieve: "GET", update: "PUT", partial_update: "PATCH", destroy: "DELETE" } };
const MIXINS: Record<string, string[]> = { ListModelMixin: ["list"], CreateModelMixin: ["create"], RetrieveModelMixin: ["retrieve"], UpdateModelMixin: ["update", "partial_update"], DestroyModelMixin: ["destroy"] };
const VIEWS: readonly [RegExp, string[]][] = [
  [/^ListCreateAPIView$/, ["GET", "POST"]], [/^RetrieveUpdateDestroyAPIView$/, ["GET", "PUT", "PATCH", "DELETE"]], [/^RetrieveUpdateAPIView$/, ["GET", "PUT", "PATCH"]], [/^RetrieveDestroyAPIView$/, ["GET", "DELETE"]],
  [/^(List|Retrieve)APIView$/, ["GET"]], [/^CreateAPIView$/, ["POST"]], [/^UpdateAPIView$/, ["PUT", "PATCH"]], [/^DestroyAPIView$/, ["DELETE"]],
  [/^(TemplateView|ListView|DetailView|RedirectView)$/, ["GET"]], [/^(FormView|CreateView|UpdateView|DeleteView|LoginView)$/, ["GET", "POST"]], [/^(TokenObtain\w*View|TokenRefresh\w*View)$/, ["POST"]],
];
const shared = (a: string, b: string): number => {
  const [x, y] = [a.split("/"), b.split("/")];
  let n = 0;
  while (n < x.length && x[n] === y[n]) n++;
  return n;
};
export const keyOf = (s: Pick<Sym, "path" | "id">) => `${s.path}\0${s.id}`;

/** Laravel says it nowhere in the file. */
const usualPrefix = (path: string) => (/(^|\/)routes\/api\.php$/.test(path) ? "/api" : "");

/** Frameworks that make an address from where a file lies. */
function filePages(view: View): Omit<Api, "users" | "tests" | "parts">[] {
  const out: Omit<Api, "users" | "tests" | "parts">[] = [];
  const exported = (file: string) => (view.byFile.get(file) ?? []).filter((s) => s.parent === null && VERB.test(s.name));
  const page = (file: string, parts: readonly string[]) => {
    const s = (view.byFile.get(file) ?? []).find((o) => o.parent === null && /^(component|function)$/.test(o.kind) && o.open === 1) ?? null;
    out.push({ verb: "", path: `/${parts.join("/")}`, page: true, answer: s?.name ?? "", file, line: s?.line ?? 1, s, handlers: [] });
  };
  const api = (file: string, parts: readonly string[], verb = "") => {
    const path = `/${parts.join("/")}`;
    const each = exported(file);
    for (const s of each) out.push({ verb: s.name, path, page: false, answer: s.name, file, line: s.line, s, handlers: [s] });
    if (each.length === 0) {
      const s = (view.byFile.get(file) ?? []).find((o) => o.parent === null && o.kind === "function") ?? null;
      out.push({ verb, path, page: false, answer: s?.name ?? "", file, line: s?.line ?? 1, s, handlers: s ? [s] : [] });
    }
  };
  /** [id], [...rest], [[...rest]], (group), @slot */
  const steps = (path: string) => path.split("/").filter((p) => p !== "" && !/^\(.*\)$|^@/.test(p)).map((p) => p.replace(/^\[\[?\.\.\.(.+?)\]?\]$/, "{$1*}").replace(/\[\[?([^\]]+)\]?\]/g, "{$1}"));
  const top = (file: string, folder: string) => {
    const at = file === folder ? -1 : `/${file}`.lastIndexOf(`/${folder}/`);
    return at === -1 ? null : { root: file.slice(0, Math.max(0, at - 1)), rest: file.slice(at + folder.length + 1) };
  };
  for (const file of view.files) {
    if (isTestFile(file)) continue;
    const name = basename(file);
    const next = /^(page|route)\.[jt]sx?$/.exec(name) && /(^|\/)app\//.test(file) ? /^(?:.*?\/)?app\/(.*)$/.exec(`${dirname(file)}/`) : null;
    if (next) {
      const parts = steps(next[1]!);
      if (parts.some((p) => p.startsWith("(."))) continue;
      if (name.startsWith("page")) page(file, parts);
      else api(file, parts);
      continue;
    }
    if (/^\+(page\.svelte|server\.[jt]s)$/.test(name)) {
      const at = top(file, "routes");
      if (at) (name.startsWith("+page") ? page : api)(file, steps(dirname(at.rest) === "." ? "" : dirname(at.rest)));
      continue;
    }
    const inPages = /\.([jt]sx?|vue|astro)$/.test(name) ? top(file, "pages") : null;
    if (inPages) {
      const kind = file.endsWith(".vue") ? view.uses(file, "nuxt") : file.endsWith(".astro") ? view.uses(file, "astro") : view.uses(file, "next") || view.uses(file, "astro");
      if (!kind || /^_|^404|^500/.test(name)) continue;
      const parts = steps(inPages.rest.replace(/\.\w+$/, "").replace(/(^|\/)index$/, ""));
      const isApi = view.uses(file, "next") ? parts[0] === "api" : /\.[jt]s$/.test(name);
      if (isApi) api(file, parts);
      else if (/\.(vue|astro|[jt]sx)$/.test(name) || view.uses(file, "next")) page(file, parts);
      continue;
    }
    const nuxt = /\.[jt]s$/.test(name) ? (/^(?:.*\/)?server\/(api|routes)\/(.*)\.[jt]s$/.exec(file) ?? null) : null;
    if (nuxt && view.uses(file, "nuxt")) {
      const verb = /\.(get|post|put|patch|delete)$/.exec(nuxt[2]!)?.[1] ?? "";
      const parts = steps(nuxt[2]!.replace(/\.(get|post|put|patch|delete)$/, "").replace(/(^|\/)index$/, ""));
      api(file, nuxt[1] === "api" ? ["api", ...parts] : parts, verb.toUpperCase());
      continue;
    }
    // Remix and React Router: "users.$id.tsx", "_index.tsx"
    const remix = /^(?:.*\/)?app\/routes\/(.+?)(?:\/route)?\.[jt]sx?$/.exec(file);
    if (remix && (view.uses(file, "@remix-run/react") || view.uses(file, "@react-router/dev"))) {
      const parts = remix[1]!.split(/[./]/).filter((p) => !p.startsWith("_")).map((p) => p.replace(/_$/, "").replace(/^\$$/, "{rest*}").replace(/^\$(.+)$/, "{$1}"));
      page(file, parts);
      continue;
    }
    if (/\.[jt]sx$/.test(name) && view.uses(file, "expo-router") && !/^[_+]/.test(name)) {
      const at = top(file, "app");
      if (at) page(file, steps(at.rest.replace(/\.\w+$/, "").replace(/(^|\/)index$/, "")));
    }
  }
  return out;
}

function push<K, T>(map: Map<K, T[]>, key: K, one: T): void {
  const all = map.get(key);
  if (all) all.push(one);
  else map.set(key, [one]);
}
