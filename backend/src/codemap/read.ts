import { hash } from "node:crypto";
import { join } from "node:path";
import { Language, type Node, Parser } from "web-tree-sitter";
import type { Lang, ReadFile, ReadSymbol, SymbolKind, UseKind } from "./types.ts";

// What stands in one file of code: its classes, functions and routes with their heads and comments, whom each one calls,
// and what the file imports. Only the file itself is looked at; who is meant by a name is found out in codeMap.ts.

const LONGEST_SIGN = 260;
const LONGEST_DOC = 600;
const MOST_USES = 20_000;

let ready: Promise<void> | null = null;
const parsers = new Map<Lang, Promise<Parser>>();
function parserOf(lang: Lang): Promise<Parser> {
  ready ??= Parser.init();
  const known = parsers.get(lang);
  if (known) return known;
  const made = ready.then(async () => {
    const parser = new Parser();
    parser.setLanguage(await Language.load(join(import.meta.dirname, "grammars", `${lang}.wasm`)));
    return parser;
  });
  parsers.set(lang, made);
  return made;
}

export async function readCode(text: string, lang: Lang): Promise<ReadFile> {
  const parser = await parserOf(lang);
  const tree = parser.parse(text);
  if (!tree) throw new Error("the file could not be read");
  try {
    const out = new Out(text);
    WALKS[lang](tree.rootNode, out);
    out.withoutOwnNames();
    return { lines: text === "" ? 0 : text.split("\n").length, doc: out.fileDoc, symbols: out.symbols, uses: out.uses, imports: out.imports };
  } finally {
    tree.delete();
  }
}

interface New {
  name: string;
  kind: SymbolKind;
  /** All of it, with its decorators. */
  node: Node;
  /** Where its body begins; its head is what stands before. */
  body?: Node | null;
  head?: Node;
  end?: Node;
  doc?: string;
  open?: boolean;
  note?: string;
  sign?: string;
}

class Out implements ReadFile {
  readonly symbols: ReadSymbol[] = [];
  readonly uses: ReadFile["uses"] = [];
  readonly imports: ReadFile["imports"] = [];
  readonly lines = 0;
  doc = "";
  fileDoc = "";
  readonly text: string;
  private readonly seen = new Set<string>();

  constructor(text: string) {
    this.text = text;
  }

  add(parent: number | null, { name, kind, node, body, head = node, end = node, doc = "", open = true, note = "", sign }: New): number {
    const from = head.startIndex;
    const to = body ? body.startIndex : head.endIndex;
    this.symbols.push({ name, kind, parent, line: node.startPosition.row + 1, end: end.endPosition.row + 1, sign: cut(sign ?? oneLine(this.text.slice(from, Math.min(to, from + 2_000))).replace(/\s*(=>|[{:=])$/, ""), LONGEST_SIGN), doc: cut(doc, LONGEST_DOC), open, sum: hash("md5", this.text.slice(node.startIndex, end.endIndex), "hex").slice(0, 12), note: cut(note, LONGEST_SIGN) });
    return this.symbols.length - 1;
  }

  use(by: number | null, how: UseKind, name: string, at: Node, on = ""): void {
    const line = at.startPosition.row + 1;
    const key = `${by}:${how}:${name}:${on}:${line}`;
    if (name === "" || this.seen.has(key) || this.uses.length >= MOST_USES) return;
    this.seen.add(key);
    this.uses.push({ by, how, name, line, on: cut(on, 80) });
  }

  /** What a function was given is not the one of the same name elsewhere. */
  withoutOwnNames(): void {
    const given = this.symbols.map((s) => (s.kind === "class" || s.kind === "constant" ? new Set<string>() : givenTo(s.sign)));
    const isGiven = (by: number | null, name: string): boolean => {
      for (let at = by; at !== null; at = this.symbols[at]!.parent) if (given[at]!.has(name)) return true;
      return false;
    };
    const kept = this.uses.filter((u) => u.on !== "" || u.how === "extends" || !isGiven(u.by, u.name));
    this.uses.splice(0, this.uses.length, ...kept);
  }

  bring(from: string, name: string, as: string, at: Node, out = false): void {
    if (from !== "") this.imports.push({ from, name, as, line: at.startPosition.row + 1, out });
  }
}

/** The names between its brackets: (a: number, { b, c }: D, int e) */
function givenTo(sign: string): Set<string> {
  const names = new Set<string>();
  const start = sign.indexOf("(");
  if (start === -1) return names;
  let depth = 0;
  let from = start + 1;
  const take = (part: string) => {
    const text = part.trim().replace(/^[*.@]+/, "");
    if (text.startsWith("{") || text.startsWith("[")) {
      for (const one of text.slice(1).split(/[}\]]/)[0]!.split(",")) names.add(/([\w$]+)\s*(=.*)?$/.exec(one.trim())?.[1] ?? "");
      return;
    }
    const head = text.split(/[:=]/)[0]!.trim();
    // Python, TypeScript and Go say the name first, Dart says it last.
    names.add(/^[\w$]+/.exec(head)?.[0] ?? "");
    if (/^[\w<>,?$ ]+ [\w$]+$/.test(head)) names.add(/[\w$]+$/.exec(head)![0]);
  };
  for (let i = start; i < sign.length; i++) {
    const c = sign[i]!;
    if ("([{<".includes(c)) depth++;
    else if (")]}".includes(c) || (c === ">" && sign[i - 1] !== "=")) {
      if (--depth === 0) {
        take(sign.slice(from, i));
        break;
      }
    } else if (c === "," && depth === 1) {
      take(sign.slice(from, i));
      from = i + 1;
    }
  }
  // A type that Go and Dart write beside the name is meant itself.
  for (const n of names) if (n === "" || /^[A-Z]/.test(n)) names.delete(n);
  return names;
}

