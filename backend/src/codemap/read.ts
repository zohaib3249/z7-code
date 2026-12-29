import { join } from "node:path";
import { Language, type Node, Parser, Query } from "web-tree-sitter";
import { PAGE } from "./apis.ts";
import { commentAbove, cut, field, is, kids, LONGEST_DOC, oneLine, Out, plainComment, unquoted } from "./core.ts";
import { more } from "./more.ts";
import { pythonShapes } from "./pythonShapes.ts";
import { pythonWeb } from "./pythonWeb.ts";
import { READS, READS_JSX, scriptShapes } from "./scriptShapes.ts";
import { scriptWeb } from "./scriptWeb.ts";
import { type SoleFile, soleFile } from "./sole.ts";
import { typedShapes } from "./typedShapes.ts";
import type { Lang, ReadFile, SymbolKind } from "./types.ts";

/** Vue, Svelte and Astro files are read as the script in them. */
type Grammar = Exclude<Lang, "vue" | "svelte" | "astro">;

// What stands in one file of code: its classes, functions and routes with their heads and comments, whom each one calls,
// and what the file imports. Only the file itself is looked at; who is meant by a name is found out in codeMap.ts.

let ready: Promise<void> | null = null;
const parsers = new Map<Grammar, Promise<Parser>>();
function parserOf(lang: Grammar): Promise<Parser> {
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

/** `name` = what the file is called: a Vue file is a component of that name. */
export async function readCode(text: string, lang: Lang, name = ""): Promise<ReadFile> {
  const sole: SoleFile | null = lang === "vue" || lang === "svelte" || lang === "astro" ? soleFile(text, lang, name) : null;
  const plain = sole?.script ?? text;
  const grammar = sole?.grammar ?? (lang as Grammar);
  const parser = await parserOf(grammar);
  const tree = parser.parse(plain);
  if (!tree) throw new Error("the file could not be read");
  try {
    const out = new Out(plain);
    WALKS[grammar](tree.rootNode, out);
    out.withKinds();
    out.withoutOwnNames();
    typedShapes(out, grammar);
    reads(tree.rootNode, grammar, out);
    const file: ReadFile = { lines: text === "" ? 0 : text.split("\n").length, doc: out.fileDoc, symbols: out.symbols, uses: out.uses, imports: out.imports, joins: out.joins, texts: out.texts, shapes: out.shapes, reads: out.reads };
    return sole ? sole.finish(file) : file;
  } finally {
    tree.delete();
  }
}

const queries = new Map<Grammar, Query>();
const NAME = /^[A-Za-z_$][\w$-]{0,60}$/;
/** Which fields of data are read, and in what. In JavaScript by its grammar; elsewhere every name behind a dot or in quotes, so rather too many. */
function reads(root: Node, lang: Grammar, out: Out): void {
  const found: { name: string; line: number }[] = [];
  if (lang === "javascript" || lang === "typescript" || lang === "tsx") {
    let query = queries.get(lang);
    if (!query) queries.set(lang, (query = new Query(root.tree.language, lang === "typescript" ? READS : READS_JSX)));
    for (const { node } of query.captures(root)) {
      const text = out.text.slice(node.startIndex, node.endIndex);
      found.push({ name: node.type === "string" ? text.slice(1, -1) : text, line: node.startPosition.row + 1 });
    }
  } else out.text.split("\n").forEach((l, i) => {
    for (const m of l.matchAll(/(?<=[\w)\]?!])\.([A-Za-z_]\w*)|["']([A-Za-z_]\w*)["']/g)) found.push({ name: (m[1] ?? m[2])!, line: i + 1 });
  });
  // The innermost one it stands in: those that begin later stand further inside.
  const at = out.symbols.map((s, i) => ({ s, i })).filter(({ s }) => s.kind !== "constant" || s.end > s.line).sort((a, b) => a.s.line - b.s.line || b.s.end - a.s.end);
  const by = new Map<number | null, Set<string>>();
  const open: typeof at = [];
  let next = 0;
  for (const { name, line } of found.sort((a, b) => a.line - b.line)) {
    if (!NAME.test(name)) continue;
    while (next < at.length && at[next]!.s.line <= line) open.push(at[next++]!);
    while (open.length > 0 && open.at(-1)!.s.end < line) open.pop();
    const who = open.at(-1)?.i ?? null;
    let all = by.get(who);
    if (!all) by.set(who, (all = new Set()));
    all.add(name);
  }
  for (const [who, names] of by) out.reads.push({ by: who, names: [...names] });
}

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
  /** What the function that is read was given, with its types. */
  let given = new Map<string, Node>();
  const typed = (left: Node, type: Node, by: number | null) => {
    const own = is(left, "attribute") && field(left, "object")?.text === "self";
    out.typed(own && by !== null ? out.symbols[by]!.parent : by, own ? field(left, "attribute")!.text : left.text, type.text);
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
        if (web.call(n, by, name, on)) return;
        if (given) args(given, by, inClass);
        return;
      }
      case "augmented_assignment":
        return web.assigned(field(n, "left"), field(n, "right"), by, () => kids(n).slice(1).forEach((k) => walk(k, by, inClass)));
      case "assignment": {
        const [left, right] = [field(n, "left"), field(n, "right")];
        types(field(n, "type"), by);
        const top = by === null && is(left, "identifier");
        const inside = inClass && is(left, "identifier");
        if ((top && (/^[A-Z][A-Z0-9_]+$/.test(left.text) || is(right, "call", "lambda"))) || (inside && (is(right, "call") || field(n, "type") !== null))) out.add(by, { name: left.text, kind: "constant", node: n, open: !left.text.startsWith("_"), sign: oneLine(n.text), doc: commentAbove(n.parent ?? n, ["comment"]) });
        const said = field(n, "type");
        if (left && said) typed(left, said, by);
        else if (left && is(right, "identifier")) {
          // self.orders = orders, where it was given as an Orders.
          const type = given.get(right.text);
          if (type) typed(left, type, by);
        }
        web.assigned(left, right, by, () => {
          if (is(right, "identifier", "attribute")) out.use(by, "names", called(right).name, right, called(right).on);
          else if (right) walk(right, by, inClass);
        });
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
    const mine = new Map<string, Node>();
    const above = decorators.map((d) => d.namedChild(0)).filter((d): d is Node => d !== null);
    const me = out.add(by, { name, kind: isClass ? "class" : inClass ? "method" : "function", node: whole, head: n, body, doc: docOf(body) || commentAbove(whole, ["comment"]), open: !name.startsWith("_") || /^__\w+__$/.test(name), note: decorators.map((d) => oneLine(d.text)).join(" ") });
    for (const d of above) {
      const { name: what, on } = called(is(d, "call") ? field(d, "function") : d);
      if (what !== "") out.use(me, "calls", what, d, on);
      const given = is(d, "call") ? field(d, "arguments") : null;
      if (!given) continue;
      args(given, me, false);
    }
    for (const d of above) web.decorator(d, { by, name, node: whole, isClass, inClass, doc: docOf(body) });
    if (isClass) {
      for (const base of kids(field(n, "superclasses") ?? n).filter(() => field(n, "superclasses") !== null)) {
        if (is(base, "identifier", "attribute")) out.use(me, "extends", called(base).name, base, called(base).on);
        else if (!is(base, "keyword_argument")) types(base, me);
      }
    } else {
      for (const p of kids(field(n, "parameters") ?? n).filter(() => field(n, "parameters") !== null)) {
        types(field(p, "type"), me);
        const type = field(p, "type");
        const own = is(p, "typed_parameter") ? p.namedChild(0) : field(p, "name");
        if (type && own) {
          out.typed(me, own.text, type.text);
          mine.set(own.text, type);
        }
        const usual = field(p, "value");
        if (usual) walk(usual, me, false);
      }
      types(field(n, "return_type"), me);
    }
    const before = given;
    given = mine;
    const under = isClass ? web.prefixOf(body) : "";
    const all = () => body && kids(body).forEach((k) => walk(k, me, isClass));
    if (under) out.inside(under, all);
    else all();
    given = before;
    if (isClass) shapes.klass(n, me);
    else shapes.fn(n, me, above);
  };
  const shapes = pythonShapes(out, { dotted, called });
  const web = pythonWeb(out, { dotted, called, walk: (n, by) => walk(n, by, false) });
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

  const typedParam = (p: Node, me: number | null) => {
    const [name, type] = [field(p, "pattern"), field(p, "type")];
    if (is(name, "identifier") && type) out.typed(me, name.text, type.text.replace(/^:\s*/, ""));
  };
  const shapes = scriptShapes(out, called);
  const inside = (fn: Node, me: number | null) => {
    if (me !== null && field(fn, "body")) shapes.server(fn, me);
    for (const p of kids(field(fn, "parameters") ?? fn)) if (me !== null) typedParam(p, me);
    for (const part of ["type_parameters", "parameters", "return_type", "body"]) {
      const p = field(fn, part);
      if (p) walk(p, me);
    }
  };
  const klass = (n: Node, by: number | null, name: string, at: Node = n) => {
    const body = field(n, "body");
    // They stand in the class, or before an "export".
    const own = [...(is(at.parent, "export_statement") ? kids(at.parent) : []), ...kids(n)].filter((k) => k.type === "decorator");
    const note = own.map((d) => oneLine(d.text)).join(" ");
    const base = kids(n).find((k) => k.type === "class_heritage")?.text ?? "";
    const isView = /^@Component\(|@customElement\(/.test(note) || /\b(React\.)?(Pure)?Component\b|\b(HTML|Lit)Element\b/.test(base);
    const me = out.add(by, { name, kind: isView ? "component" : "class", node: wholeOf(at), head: at, body, doc: above(at), open: isOut(at), note });
    shapes.data(n, me);
    for (const d of own) walk(d, me);
    const prefixes = web.prefixesOf(own);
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
        if (prefixes) web.method(m, me, key?.text ?? "", prefixes, commentAbove(m, [...COMMENT, "decorator"]));
        // constructor(private orders: Orders)
        if (key?.text === "constructor") for (const p of kids(field(m, "parameters") ?? m)) if (/^(private|protected|public|readonly)\b/.test(p.text.replace(/^(@\w+\([^)]*\)\s*)+/, ""))) typedParam(p, me);
        inside(m, one);
      } else if (is(m, "public_field_definition", "field_definition")) {
        if (is(value, ...FUNCTIONS)) inside(value, out.add(me, { name: key?.text ?? "", kind: "method", node: m, body: field(value, "body"), doc: commentAbove(m, COMMENT), open: !/^(private|protected)\b/.test(m.text) }));
        else {
          const type = field(m, "type");
          if (key && type) out.typed(me, key.text, type.text.replace(/^:\s*/, ""));
          else if (key && is(value, "new_expression")) out.typed(me, key.text, field(value, "constructor")?.text ?? "");
          // orders = inject(Orders)
          else if (key && is(value, "call_expression") && field(value, "function")?.text === "inject") out.typed(me, key.text, kids(field(value, "arguments") ?? value)[0]?.text ?? "");
          if (key && value && /^static\b|^public static|^readonly/.test(m.text)) web.keep(`${name}.${key.text}`, value, true);
          for (const k of kids(m)) walk(k, me);
        }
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
        if (by === null) web.keep(name, n, true);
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
        shapes.data(n, me);
        if (kind === "enum") for (const e of kids(field(n, "body") ?? n)) if (is(e, "enum_assignment")) web.keep(`${field(n, "name")?.text}.${field(e, "name")?.text}`, field(e, "value"), true);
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
        if (web.call(n, by, name, on)) return;
        if (what && (name === "" || on === "…")) walk(what, by);
        const typed = field(n, "type_arguments");
        if (typed) walk(typed, by);
        return args(given, by);
      }
      case "new_expression": {
        const { name, on } = called(field(n, "constructor"));
        out.use(by, "calls", name, n, on);
        web.made(n, by, name);
        return args(field(n, "arguments"), by);
      }
      case "jsx_opening_element":
      case "jsx_self_closing_element": {
        const { name, on } = called(field(n, "name"));
        if (/^[A-Z]/.test(name) || on !== "") out.use(by, "shows", name, n, on);
        web.jsx(n, by, on === "" ? name : `${on}.${name}`);
        for (const k of kids(n).slice(1)) walk(k, by);
        return;
      }
      case "jsx_element": {
        const under = web.jsxInside(n);
        if (under === null) return kids(n).forEach((k) => walk(k, by));
        for (const k of kids(n)) {
          if (is(k, "jsx_opening_element")) walk(k, by);
          else out.inside(under, () => walk(k, by));
        }
        return;
      }
      case "object":
        if (web.object(n, by)) return;
        return kids(n).forEach((k) => walk(k, by));
      case "jsx_expression":
      case "pair":
      case "assignment_expression":
      case "return_statement": {
        // CommonJS: module.exports = run, exports.run = …
        if (n.type === "assignment_expression") {
          const [left, right] = [field(n, "left"), field(n, "right")];
          if (left && /^(module\.)?exports\b/.test(left.text)) {
            // exports.list = (req, res) => …
            const own = /^(?:module\.)?exports\.([\w$]+)$/.exec(left.text)?.[1];
            if (own && is(right, ...FUNCTIONS)) {
              names.add(own);
              return inside(right, out.add(by, { name: own, kind: kindOf(own, right), node: n, body: field(right, "body"), doc: commentAbove(n.parent ?? n, COMMENT) }));
            }
            if (is(right, "identifier")) names.add(right.text);
            for (const p of is(right, "object") ? kids(right) : []) names.add((is(p, "pair") ? field(p, "value") : p)?.text ?? "");
          }
        }
        if (n.type === "pair") web.pair(n, by);
        for (const k of kids(n)) {
          if (is(k, "identifier")) out.use(by, "names", k.text, k);
          else walk(k, by);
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

  const variable = (d: Node, whole: Node, by: number | null) => web.named(is(field(d, "name"), "identifier") ? field(d, "name")!.text : "", field(d, "value"), by, () => variableOf(d, whole, by));
  const variableOf = (d: Node, whole: Node, by: number | null) => {
    const [name, value, type] = [field(d, "name"), field(d, "value"), field(d, "type")];
    const top = by === null;
    if (is(name, "identifier")) {
      if (type) out.typed(by, name.text, type.text.replace(/^:\s*/, ""));
      else if (is(value, "new_expression")) out.typed(by, name.text, field(value, "constructor")?.text ?? "");
    }
    // const { run } = require("./run")
    const bare = is(value, "await_expression") ? value.namedChild(0) : value;
    const got = is(bare, "call_expression") && /^(require|import)$/.test(field(bare, "function")?.text ?? "") ? kids(field(bare, "arguments") ?? bare)[0] : undefined;
    if (is(got, "string")) {
      if (is(name, "identifier")) out.bring(unquoted(got.text), "*", name.text, d);
      for (const p of is(name, "object_pattern") ? kids(name) : []) out.bring(unquoted(got.text), (field(p, "key") ?? p).text, (field(p, "value") ?? p).text, d);
      return;
    }
    // const Chart = dynamic(() => import("./Chart")) is that Chart.
    const later = is(value, "call_expression") && /^(dynamic|loadable|defineAsyncComponent)$|[lL]azy/.test(called(field(value, "function")).name) ? /import\(\s*(?:\/\*.*?\*\/\s*)?["'`]([^"'`]+)["'`]\s*\)/s.exec(value.text)?.[1] : undefined;
    if (later && is(name, "identifier")) return out.bring(later, /\.then\(\s*\(?\s*\w+\s*\)?\s*=>\s*\(?\{?[^.]*?\b\w+\.(\w+)/s.exec(value!.text)?.[1] ?? "default", name.text, d, isOut(whole));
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
      shapes.constant(value, me);
      if (type) walk(type, me);
      // What stands in it by name: { find() {…}, save: async () => …, users: usersApi, orders: { list() {…} } }
      const stand = (object: Node, at: number, before: string, deep: number) => {
        for (const p of is(object, "object") ? kids(object) : [object]) {
          const inner = is(p, "pair") ? field(p, "value") : p;
          const key = unquoted((field(p, "name") ?? field(p, "key"))?.text ?? "");
          if (is(p, "method_definition") || (is(p, "pair") && is(inner, ...FUNCTIONS))) inside(inner!, out.add(at, { name: key, kind: "method", node: p, body: field(inner!, "body"), doc: commentAbove(p, COMMENT), open: true }));
          else if (is(p, "pair") && is(inner, "object") && deep < 3 && kids(inner!).some((k) => is(k, "method_definition") || is(field(k, "value"), ...FUNCTIONS))) stand(inner!, out.add(at, { name: key, kind: "constant", node: p, doc: commentAbove(p, COMMENT), open: true, sign: `${key}: {…}` }), `${before}.${key}`, deep + 1);
          else {
            const named = is(p, "spread_element") ? p.namedChild(0) : inner;
            if (is(object, "object") && is(named, "identifier", "shorthand_property_identifier", "member_expression") && /^[\w$.]+$/.test(named!.text)) out.bring("=", named!.text, `${before}.${is(p, "spread_element") ? "*" : is(p, "pair") ? key : named!.text}`, p);
            if (is(p, "identifier", "shorthand_property_identifier")) out.use(at, "names", p.text, p);
            else walk(p, at);
          }
        }
      };
      stand(value, me, name.text, 0);
      return;
    }
    if (type) walk(type, by);
    if (is(value, "identifier")) out.use(by, "names", value.text, value);
    else if (value) walk(value, by);
  };
  const web = scriptWeb(out, { called, walk, shapes });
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
          if (/^(GoRoute|AutoRoute|GetPage)$/.test(name.text)) {
            const at = route(given, by, n);
            [on, name] = ["…", null];
            out.inside(at, () => walk(given, by));
            continue;
          }
          asks(name.text, on, given, by, n);
        }
        [on, name] = ["…", null];
        walk(given, by);
      }
    }
  };
  const texts = new Map<string, string>();
  /** '$base/orders/$id' is {}/orders/{} */
  const textOf = (n: Node | null | undefined): string | null => {
    if (!n) return null;
    if (/^["']/.test(n.text)) return unquoted(n.text).replace(/\$\{([^}]*)\}|\$(\w+)/g, (_, a: string | undefined, b: string, at: number) => texts.get(a ?? b) ?? (at === 0 && /^[A-Z]\w*\.\w+$/.test(a ?? "") ? `@${a}` : "{}"));
    const parse = /^Uri\.(?:parse|https?)\(\s*(?:[^,'"]*,\s*)?(["'].*["'])/s.exec(n.text);
    if (parse) return unquoted(parse[1]!).replace(/\$\{[^}]*\}|\$\w+/g, "{}");
    return /^[\w.]+$/.test(n.text) ? (texts.get(n.text) ?? `@${n.text}`) : null;
  };
  /** What is given first, all of it: Routes.home, or a text. */
  const firstOf = (given: Node): string | null => {
    const first = kids(given).flatMap((a) => (is(a, "arguments") ? kids(a) : [a]))[0];
    return textOf(first);
  };
  const argsOf = (given: Node) => kids(given).flatMap((a) => (is(a, "arguments") ? kids(a) : [a])).flatMap((a) => (is(a, "argument") ? kids(a) : [a]));
  const asks = (name: string, on: string, given: Node, by: number | null, at: Node) => {
    const args = argsOf(given).filter((a) => a.type !== "named_argument");
    const text = firstOf(given);
    if (text === null) return;
    const verb = /^(get|post|put|patch|delete|head)(Uri)?$/.exec(name)?.[1];
    const plain = /^(\/|https?:|\{\})/.test(text);
    if (verb && /^(router|app|_router|routes)$/i.test(on) && args.length > 1 && plain) out.route(by, { verb, path: text, node: at, note: /^[\w.]+$/.test(args.at(-1)!.text) ? args.at(-1)!.text : "", sign: `${name} ${text}` });
    else if (verb && (plain || /(http|dio|client|api|service)\w*$/i.test(on))) out.ask(by, verb, text, at);
    else if (/^(go|push|replace|pushReplacement|pushNamed|pushReplacementNamed|popAndPushNamed|toNamed|offNamed|offAllNamed|pushNamedAndRemoveUntil)$/.test(name)) {
      const to = args.map((a) => textOf(a)).find((t) => t !== null && /^(\/|@[A-Z]\w*\.\w+\/)/.test(t));
      if (to) out.ask(by, "PAGE", to, at);
      else if (text.startsWith("@") && /[A-Z]/.test(text)) out.ask(by, "PAGE", text, at);
    }
  };
  const route = (given: Node, by: number | null, at: Node): string => {
    const all = argsOf(given).filter((a) => a.type === "named_argument");
    const value = (key: string) => all.find((a) => a.namedChild(0)?.text.startsWith(key))?.namedChild(1);
    const path = value("path") ?? value("name");
    // Routes.home is more than one part of the tree.
    const whole = path?.parent?.text.replace(/^\w+:\s*/, "") ?? "";
    const text = /^[\w.]+$/.test(whole) ? (texts.get(whole) ?? `@${whole}`) : textOf(path);
    if (text === null) return "";
    const who = value("builder") ?? value("pageBuilder") ?? value("page");
    out.route(by, { path: text || "/", node: at, sign: `route ${whole || path!.text}`, note: [...(who?.text ?? "").matchAll(/\b([A-Z]\w+)\s*\(/g)].map((m) => m[1]!).find((n) => !/(Page|Transition|Provider|Shell)$/.test(n) || !/^(Material|Cupertino|NoTransition|CustomTransition|Bloc|MultiBloc)/.test(n)) ?? "", group: PAGE });
    return text;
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
      case "pair": {
        // MaterialApp(routes: {"/orders": (context) => Orders()})
        const [at, who] = kids(n);
        const text = is(at, "string_literal") ? unquoted(at.text) : "";
        const page = /=>\s*(?:const\s+)?([A-Z]\w*)\(/.exec(who?.text ?? "")?.[1];
        if (text.startsWith("/") && page) out.route(by, { path: text, node: n, sign: oneLine(n.text), note: page, group: PAGE });
        return chain(kids(n), by);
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
    // Retrofit: @GET("/orders") above a function without a body.
    const asked = (n: Node, me: number) => {
      for (const a of notes(n).matchAll(/@(GET|POST|PUT|PATCH|DELETE)\(\s*["']([^"']+)["']/g)) out.ask(me, a[1]!, `/${a[2]!.replace(/^\//, "")}`.replace(/\{[^}]*\}/g, "{}"), n);
    };
    for (let i = 0; i < list.length; i++) {
      const n = list[i]!;
      const head = is(n, "method_signature") ? (kids(n).find((k) => /_signature$/.test(k.type)) ?? n) : is(n, "declaration") ? kids(n).find((k) => /(function|getter|setter|constructor|operator)_signature$/.test(k.type)) : /_signature$/.test(n.type) ? n : undefined;
      if (head) {
        const body = is(list[i + 1], "function_body") ? list[++i]! : null;
        const ids = kids(head).filter((k) => k.type === "identifier");
        const name = field(head, "name")?.text ?? (ids.map((k) => k.text).join(".") || head.text.slice(0, 40));
        const me = out.add(by, { name, kind: inClass ? "method" : "function", node: n, end: body ?? n, doc: above(n), open: isOpen(name), note: notes(n) });
        for (const k of kids(head)) if (k.type !== "identifier") for (const t of typesIn(k)) out.use(me, "names", t.text, t);
        asked(n, me);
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
        const kind = type.find((t) => is(t, "type_identifier"));
        if (kind) for (const m of n.text.matchAll(/(\w+)\s*(?=[;,=]|$)/g)) if (m[1] !== kind.text) out.typed(by, m[1]!, kind.text);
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
    const text = textOf(one.namedChild(1));
    if (text !== null && !text.startsWith("@") && text.includes("/") && !/\s/.test(text)) {
      texts.set(name.text, text);
      out.texts.push({ key: by === null ? name.text : `${out.symbols[by]!.name}.${name.text}`, text });
    }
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
  const texts = new Map<string, string>();
  const textOf = (n: Node | null | undefined): string | null => {
    if (!n) return null;
    if (/string_literal$/.test(n.type)) return unquoted(n.text);
    if (is(n, "binary_expression")) return [field(n, "left"), field(n, "right")].map((k) => textOf(k) ?? "{}").join("");
    if (is(n, "call_expression") && /Sprintf$/.test(field(n, "function")?.text ?? "")) return textOf(kids(field(n, "arguments") ?? n)[0])?.replace(/%[+#]?\w/g, "{}") ?? null;
    return texts.get(n.text) ?? null;
  };
  /** The router whose value is given a name right now. */
  let current = "";
  const VERB = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|Any|Get|Post|Put|Patch|Delete|Head|Options|All)$/;
  const handler = (n: Node | null | undefined): string => (is(n, "identifier", "selector_expression") ? n.text : is(n, "call_expression") ? handler(kids(field(n, "arguments") ?? n)[0]) || (field(n, "function")?.text ?? "").slice(0, 80) : "");
  const addresses = (n: Node, by: number | null, name: string, on: string, given: Node | null): boolean => {
    const args = given ? kids(given) : [];
    const text = textOf(args[0]);
    const last = args.at(-1);
    // gorilla: r.HandleFunc("/x", h).Methods("GET")
    const outer = is(n.parent, "selector_expression") && field(n.parent, "field")?.text === "Methods" ? n.parent.parent : null;
    if (/^(HandleFunc|Handle|Method|MethodFunc)$/.test(name) || (VERB.test(name) && args.length > 1 && !/^(http|client|resty|req)$/.test(on) && !on.endsWith(")"))) {
      const verbFirst = /^Method/.test(name);
      const cut = /^(?:([A-Z]+) )?[\w.]*(\/.*|)$/.exec((verbFirst ? textOf(args[1]) : text) ?? "\0");
      if (cut && args.length > 1) {
        const verb = verbFirst ? (text ?? /Method(\w+)$/.exec(args[0]!.text)?.[1] ?? "") : name.startsWith("Handle") ? (cut[1] ?? (outer ? [...outer.text.slice(n.text.length).matchAll(/["'](\w+)["']|http\.Method(\w+)/g)].map((m) => m[1] ?? m[2]).join("|") : "")) : /^(Any|All)$/.test(name) ? "" : name;
        const fn = is(last, "func_literal") ? last : null;
        const me = out.route(by, { verb, path: cut[2] || "/", node: n, sign: oneLine(n.text.slice(0, 300)), note: handler(last), group: on });
        if (!fn) return false;
        for (const a of args) if (a.id !== fn.id) walk(a, by);
        walk(fn, me);
        return true;
      }
    }
    if (/^(Route|Group|Mount|PathPrefix|With)$/.test(name)) {
      const fn = is(last, "func_literal") ? last : null;
      if (fn) {
        // chi: r.Route("/x", func(r chi.Router) { … })
        out.inside(text ?? "", () => walk(fn, by));
        return true;
      }
      if (name === "Mount" && last) out.join(by, on, handler(last) || last.text.split("(")[0]!, text ?? "", n);
      else if (current !== "" && text !== null) out.join(by, on.split(".PathPrefix")[0]!, current, text, n);
      else if (is(last, "identifier", "selector_expression")) out.join(by, on, last.text, text ?? "", n);
    }
    // It asks for an address.
    if (/^NewRequest(WithContext)?$/.test(name)) {
      const at = args.map((a) => textOf(a)).find((t) => t !== null && t.includes("/"));
      if (at) out.ask(by, /\b(?:Method)?(GET|POST|PUT|PATCH|DELETE)\b/i.exec(given!.text)?.[1] ?? "", at, n);
    } else if (VERB.test(name) && text?.includes("/") && (args.length === 1 || /^(http|client|resty|req)$|[cC]lient$/.test(on) || on.endsWith(")"))) out.ask(by, name, text, n);
    // Routes(r): in there they hang on r.
    if (!VERB.test(name)) for (const a of args) if (is(a, "identifier") && routers.has(a.text)) out.join(by, a.text, on && /^\w+$/.test(on) ? `${on}.${name}` : name, "", n);
    return false;
  };
  const routers = new Set<string>();
  const walk = (n: Node, by: number | null): void => {
    switch (n.type) {
      case "comment":
      case "package_clause":
        return;
      case "parameter_declaration": {
        const type = field(n, "type");
        if (type) for (const k of n.childrenForFieldName("name")) if (k) {
          if (/(Router|RouterGroup|Engine|Echo|Group|ServeMux|Mux|fiber\.App)$/.test(type.text)) routers.add(k.text);
          out.typed(by, k.text, type.text.replace(/^[*&[\]]+/, "").split(".").at(-1)!);
        }
        for (const k of kids(n).slice(1)) walk(k, by);
        return;
      }
      case "short_var_declaration":
      case "assignment_statement": {
        const [left, right] = [field(n, "left"), field(n, "right")];
        const name = left ? (kids(left)[0]?.text ?? "") : "";
        const value = right ? (kids(right)[0] ?? null) : null;
        const text = textOf(value);
        if (text?.includes("/")) texts.set(name, text);
        const type = /^&?(?:\w+\.)?([A-Z]\w*)\{/.exec(value?.text ?? "")?.[1] ?? /^(?:\w+\.)?New([A-Z]\w*)\(/.exec(value?.text ?? "")?.[1];
        if (type) out.typed(by, name, type);
        if (/^(gin\.(Default|New)|echo\.New|chi\.NewRouter|fiber\.New|mux\.NewRouter|http\.NewServeMux)\(|\.(Group|Subrouter)\(/.test(value?.text ?? "") || /\.Subrouter\(\)$/.test(value?.text ?? "")) routers.add(name);
        const before = current;
        current = name;
        for (const k of right ? kids(right) : []) {
          if (is(k, "identifier", "selector_expression")) out.use(by, "names", called(k).name, k, called(k).on);
          else walk(k, by);
        }
        current = before;
        if (n.type === "assignment_statement" && left) walk(left, by);
        return;
      }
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
        const text = textOf(kids(field(n, "value") ?? n)[0]);
        if (text?.includes("/") && !/\s/.test(text)) {
          texts.set(name, text);
          out.texts.push({ key: name, text });
        }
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
        if (addresses(n, by, name, on, given)) return;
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

const WALKS = { python, javascript: script, typescript: script, tsx: script, dart, go, rust: more("rust"), csharp: more("csharp"), java: more("java"), kotlin: more("kotlin"), php: more("php"), ruby: more("ruby"), swift: more("swift"), scala: more("scala"), c: more("c"), cpp: more("cpp") } satisfies Record<Grammar, (root: Node, out: Out) => void>;