const cut = (text: string, most: number) => (text.length > most ? `${text.slice(0, most - 1)}…` : text);
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const kids = (node: Node): Node[] => node.namedChildren.filter((n): n is Node => n !== null);
const field = (node: Node, name: string) => node.childForFieldName(name);
/** So a "no" doesn't mean that there is no node. */
type Found = Node & { readonly found: true };
const is = (node: Node | null | undefined, ...types: string[]): node is Found => node !== null && node !== undefined && types.includes(node.type);
const unquoted = (text: string) => text.replace(/^[a-zA-Z]{0,2}("""|'''|["'`])/, "").replace(/("""|'''|["'`])$/, "");
const isRoute = (text: string) => /^\/[^\s]*$/.test(text) && text.length < 200;
const VERBS = new Set(["get", "post", "put", "patch", "delete", "options", "head", "all", "websocket", "api_route", "route", "ws"]);

/** The comment right above, without its signs. */
function commentAbove(node: Node, types: readonly string[]): string {
  const parts: string[] = [];
  for (let at = node.previousNamedSibling, below = node.startPosition.row; at && types.includes(at.type); at = at.previousNamedSibling) {
    // A blank line between them: it is about something else. What ends its line itself counts as one line more.
    if (below - at.endPosition.row > 1) break;
    // Beside code of the line before.
    const before = at.previousNamedSibling;
    if (before && !types.includes(before.type) && before.endPosition.row === at.startPosition.row) break;
    parts.unshift(at.text);
    below = at.startPosition.row;
  }
  return plainComment(parts.join("\n"));
}
const plainComment = (text: string) =>
  text
    .split("\n")
    .map((l) => l.replace(/^\s*(\/\*\*?|\*\/|\/\/\/?|\*(?!\*)|#+)\s?/, "").replace(/\s*\*\/\s*$/, "").trim())
    // A line drawn over a part of the file, with or without its title, is about no single thing in it.
    .filter((l) => l !== "" && !/^([─━═=\-*_#~]{2,}|[─━═=\-]{2,}.*[─━═=\-]{2,})$/.test(l) && !/^(eslint|prettier|@ts-|noqa|type: ignore|biome|istanbul|ignore_for_file|go:)/.test(l))
    .join("\n")
    .trim();

// ---------- Python ----------

function python(root: Node, out: Out): void {
  const docOf = (body: Node | null): string => {
    const first = body ? kids(body).find((n) => n.type !== "comment") : undefined;
    const said = is(first, "expression_statement") ? first.namedChild(0) : null;
    return is(said, "string") ? unquoted(said.text).split("\n").map((l) => l.trim()).join("\n").trim() : "";
  };
  out.fileDoc = docOf(root);
  /** "a.b.c" of names and dots, else "". */
  const dotted = (n: Node | null): string => (is(n, "identifier") ? n.text : is(n, "attribute") ? `${dotted(field(n, "object")) || "…"}.${field(n, "attribute")?.text ?? ""}` : "");
  const called = (n: Node | null): { name: string; on: string } => {
    const all = dotted(n);
    const dot = all.lastIndexOf(".");
    return dot === -1 ? { name: all, on: "" } : { name: all.slice(dot + 1), on: all.slice(0, dot) };
  };
  const types = (n: Node | null, by: number | null): void => {
    if (!n) return;
    if (n.type === "identifier") return out.use(by, "names", n.text, n);
    if (n.type === "attribute") return out.use(by, "names", called(n).name, n, called(n).on);
    for (const k of kids(n)) types(k, by);
  };
  const walk = (n: Node, by: number | null, inClass: boolean): void => {
    switch (n.type) {
      case "decorated_definition": {
        const what = field(n, "definition");
        if (what) define(what, by, inClass, n, kids(n).filter((k) => k.type === "decorator"));
        return;
      }
      case "class_definition":
      case "function_definition":
        return define(n, by, inClass, n, []);
      case "import_statement":
        for (const k of kids(n)) {
          const name = is(k, "aliased_import") ? (field(k, "name")?.text ?? "") : k.text;
          out.bring(name, "*", is(k, "aliased_import") ? (field(k, "alias")?.text ?? "") : name, n, by === null);
        }
        return;
      case "import_from_statement": {
        const from = field(n, "module_name")?.text ?? "";
        for (const k of kids(n).slice(1)) {
          if (is(k, "wildcard_import")) out.bring(from, "*", "*", n, by === null);
          else if (is(k, "aliased_import")) out.bring(from, field(k, "name")?.text ?? "", field(k, "alias")?.text ?? "", n, by === null);
          else if (is(k, "dotted_name")) out.bring(from, k.text, k.text, n, by === null);
        }
        return;
      }
      case "call": {
        const what = field(n, "function");
        const { name, on } = called(what);
        if (name !== "") out.use(by, "calls", name, n, on);
        else if (what) walk(what, by, inClass);
        if (is(what, "attribute")) {
          const before = field(what, "object");
          if (before && dotted(before).includes("…")) walk(before, by, inClass);
        }
        const given = field(n, "arguments");
        // Django: path("users/", views.list)
        if (/^(re_)?path$|^url$/.test(name) && on === "" && given) {
          const [at, who] = kids(given);
          if (is(at, "string") && who && !(is(who, "call") && called(field(who, "function")).name === "include")) {
            const handler = is(who, "call") ? called(field(who, "function")).on || called(field(who, "function")).name : dotted(who);
            out.add(by, { name: `/${unquoted(at.text).replace(/^\//, "")}`, kind: "route", node: n, note: handler, sign: oneLine(n.text) });
          }
        }
        if (given) args(given, by, inClass);
        return;
      }
      case "assignment": {
        const [left, right] = [field(n, "left"), field(n, "right")];
        types(field(n, "type"), by);
        const top = by === null && is(left, "identifier");
        const inside = inClass && is(left, "identifier");
        if ((top && (/^[A-Z][A-Z0-9_]+$/.test(left.text) || is(right, "call", "lambda"))) || (inside && (is(right, "call") || field(n, "type") !== null))) out.add(by, { name: left.text, kind: "constant", node: n, open: !left.text.startsWith("_"), sign: oneLine(n.text), doc: commentAbove(n.parent ?? n, ["comment"]) });
        if (is(right, "identifier", "attribute")) out.use(by, "names", called(right).name, right, called(right).on);
        else if (right) walk(right, by, inClass);
        return;
      }
      case "identifier":
      case "string":
      case "comment":
        if (n.type === "string") for (const k of kids(n)) if (k.type === "interpolation") walk(k, by, inClass);
        return;
      default:
        for (const k of kids(n)) walk(k, by, inClass);
    }
  };
  const args = (given: Node, by: number | null, inClass: boolean) => {
    for (const a of kids(given)) {
      const value = is(a, "keyword_argument") ? field(a, "value") : a;
      if (is(value, "identifier", "attribute")) out.use(by, "names", called(value).name, value, called(value).on);
      else if (value) walk(value, by, inClass);
    }
  };
  const define = (n: Node, by: number | null, inClass: boolean, whole: Node, decorators: Node[]) => {
    const name = field(n, "name")?.text ?? "";
    const body = field(n, "body");
    const isClass = n.type === "class_definition";
    const above = decorators.map((d) => d.namedChild(0)).filter((d): d is Node => d !== null);
    const me = out.add(by, { name, kind: isClass ? "class" : inClass ? "method" : "function", node: whole, head: n, body, doc: docOf(body) || commentAbove(whole, ["comment"]), open: !name.startsWith("_") || /^__\w+__$/.test(name), note: decorators.map((d) => oneLine(d.text)).join(" ") });
    for (const d of above) {
      const { name: what, on } = called(is(d, "call") ? field(d, "function") : d);
      if (what !== "") out.use(me, "calls", what, d, on);
      const given = is(d, "call") ? field(d, "arguments") : null;
      if (!given) continue;
      args(given, me, false);
      const first = kids(given)[0];
      if (VERBS.has(what) && on !== "" && is(first, "string") && /^(\/.*)?$/.test(unquoted(first.text))) {
        const methods = kids(given).find((k) => is(k, "keyword_argument") && field(k, "name")?.text === "methods");
        const verb = what === "route" || what === "api_route" ? (methods ? (methods.text.match(/[A-Z]{3,}/g) ?? []).join("|") : "GET") : what.toUpperCase();
        out.add(by, { name: `${verb} ${unquoted(first.text) || "/"}`, kind: "route", node: whole, note: name, sign: oneLine(d.text), doc: docOf(body) });
      }
    }
    if (isClass) {
      for (const base of kids(field(n, "superclasses") ?? n).filter(() => field(n, "superclasses") !== null)) {
        if (is(base, "identifier", "attribute")) out.use(me, "extends", called(base).name, base, called(base).on);
        else if (!is(base, "keyword_argument")) types(base, me);
      }
    } else {
      for (const p of kids(field(n, "parameters") ?? n).filter(() => field(n, "parameters") !== null)) {
        types(field(p, "type"), me);
        const usual = field(p, "value");
        if (usual) walk(usual, me, false);
      }
      types(field(n, "return_type"), me);
    }
    if (body) for (const k of kids(body)) walk(k, me, isClass);
  };
  for (const k of kids(root)) walk(k, null, false);
}

// ---------- JavaScript, TypeScript, React ----------

const COMMENT = ["comment"];
const WRAPS = /^(memo|forwardRef|observer|styled|lazy|withRouter|connect|createServerFn|cache|defineComponent)$/;
function script(root: Node, out: Out): void {
  const FUNCTIONS = ["arrow_function", "function_expression", "generator_function", "function"];
  const called = (n: Node | null): { name: string; on: string } => {
    if (is(n, "identifier", "type_identifier", "property_identifier")) return { name: n.text, on: "" };
    if (is(n, "member_expression", "nested_identifier", "nested_type_identifier")) {
      const before = field(n, "object") ?? field(n, "module") ?? n.namedChild(0);
      return { name: (field(n, "property") ?? field(n, "name") ?? kids(n).at(-1))?.text ?? "", on: before && /^[\w$.?!]+$/.test(before.text) ? before.text.replace(/[?!]/g, "") : "…" };
    }
    if (is(n, "non_null_expression", "parenthesized_expression", "await_expression")) return called(n.namedChild(0));
    return { name: "", on: "" };
  };
  const hasPage = (n: Node | null): boolean => n !== null && (n.type.startsWith("jsx_") || kids(n).some((k) => hasPage(k)));
  const kindOf = (name: string, fn: Node): SymbolKind => (/^use[A-Z]/.test(name) ? "hook" : /^[A-Z]/.test(name) && !/^[A-Z0-9_]+$/.test(name) && hasPage(fn) ? "component" : "function");
  const first = kids(root).find((n) => n.type !== "hash_bang_line");
  if (is(first, "comment") && (first.text.startsWith("/**") || !is(first.nextNamedSibling, "comment")) && (first.nextNamedSibling?.startPosition.row ?? 0) - first.endPosition.row > 1) out.fileDoc = cut(plainComment(first.text), LONGEST_DOC);
  /** Above it, also when `export` stands before it. */
  const above = (n: Node) => commentAbove(is(n.parent, "export_statement") ? n.parent : n, COMMENT);
  const isOut = (n: Node) => is(n.parent, "export_statement");
  const names = new Set<string>();
  const wholeOf = (n: Node) => (is(n.parent, "export_statement") ? n.parent : n);

  const inside = (fn: Node, me: number | null) => {
    for (const part of ["type_parameters", "parameters", "return_type", "body"]) {
      const p = field(fn, part);
      if (p) walk(p, me);
    }
  };
  const klass = (n: Node, by: number | null, name: string, at: Node = n) => {
    const body = field(n, "body");
    const me = out.add(by, { name, kind: "class", node: wholeOf(at), head: at, body, doc: above(at), open: isOut(at), note: kids(n).filter((k) => k.type === "decorator").map((d) => oneLine(d.text)).join(" ") });
    for (const d of kids(n).filter((k) => k.type === "decorator")) walk(d, me);
    for (const h of kids(n).filter((k) => k.type === "class_heritage")) {
      const parts = kids(h).some((k) => /_clause$/.test(k.type)) ? kids(h).flatMap((k) => kids(k)) : kids(h);
      for (const p of parts) {
        const base = is(p, "generic_type") ? (field(p, "name") ?? p.namedChild(0)) : p;
        const { name: what, on } = called(base);
        if (what !== "") out.use(me, "extends", what, p, on);
        else walk(p, me);
      }
    }
    for (const m of body ? kids(body) : []) {
      const key = field(m, "name") ?? field(m, "property");
      const value = field(m, "value");
      if (is(m, "method_definition", "abstract_method_signature", "method_signature")) {
        const one = out.add(me, { name: key?.text ?? "", kind: "method", node: m, body: field(m, "body"), doc: commentAbove(m, [...COMMENT, "decorator"]), open: !/^(private|protected)\b/.test(m.text) && !key?.text.startsWith("#"), note: decoratorsAbove(m) });
        inside(m, one);
      } else if (is(m, "public_field_definition", "field_definition")) {
        if (is(value, ...FUNCTIONS)) inside(value, out.add(me, { name: key?.text ?? "", kind: "method", node: m, body: field(value, "body"), doc: commentAbove(m, COMMENT), open: !/^(private|protected)\b/.test(m.text) }));
        else for (const k of kids(m)) walk(k, me);
      } else if (!is(m, "comment")) walk(m, me);
    }
  };
  const decoratorsAbove = (n: Node): string => {
    const all: string[] = [];
    for (let at = n.previousNamedSibling; is(at, "decorator"); at = at.previousNamedSibling) all.unshift(oneLine(at.text));
    return all.join(" ");
  };
  const args = (given: Node | null, by: number | null) => {
    for (const a of given ? kids(given) : []) {
      if (is(a, "identifier", "member_expression")) {
        const { name, on } = called(a);
        out.use(by, "names", name, a, on);
        if (on === "…") walk(a, by);
      } else walk(a, by);
    }
  };

  const walk = (n: Node, by: number | null): void => {
    switch (n.type) {
      case "comment":
      case "string":
        return;
      case "function_declaration":
      case "generator_function_declaration":
      case "function_signature": {
        const name = field(n, "name")?.text ?? "";
        return inside(n, out.add(by, { name, kind: kindOf(name, n), node: wholeOf(n), head: n, body: field(n, "body"), doc: above(n), open: isOut(n) }));
      }
      case "class_declaration":
      case "abstract_class_declaration":
        return klass(n, by, field(n, "name")?.text ?? "");
      case "interface_declaration":
      case "type_alias_declaration":
      case "enum_declaration": {
        const kind = n.type === "interface_declaration" ? "interface" : n.type === "enum_declaration" ? "enum" : "type";
        const me = out.add(by, { name: field(n, "name")?.text ?? "", kind, node: wholeOf(n), head: n, body: kind === "type" ? null : field(n, "body"), doc: above(n), open: isOut(n) });
        for (const k of kids(n).slice(1)) {
          if (/extends_(type_)?clause/.test(k.type)) for (const b of kids(k)) out.use(me, "extends", called(is(b, "generic_type") ? (field(b, "name") ?? b.namedChild(0)) : b).name, b);
          walk(k, me);
        }
        return;
      }
      case "lexical_declaration":
      case "variable_declaration": {
        for (const d of kids(n).filter((k) => k.type === "variable_declarator")) variable(d, n, by);
        return;
      }
      case "export_statement": {
        const from = field(n, "source");
        const declared = field(n, "declaration");
        const value = field(n, "value");
        if (from) {
          const list = kids(n).find((k) => k.type === "export_clause");
          for (const s of list ? kids(list) : []) out.bring(unquoted(from.text), field(s, "name")?.text ?? "", (field(s, "alias") ?? field(s, "name"))?.text ?? "", n, true);
          if (!list) out.bring(unquoted(from.text), "*", kids(n).find((k) => k.type === "namespace_export")?.namedChild(0)?.text ?? "*", n, true);
          return;
        }
        const usual = n.children.some((k) => k?.type === "default");
        if (declared) {
          if (usual) out.bring("=", field(declared, "name")?.text ?? "default", "default", n, true);
          return walk(declared, by);
        }
        for (const s of kids(n).filter((k) => k.type === "export_clause").flatMap(kids)) names.add(field(s, "name")?.text ?? "");
        if (value) {
          const wrapped = is(value, "call_expression") ? kids(field(value, "arguments") ?? value).find((k) => k.type === "identifier") : undefined;
          out.bring("=", is(value, "identifier") ? value.text : (wrapped?.text ?? field(value, "name")?.text ?? "default"), "default", n, true);
          if (wrapped) names.add(wrapped.text);
          if (is(value, "identifier")) return void names.add(value.text);
          if (is(value, ...FUNCTIONS, "class")) {
            const name = field(value, "name")?.text ?? "default";
            if (value.type === "class") return klass(value, by, name);
            return inside(value, out.add(by, { name, kind: kindOf(name, value), node: n, body: field(value, "body"), doc: above(value) }));
          }
          walk(value, by);
        }
        return;
      }
      case "import_statement": {
        const source = field(n, "source");
        const from = source ? unquoted(source.text) : "";
        const clause = kids(n).find((k) => k.type === "import_clause");
        if (!clause) return out.bring(from, "*", "", n);
        for (const k of kids(clause)) {
          if (is(k, "identifier")) out.bring(from, "default", k.text, n);
          else if (is(k, "namespace_import")) out.bring(from, "*", k.namedChild(0)?.text ?? "", n);
          else for (const s of kids(k)) out.bring(from, field(s, "name")?.text ?? "", (field(s, "alias") ?? field(s, "name"))?.text ?? "", n);
        }
        return;
      }
      case "call_expression": {
        const what = field(n, "function");
        const given = field(n, "arguments");
        const { name, on } = called(what);
        const at = given ? kids(given)[0] : undefined;
        if (is(what, "import") || (name === "require" && on === "")) {
          if (is(at, "string")) return out.bring(unquoted(at.text), "*", "", n);
        } else if (name !== "") out.use(by, "calls", name, n, on);
        if (what && (name === "" || on === "…")) walk(what, by);
        const typed = field(n, "type_arguments");
        if (typed) walk(typed, by);
        // Express, Hono, Fastify: app.get("/users", list)
        if (VERBS.has(name) && /(^|\.)(\w*(app|router|routes?|server|api|fastify|hono)\w*)$/i.test(on) && is(at, "string") && isRoute(unquoted(at.text)) && given && kids(given).length > 1) {
          const who = kids(given).at(-1)!;
          out.add(by, { name: `${name.toUpperCase()} ${unquoted(at.text)}`, kind: "route", node: n, body: is(who, ...FUNCTIONS) ? who : null, doc: commentAbove(n.parent ?? n, COMMENT), note: is(who, ...FUNCTIONS) ? "" : who.text.slice(0, 80) });
        }
        return args(given, by);
      }
      case "new_expression": {
        const { name, on } = called(field(n, "constructor"));
        out.use(by, "calls", name, n, on);
        return args(field(n, "arguments"), by);
      }
      case "jsx_opening_element":
      case "jsx_self_closing_element": {
        const { name, on } = called(field(n, "name"));
        const given = kids(n).filter((k) => k.type === "jsx_attribute");
        if (/^[A-Z]/.test(name) || on !== "") {
          out.use(by, "shows", name, n, on);
          const path = name === "Route" ? given.find((a) => a.namedChild(0)?.text === "path")?.namedChild(1) : undefined;
          if (is(path, "string")) out.add(by, { name: `/${unquoted(path.text).replace(/^\//, "")}`, kind: "route", node: n, sign: oneLine(n.text), note: /<(\w+)/.exec(n.text.slice(6))?.[1] ?? "" });
        }
        for (const k of kids(n).slice(1)) walk(k, by);
        return;
      }
      case "jsx_expression":
      case "pair":
      case "assignment_expression":
      case "return_statement": {
        for (const k of kids(n)) {
          if (is(k, "identifier")) out.use(by, "names", k.text, k);
          else walk(k, by);
        }
        // CommonJS: module.exports = run, exports.run = …
        if (n.type === "assignment_expression") {
          const [left, right] = [field(n, "left"), field(n, "right")];
          if (left && /^(module\.)?exports\b/.test(left.text)) {
            if (is(right, "identifier")) names.add(right.text);
            for (const p of is(right, "object") ? kids(right) : []) names.add((is(p, "pair") ? field(p, "value") : p)?.text ?? "");
          }
        }
        return;
      }
      case "shorthand_property_identifier":
        return out.use(by, "names", n.text, n);
      case "type_identifier":
        return out.use(by, "names", n.text, n);
      case "nested_type_identifier":
        return out.use(by, "names", called(n).name, n, called(n).on);
      default:
        for (const k of kids(n)) walk(k, by);
    }
  };

  const variable = (d: Node, whole: Node, by: number | null) => {
    const [name, value, type] = [field(d, "name"), field(d, "value"), field(d, "type")];
    const top = by === null;
    // const x = memo(function …) is x.
    let fn = value;
    while (is(fn, "call_expression") && WRAPS.test(called(field(fn, "function")).name)) fn = kids(field(fn, "arguments") ?? fn).find((k) => is(k, ...FUNCTIONS, "call_expression")) ?? null;
    if (is(name, "identifier") && is(fn, ...FUNCTIONS) && (top || field(fn, "body")?.type === "statement_block")) {
      const me = out.add(by, { name: name.text, kind: kindOf(name.text, fn), node: wholeOf(whole), head: whole, body: field(fn, "body"), doc: above(whole), open: isOut(whole) });
      if (type) walk(type, me);
      if (fn !== value && value) out.use(me, "calls", called(field(value, "function")).name, value);
      return inside(fn, me);
    }
    if (is(name, "identifier") && top && value && (isOut(whole) || /^[A-Z][A-Z0-9_]+$/.test(name.text) || is(value, "new_expression", "call_expression", "object"))) {
      const me = out.add(by, { name: name.text, kind: is(value, "class") ? "class" : "constant", node: wholeOf(whole), head: whole, doc: above(whole), open: isOut(whole), sign: oneLine(`${whole.child(0)?.text ?? "const"} ${d.text.slice(0, 600)}`) });
      if (is(value, "call_expression") && called(field(value, "function")).name === "require") return walk(value, null);
      if (type) walk(type, me);
      // What stands in it by name: { find() {…}, save: async () => … }
      for (const p of is(value, "object") ? kids(value) : [value]) {
        const inner = is(p, "pair") ? field(p, "value") : p;
        if (is(p, "method_definition") || (is(p, "pair") && is(inner, ...FUNCTIONS))) inside(inner!, out.add(me, { name: unquoted((field(p, "name") ?? field(p, "key"))?.text ?? ""), kind: "method", node: p, body: field(inner!, "body"), doc: commentAbove(p, COMMENT), open: true }));
        else if (is(p, "identifier")) out.use(me, "names", p.text, p);
        else walk(p, me);
      }
      return;
    }
    // const { run } = require("./run")
    const bare = is(value, "await_expression") ? value.namedChild(0) : value;
    const got = is(bare, "call_expression") && /^(require|import)$/.test(field(bare, "function")?.text ?? "") ? kids(field(bare, "arguments") ?? bare)[0] : undefined;
    if (is(got, "string")) {
      if (is(name, "identifier")) out.bring(unquoted(got.text), "*", name.text, d);
      for (const p of is(name, "object_pattern") ? kids(name) : []) out.bring(unquoted(got.text), (field(p, "key") ?? p).text, (field(p, "value") ?? p).text, d);
      return;
    }
    if (type) walk(type, by);
    if (is(value, "identifier")) out.use(by, "names", value.text, value);
    else if (value) walk(value, by);
  };
  for (const k of kids(root)) walk(k, null);
  for (const s of out.symbols) if (s.parent === null && names.has(s.name)) s.open = true;
  // What is imported and handed on: import { a } … export { a }
  for (const i of out.imports) if (names.has(i.as)) i.out = true;
}

// ---------- Dart, Flutter ----------

const WIDGET = /^(\w*Widget|HookConsumerWidget|State|ConsumerState|InheritedNotifier|InheritedModel)$/;
function dart(root: Node, out: Out): void {
  const DOC = ["documentation_comment", "comment"];
  const above = (n: Node) => commentAbove(n, [...DOC, "annotation"]).split("\n").filter((l) => !/^@\w+(\(.*\))?$/.test(l)).join("\n");
  const notes = (n: Node): string => {
    const all: string[] = [];
    for (let at = n.previousNamedSibling; is(at, "annotation"); at = at.previousNamedSibling) if (at.text !== "@override") all.unshift(oneLine(at.text));
    return all.join(" ");
  };
  const isOpen = (name: string) => !name.startsWith("_");
  /** A list of names, dots and brackets, as Dart's grammar gives a call: client .fetch (n) */
  const chain = (list: Node[], by: number | null) => {
    let name: Node | null = null;
    let on = "";
    for (let i = 0; i < list.length; i++) {
      const n = list[i]!;
      if (is(n, "identifier", "type_identifier", "this", "super")) {
        [name, on] = [n, ""];
        const next = list[i + 1];
        // Named and not called.
        if (!is(next, "selector") && is(n, "identifier")) out.use(by, "names", n.text, n);
        continue;
      }
      if (!is(n, "selector")) {
        name = null;
        walk(n, by);
        continue;
      }
      const dot = kids(n).find((k) => /assignable_selector$/.test(k.type));
      const given = kids(n).find((k) => k.type === "argument_part");
      if (dot) {
        const next = is(dot.namedChild(0), "identifier") ? dot.namedChild(0) : null;
        on = name ? `${on === "" ? "" : `${on}.`}${name.text}` : "…";
        name = next;
        if (!next) walk(dot, by);
        else if (!(is(list[i + 1], "selector") && kids(list[i + 1]!).some((k) => k.type === "argument_part"))) out.use(by, "names", next.text, next, on);
      }
      if (given) {
        if (name) {
          // Home(…) and Home.of(…) both make a Home.
          const makes = on !== "" && /^_?[A-Z]\w*$/.test(on);
          out.use(by, /^_?[A-Z]/.test(name.text) ? "shows" : "calls", name.text, name, on);
          if (makes) out.use(by, "shows", on, name);
          if (/^(GoRoute|AutoRoute|GetPage)$/.test(name.text)) route(given, by, n);
        }
        [on, name] = ["…", null];
        walk(given, by);
      }
    }
  };
  const route = (given: Node, by: number | null, at: Node) => {
    const all = kids(given).flatMap((a) => (is(a, "arguments") ? kids(a) : [a])).filter((a) => a.type === "named_argument");
    const value = (key: string) => all.find((a) => a.namedChild(0)?.text.startsWith(key))?.namedChild(1);
    const path = value("path") ?? value("name");
    if (!is(path, "string_literal")) return;
    const who = value("builder") ?? value("pageBuilder") ?? value("page");
    out.add(by, { name: unquoted(path.text), kind: "route", node: at, sign: `route ${path.text}`, note: /\b([A-Z]\w+)\s*\(/.exec(who?.text ?? "")?.[1] ?? "" });
  };
  const walk = (n: Node, by: number | null): void => {
    if (/comment|literal$/.test(n.type) && !/^(list|set_or_map|record)_literal$/.test(n.type)) {
      for (const k of kids(n)) if (k.type === "template_substitution") walk(k, by);
      return;
    }
    switch (n.type) {
      case "import_or_export": {
        const uri = /["']([^"']+)["']/.exec(n.text)?.[1] ?? "";
        const spec = kids(kids(n)[0] ?? n).find((k) => k.type === "import_specification");
        const as = spec ? kids(spec).find((k) => k.type === "identifier")?.text : undefined;
        return out.bring(uri, "*", as ?? "*", n, /^\s*export/.test(n.text));
      }
      case "part_directive":
        return out.bring(/["']([^"']+)["']/.exec(n.text)?.[1] ?? "", "*", "*", n, true);
      case "class_definition":
      case "mixin_declaration":
      case "extension_declaration":
      case "enum_declaration": {
        const name = (field(n, "name") ?? kids(n).find((k) => k.type === "identifier"))?.text ?? "";
        const body = field(n, "body") ?? kids(n).find((k) => /_body$/.test(k.type)) ?? null;
        const base = field(n, "superclass");
        const parent = base ? kids(base).find((k) => k.type === "type_identifier")?.text ?? "" : "";
        const me = out.add(by, { name, kind: n.type === "enum_declaration" ? "enum" : WIDGET.test(parent) ? "widget" : "class", node: n, body, doc: above(n), open: isOpen(name), note: notes(n) });
        for (const k of kids(n)) if (k.id !== body?.id) for (const t of typesIn(k)) out.use(me, is(k, "superclass", "interfaces", "mixins") ? "extends" : "names", t.text, t);
        if (body) members(kids(body), me, true);
        return;
      }
      case "type_alias": {
        const name = kids(n)[0];
        if (name) out.add(by, { name: name.text, kind: "type", node: n, doc: above(n), open: isOpen(name.text) });
        return;
      }
      case "type_identifier":
        return out.use(by, "names", n.text, n);
      case "const_object_expression":
      case "new_expression":
      case "constructor_invocation": {
        const type = kids(n).find((k) => k.type === "type_identifier");
        if (type) out.use(by, "shows", type.text, type);
        for (const k of kids(n)) if (is(k, "arguments")) walk(k, by);
        return;
      }
      case "label":
        return;
      default:
        chain(kids(n), by);
    }
  };
  const typesIn = (n: Node): Node[] => (n.type === "type_identifier" ? [n] : kids(n).flatMap(typesIn));
  /** The head of a function and its body stand beside each other. */
  const members = (list: Node[], by: number | null, inClass: boolean) => {
    for (let i = 0; i < list.length; i++) {
      const n = list[i]!;
      const head = is(n, "method_signature") ? (kids(n).find((k) => /_signature$/.test(k.type)) ?? n) : is(n, "declaration") ? kids(n).find((k) => /(function|getter|setter|constructor|operator)_signature$/.test(k.type)) : /_signature$/.test(n.type) ? n : undefined;
      if (head) {
        const body = is(list[i + 1], "function_body") ? list[++i]! : null;
        const ids = kids(head).filter((k) => k.type === "identifier");
        const name = field(head, "name")?.text ?? (ids.map((k) => k.text).join(".") || head.text.slice(0, 40));
        const me = out.add(by, { name, kind: inClass ? "method" : "function", node: n, end: body ?? n, doc: above(n), open: isOpen(name), note: notes(n) });
        for (const k of kids(head)) if (k.type !== "identifier") for (const t of typesIn(k)) out.use(me, "names", t.text, t);
        const starts = kids(head).filter((k) => /initializer/.test(k.type));
        for (const k of starts) walk(k, me);
        if (body) walk(body, me);
        continue;
      }
      // final router = GoRouter(…); static const x = 1; final String id;
      if (is(n, "static_final_declaration_list", "initialized_identifier_list")) {
        for (const one of kids(n)) named(one, by, inClass, list[i - 1]);
        continue;
      }
      if (is(n, "declaration")) {
        const type = kids(n).filter((k) => !/_list$/.test(k.type));
        for (const t of type.flatMap(typesIn)) out.use(by, "names", t.text, t);
        for (const l of kids(n).filter((k) => /identifier_list$|declaration_list$/.test(k.type))) for (const one of kids(l)) named(one, by, inClass, type[0]);
        continue;
      }
      if (is(n, "annotation", "const_builtin", "final_builtin", "inferred_type", "enum_constant")) continue;
      walk(n, by);
    }
  };
  const named = (one: Node, by: number | null, inClass: boolean, before: Node | undefined) => {
    const name = one.namedChild(0);
    if (!is(name, "identifier")) return;
    const start = before && before.startPosition.row === one.startPosition.row ? before : one;
    const me = out.add(by, { name: name.text, kind: "constant", node: one, open: isOpen(name.text), sign: oneLine(out.text.slice(start.startIndex, Math.min(one.endIndex, start.startIndex + 600))), doc: inClass ? above(one.parent?.parent ?? one) : above(start) });
    chain(kids(one).slice(1), me);
  };
  const [head] = kids(root);
  if (is(head, "documentation_comment", "comment") && is(head.nextNamedSibling, "library_name")) out.fileDoc = plainComment(head.text);
  members(kids(root), null, false);
}

// ---------- Go ----------

function go(root: Node, out: Out): void {
  const above = (n: Node) => commentAbove(n, COMMENT);
  const isOpen = (name: string) => /^[A-Z]/.test(name);
  const called = (n: Node | null) => (is(n, "selector_expression") ? { name: field(n, "field")?.text ?? "", on: field(n, "operand")?.text.slice(0, 60) ?? "" } : is(n, "identifier", "type_identifier") ? { name: n.text, on: "" } : { name: "", on: "" });
  const pack = kids(root).find((n) => n.type === "package_clause");
  if (pack) out.fileDoc = cut(above(pack), LONGEST_DOC);
  const walk = (n: Node, by: number | null): void => {
    switch (n.type) {
      case "comment":
      case "package_clause":
        return;
      case "import_spec": {
        const path = unquoted(field(n, "path")?.text ?? "");
        return out.bring(path, "*", field(n, "name")?.text ?? path.split("/").at(-1)!, n);
      }
      case "function_declaration":
      case "method_declaration": {
        const name = field(n, "name")?.text ?? "";
        const on = field(n, "receiver");
        const me = out.add(by, { name, kind: on ? "method" : "function", node: n, body: field(n, "body"), doc: above(n), open: isOpen(name), note: on ? on.text : "" });
        for (const k of [on, field(n, "parameters"), field(n, "result"), field(n, "body")]) if (k) walk(k, me);
        return;
      }
      case "type_spec":
      case "type_alias": {
        const name = field(n, "name")?.text ?? "";
        const type = field(n, "type");
        const whole = n.parent && kids(n.parent).length === 1 ? n.parent : n;
        const body = is(type, "struct_type", "interface_type") ? (kids(type)[0] ?? null) : null;
        const me = out.add(by, { name, kind: is(type, "interface_type") ? "interface" : is(type, "struct_type") ? "class" : "type", node: whole, body, doc: above(whole), open: isOpen(name) });
        if (type) walk(type, me);
        return;
      }
      case "const_spec":
      case "var_spec": {
        const name = field(n, "name")?.text ?? "";
        const me = by === null ? out.add(by, { name, kind: "constant", node: n, doc: above(n), open: isOpen(name), sign: oneLine(n.text) }) : by;
        for (const k of kids(n).slice(1)) walk(k, me);
        return;
      }
      case "call_expression": {
        const { name, on } = called(field(n, "function"));
        const given = field(n, "arguments");
        if (name !== "") out.use(by, "calls", name, n, on);
        const what = field(n, "function");
        if (what && !is(what, "identifier")) walk(is(what, "selector_expression") ? (field(what, "operand") ?? what) : what, by);
        const at = given ? kids(given)[0] : undefined;
        if (/^(HandleFunc|Handle|GET|POST|PUT|PATCH|DELETE|Get|Post|Put|Patch|Delete)$/.test(name) && at && /string_literal$/.test(at.type) && /^([A-Z]+ )?\//.test(unquoted(at.text))) out.add(by, { name: `${name.startsWith("Handle") ? "" : `${name.toUpperCase()} `}${unquoted(at.text)}`, kind: "route", node: n, sign: oneLine(n.text), note: called(kids(given!).at(-1)!).name });
        for (const a of given ? kids(given) : []) {
          if (is(a, "identifier", "selector_expression")) out.use(by, "names", called(a).name, a, called(a).on);
          else walk(a, by);
        }
        return;
      }
      case "qualified_type":
        return out.use(by, "names", field(n, "name")?.text ?? "", n, field(n, "package")?.text ?? "");
      case "type_identifier":
        return out.use(by, "names", n.text, n);
      default:
        for (const k of kids(n)) walk(k, by);
    }
  };
  walk(root, null);
}

const WALKS: Record<Lang, (root: Node, out: Out) => void> = { python, javascript: script, typescript: script, tsx: script, dart, go };
