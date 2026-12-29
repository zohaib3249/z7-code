import type { Node } from "web-tree-sitter";
import { PAGE } from "./apis.ts";
import { commentAbove, cut, field, is, kids, LONGEST_DOC, oneLine, type Out, plainComment, unquoted } from "./core.ts";
import { joinPath } from "./paths.ts";
import type { More, SymbolKind } from "./types.ts";

// Languages that are built alike: types with functions in them, attributes above, calls on something. One reader for all;
// what differs stands in SPEC. Then the web frameworks of these languages.

interface Spec {
  types: Record<string, SymbolKind>;
  functions: readonly string[];
  /** Where a name gets its type or its value. */
  fields: readonly string[];
  calls: readonly string[];
  makes: readonly string[];
  imports: readonly string[];
  /** Parts of a type that say what it builds on. */
  bases: readonly string[];
  attributes: readonly string[];
}
const NONE: Spec = { types: {}, functions: [], fields: [], calls: [], makes: [], imports: [], bases: [], attributes: [] };
const C: Spec = { ...NONE, types: { class_specifier: "class", struct_specifier: "class", union_specifier: "class", enum_specifier: "enum" }, functions: ["function_definition"], fields: ["declaration", "field_declaration", "type_definition", "alias_declaration", "preproc_def", "preproc_function_def"], calls: ["call_expression"], makes: ["new_expression"], imports: ["preproc_include"], bases: ["base_class_clause"], attributes: ["attribute_declaration"] };
const SPEC: Record<More, Spec> = {
  rust: { ...NONE, types: { struct_item: "class", enum_item: "enum", trait_item: "interface", type_item: "type", union_item: "class" }, functions: ["function_item", "function_signature_item", "macro_definition"], fields: ["const_item", "static_item", "let_declaration", "field_declaration"], calls: ["call_expression", "macro_invocation"], imports: ["use_declaration", "mod_item"], bases: ["trait_bounds"], attributes: ["attribute_item"] },
  csharp: { types: { class_declaration: "class", record_declaration: "class", struct_declaration: "class", interface_declaration: "interface", enum_declaration: "enum", delegate_declaration: "type" }, functions: ["method_declaration", "constructor_declaration", "local_function_statement", "operator_declaration"], fields: ["field_declaration", "property_declaration", "event_field_declaration", "local_declaration_statement"], calls: ["invocation_expression"], makes: ["object_creation_expression"], imports: ["using_directive"], bases: ["base_list"], attributes: ["attribute_list"] },
  java: { types: { class_declaration: "class", record_declaration: "class", interface_declaration: "interface", enum_declaration: "enum", annotation_type_declaration: "interface" }, functions: ["method_declaration", "constructor_declaration", "compact_constructor_declaration"], fields: ["field_declaration", "local_variable_declaration", "constant_declaration"], calls: ["method_invocation"], makes: ["object_creation_expression"], imports: ["import_declaration"], bases: ["superclass", "super_interfaces", "extends_interfaces"], attributes: ["annotation", "marker_annotation"] },
  kotlin: { types: { class_declaration: "class", object_declaration: "class", type_alias: "type" }, functions: ["function_declaration", "secondary_constructor"], fields: ["property_declaration"], calls: ["call_expression"], makes: [], imports: ["import"], bases: ["delegation_specifiers"], attributes: ["annotation"] },
  php: { types: { class_declaration: "class", interface_declaration: "interface", trait_declaration: "class", enum_declaration: "enum" }, functions: ["method_declaration", "function_definition"], fields: ["property_declaration", "const_declaration", "assignment_expression"], calls: ["function_call_expression", "member_call_expression", "scoped_call_expression", "nullsafe_member_call_expression"], makes: ["object_creation_expression"], imports: ["namespace_use_declaration"], bases: ["base_clause", "class_interface_clause", "use_declaration"], attributes: ["attribute_list"] },
  ruby: { ...NONE, types: { class: "class", module: "class" }, functions: ["method", "singleton_method"], fields: ["assignment"], calls: ["call"], bases: ["superclass"] },
  swift: { ...NONE, types: { class_declaration: "class", protocol_declaration: "interface", typealias_declaration: "type" }, functions: ["function_declaration", "protocol_function_declaration", "init_declaration"], fields: ["property_declaration"], calls: ["call_expression"], imports: ["import_declaration"], bases: ["inheritance_specifier"], attributes: ["attribute"] },
  scala: { types: { class_definition: "class", object_definition: "class", trait_definition: "interface", enum_definition: "enum", type_definition: "type" }, functions: ["function_definition", "function_declaration"], fields: ["val_definition", "var_definition", "val_declaration"], calls: ["call_expression"], makes: ["instance_expression"], imports: ["import_declaration"], bases: ["extends_clause"], attributes: ["annotation"] },
  c: C,
  cpp: C,
};

const COMMENTS = ["comment", "line_comment", "block_comment", "multiline_comment", "documentation_comment", "doc_comment"];
const LEAF = /^((?!scoped_|qualified_)\w*identifier|name|constant|variable_name|self|this|self_expression|this_expression)$/;
const BODY = /(^|_)(body|block|members|declaration_list|field_declaration_list|enumerator_list|enum_variant_list|template_body|compound_statement|accessor_list|arrow_expression_clause)$/;
const STRING = /^(\w*string\w*|encapsed_string|template_string)$/;
const VERB = /^(get|post|put|patch|delete|head|options|any|all)$/i;
const plainName = (text: string) => text.replace(/^[$@&*]+/, "");
/** `client.get(…)`: the name of what is asked with. */
const ASKER = /(client|http|rest|request|retrofit|webTarget|fetcher|reqwest|guzzle|axios|dio|session|api)\w*$/i;

export function more(lang: More): (root: Node, out: Out) => void {
  const spec = SPEC[lang];
  const has = (all: readonly string[], n: Node) => all.includes(n.type);
  const isType = (n: Node) => Object.hasOwn(spec.types, n.type);
  return (root, out) => {
    /** Of a class with routes: what stands before each, and that it only asks: an interface of a client. */
    const classes = new Map<number, { prefixes: string[]; asks: boolean }>();
    /** The variable whose value is read now: a router is called by it. */
    let current = "";
    let routing = 0;
    /** Rails: whose routes are read. */
    let owner = "";

    // ---------- what every language has ----------

    const attributesOf = (n: Node): string => {
      const own = kids(n).flatMap((k) => (has(spec.attributes, k) ? [k] : /^(modifiers|attributes)$/.test(k.type) ? kids(k).filter((m) => has(spec.attributes, m)) : []));
      if (own.length === 0) for (let at = n.previousNamedSibling; at && (has(spec.attributes, at) || has(COMMENTS, at)); at = at.previousNamedSibling) if (has(spec.attributes, at)) own.unshift(at);
      return own.map((a) => oneLine(a.text)).join(" ");
    };
    const docOf = (n: Node): string => {
      const at = is(n.parent, "template_declaration", "export_declaration") ? n.parent : n;
      return commentAbove(at, [...COMMENTS, ...spec.attributes]).split("\n").map((l) => l.replace(/<\/?(summary|para|remarks|c|see|param|returns|code)\b[^>]*>/g, "").replace(/^\/?!\s?/, "").trim()).filter((l) => l !== "" && !/^(@\w+(\(.*\))?|#?\[.*\])$/.test(l)).join("\n");
    };
    const isOpen = (n: Node, name: string): boolean => {
      const head = out.text.slice(n.startIndex, n.startIndex + 200).split(/[({=]/)[0]!;
      if (lang === "rust") return /\bpub\b/.test(head);
      if (lang === "java" || lang === "csharp") return /\bpublic\b/.test(out.text.slice(n.startIndex, Math.min(n.endIndex, n.startIndex + 600)).replace(/\([^)]*\)/g, ""));
      if (lang === "c" || lang === "cpp") return !/\bstatic\b/.test(head);
      return !/\b(private|protected|fileprivate)\b/.test(head) && !name.startsWith("_");
    };
    /** Names of types in it. */
    const types = (n: Node, by: number | null, how: "names" | "extends" = "names"): void => {
      if (LEAF.test(n.type)) {
        const name = plainName(n.text);
        if (/^[A-Z]/.test(name) || (how === "extends" && /^\w+$/.test(name)) || (/^c(pp)?$/.test(lang) && n.type === "type_identifier")) out.use(by, how, name, n);
        return;
      }
      if (/^(qualified_name|scoped_type_identifier|qualified_identifier|scope_resolution|navigation_type|user_type)$/.test(n.type) && kids(n).every((k) => LEAF.test(k.type) || /^(name|namespace_name|qualified_name|scoped_\w+)$/.test(k.type))) {
        const last = n.text.split(/[.\\:]+/).at(-1)!;
        return out.use(by, how, last, n);
      }
      // What stands between < > is not extended.
      if (how === "extends" && /arguments$/.test(n.type)) return types2(n, by);
      if (STRING.test(n.type) || has(COMMENTS, n)) return;
      for (const k of kids(n)) types(k, by, how);
    };
    const types2 = (n: Node, by: number | null) => kids(n).forEach((k) => types(k, by));

    const nameOf = (n: Node): Node | null => field(n, "name") ?? field(n, "pattern") ?? field(n, "left") ?? kids(n).find((k) => LEAF.test(k.type)) ?? null;
    const bodyOf = (n: Node): Node | null => field(n, "body") ?? kids(n).find((k) => BODY.test(k.type)) ?? null;
    /** C hides the name of a function in what it gives back. */
    const inner = (n: Node | null): Node | null => (n && !LEAF.test(n.type) && !/^(qualified_identifier|destructor_name|operator_name)$/.test(n.type) ? inner(field(n, "declarator") ?? kids(n).find((k) => /declarator|identifier/.test(k.type)) ?? null) : n);
    const typeOf = (n: Node): Node | null => field(n, "type") ?? field(n, "returns") ?? kids(n).find((k) => /(^|_)(type|user_type|nullable_type|named_type|optional_type|type_annotation|generic_name)$/.test(k.type)) ?? null;
    const madeOf = (value: Node | null | undefined): string => (value ? (/^(?:await\s+)?(?:new\s+)?([A-Z]\w*)(?:<[^()]*>)?(?:(?:::|\.)(?:new|default|from|make|create|getInstance|builder|shared|build))?\s*[({]/.exec(value.text.slice(0, 200))?.[1] ?? /make_(?:unique|shared)<(\w+)>/.exec(value.text.slice(0, 200))?.[1] ?? "") : "");

    const type = (n: Node, by: number | null) => {
      const named = nameOf(n);
      const name = (named?.text ?? "").split(/[.\\:<]+/).filter(Boolean).at(-1) ?? "";
      const body = bodyOf(n);
      if (name === "" || (/^c(pp)?$/.test(lang) && !body)) {
        if (n.type.endsWith("_specifier")) types(n, by);
        for (const k of body ? kids(body) : []) walk(k, by);
        return;
      }
      const head = out.text.slice(n.startIndex, body?.startIndex ?? n.endIndex);
      // More of a type that stands elsewhere.
      if (lang === "swift" && /^\s*((public|private|fileprivate|internal|open|@\w+)\s+)*extension\b/.test(head)) return beside(name, body, by, kids(n).filter((k) => has(spec.bases, k)));
      const kind: SymbolKind = lang === "swift" && /\benum\s/.test(head) ? "enum" : lang === "kotlin" && /\benum\s+class\b/.test(head) ? "enum" : lang === "kotlin" && /\binterface\s/.test(head) ? "interface" : spec.types[n.type]!;
      const note = attributesOf(n);
      const isView = lang === "swift" && kids(n).some((k) => has(spec.bases, k) && k.text === "View");
      const me = out.add(by, { name, kind: isView ? "component" : kind, node: n, body, doc: docOf(n), open: isOpen(n, name), note });
      for (const k of kids(n)) if (has(spec.bases, k)) types(k, me, "extends");
      // class Orders(private val db: Db)
      for (const p of kids(n).filter((k) => /parameter|primary_constructor/.test(k.type) && k.id !== body?.id)) given(p, me);
      const asks = /FeignClient|RegisterRestClient|HttpExchange\b.*interface/.test(note);
      classes.set(me, { prefixes: prefixesOf(note, name), asks });
      for (const k of body ? kids(body) : []) {
        if (has(spec.bases, k)) types(k, me, "extends");
        else walk(k, me);
      }
      if (lang === "ruby") for (const k of body ? kids(body) : []) if (is(k, "call") && /^(include|extend|prepend)$/.test(field(k, "method")?.text ?? "")) types(field(k, "arguments") ?? k, me, "extends");
    };
    /** Functions of a type that are written outside of it: they belong to it where it stands in this file. */
    const beside = (name: string, body: Node | null, by: number | null, bases: readonly Node[]) => {
      const at = out.symbols.findIndex((s) => s.name === name && /^(class|enum|interface|type|component)$/.test(s.kind));
      if (at !== -1) for (const b of bases) types(b, at, "extends");
      for (const k of body ? kids(body) : []) {
        if (has(spec.functions, k)) func(k, at === -1 ? by : at, name);
        else walk(k, at === -1 ? by : at);
      }
    };

    /** (id: Int, orders: Orders) */
    const given = (n: Node, me: number) => {
      if (/^(\w*parameter|self_parameter|parameter_declaration)$/.test(n.type)) {
        const names = n.childrenForFieldName("name").filter((k): k is Node => k !== null);
        const name = lang === "swift" ? names[0] : (field(n, "name") ?? field(n, "pattern") ?? inner(field(n, "declarator")) ?? kids(n).find((k) => LEAF.test(k.type)));
        const t = lang === "swift" ? names[1] : typeOf(n);
        if (name && t) out.typed(me, plainName(name.text), t.text);
        if (/promotion/.test(n.type) && name && t && out.symbols[me]!.parent !== null) out.typed(out.symbols[me]!.parent, plainName(name.text), t.text);
        types(n, me);
        return;
      }
      for (const k of kids(n)) given(k, me);
    };

    const func = (n: Node, by: number | null, owner = "") => {
      const c = lang === "c" || lang === "cpp";
      const named = c ? inner(field(n, "declarator")) : n.type === "init_declaration" ? null : nameOf(n);
      const all = (named?.text ?? (n.type === "secondary_constructor" ? "constructor" : "init")).split(/::|\./);
      const name = all.at(-1)!;
      if (c && all.length > 1) owner = all.at(-2)!;
      const body = bodyOf(n) ?? (lang === "ruby" ? kids(n).find((k) => k.type === "body_statement") ?? null : null);
      const inType = by !== null && /^(class|interface|enum|type|component)$/.test(out.symbols[by]!.kind);
      const note = attributesOf(n);
      const kind: SymbolKind = lang === "kotlin" && /@Composable\b/.test(note) && /^[A-Z]/.test(name) ? "component" : inType || owner !== "" ? "method" : "function";
      const me = out.add(by, { name, kind, node: is(n.parent, "template_declaration") ? n.parent : n, body, doc: docOf(n), open: isOpen(n, name), note: owner !== "" && !inType ? `(${owner}) ${note}`.trim() : note });
      const params = kids(n).filter((k) => /param/.test(k.type));
      for (const p of c ? [field(n, "declarator") ?? n] : params) given(p, me);
      for (const k of kids(n)) if (k.id !== body?.id && k.id !== named?.id && !params.includes(k) && !has(spec.attributes, k) && !/^(modifiers|attributes)$/.test(k.type) && !(c && k.type.includes("declarator"))) types(k, me);
      attributeRoutes(n, by, me, name, note);
      const [before, was] = [current, routing];
      [current, routing] = ["", 0];
      if (body) walk(body, me);
      [current, routing] = [before, was];
    };

    const variable = (n: Node, by: number | null) => {
      if (n.type === "preproc_def" || n.type === "preproc_function_def") {
        const name = field(n, "name")?.text ?? "";
        if (field(n, "value")) out.add(by, { name, kind: n.type === "preproc_def" ? "constant" : "function", node: n, doc: docOf(n), sign: oneLine(n.text) });
        return;
      }
      if (n.type === "type_definition" || n.type === "alias_declaration") {
        const name = inner(field(n, "declarator") ?? field(n, "name"))?.text ?? "";
        const of = field(n, "type");
        if (of && isType(of) && bodyOf(of)) {
          type(of, by);
          if (nameOf(of) === null || !LEAF.test(nameOf(of)!.type)) out.add(by, { name, kind: "class", node: n, body: bodyOf(of), doc: docOf(n) });
          else out.add(by, { name, kind: "type", node: n, sign: `typedef ${name}`, doc: docOf(n) });
          return;
        }
        const me = out.add(by, { name, kind: "type", node: n, doc: docOf(n) });
        if (of) types(of, me);
        return;
      }
      const inType = by !== null && !/^(function|method|component|hook)$/.test(out.symbols[by]!.kind);
      const head = out.text.slice(n.startIndex, Math.min(n.endIndex, n.startIndex + 200)).split("=")[0]!;
      // int total(int a); is only said here and written elsewhere.
      if (/^c(pp)?$/.test(lang) && !field(n, "default_value") && /^(\w*declarator)$/.test(field(n, "declarator")?.type ?? "") && /function_declarator/.test(`${field(n, "declarator")!.type} ${field(n, "declarator")!.namedChild(0)?.type}`)) {
        const name = inner(field(n, "declarator"))?.text ?? "";
        if (by === null || inType) out.add(by, { name, kind: inType ? "method" : "function", node: n, doc: docOf(n), open: isOpen(n, name) });
        return types(n, by);
      }
      const holders = kids(n).flatMap((k) => (/^(variable_declaration)$/.test(k.type) && lang === "csharp" ? kids(k) : [k])).filter((k) => /^(variable_declarator|init_declarator|property_element|const_element)$/.test(k.type));
      const typeNode = lang === "csharp" ? typeOf(kids(n).find((k) => k.type === "variable_declaration") ?? n) : typeOf(n);
      for (const h of holders.length > 0 ? holders : [n]) {
        const at = lang === "kotlin" ? (kids(n).find((k) => k.type === "variable_declaration") ?? n) : h;
        const name = plainName((/declarator/.test(h.type) && field(h, "declarator") ? inner(h) : nameOf(at))?.text ?? "").replace(/^(mut|this\.|self\.|@)\s*/, "").replace(/^this->/, "");
        const value = field(h, "value") ?? field(h, "right") ?? field(h, "default_value") ?? (holders.length > 0 || lang === "kotlin" ? kids(h).filter((k) => !LEAF.test(k.type) && !/^(variable_declaration|modifiers|user_type|getter|setter)$/.test(k.type)).at(-1) : null);
        const t = typeNode ?? (lang === "kotlin" ? typeOf(at) : null);
        const said = t && !/^(var|auto|val|let)$/.test(t.text) && t.type !== "implicit_type" ? t.text.replace(/^:\s*/, "") : madeOf(value);
        if (/^\w+$/.test(name)) out.typed(by !== null && /^(this|self|@)/.test(nameOf(at)?.text.replace("$", "") ?? "") ? out.symbols[by]!.parent : by, name, said);
        const kept =
          /^\w+$/.test(name) &&
          (lang === "ruby" ? /^[A-Z]/.test(name) : by === null ? lang !== "php" || n.type === "const_declaration" : inType && (n.type === "property_declaration" && lang === "csharp" ? true : /\b(static|const|constexpr|companion)\b/.test(head) || /^(const_item|const_declaration|static_item)$/.test(n.type) || (lang === "scala" && inType)));
        const me = kept ? out.add(by, { name, kind: "constant", node: n, doc: docOf(n), open: isOpen(n, name), sign: oneLine(n.text), note: attributesOf(n) }) : by;
        if (t) types(t, me);
        const before = current;
        if (value) {
          if (by !== null || !kept) current = name;
          else current = name;
          walk(value, me);
        }
        current = before;
      }
      for (const k of kids(n)) if (/^(accessor_list|computed_property|getter|setter|property_hook_list)$/.test(k.type)) walk(k, by);
      const lazily = field(n, "computed_value");
      if (lazily) walk(lazily, by);
    };

    /** What is called, and on what. `before` = the part that has to be read too. */
    /** run(1) { … } is a call of run(1): what is given stands in the inner one. */
    const withoutBlock = (n: Node): Node => {
      const first = n.namedChild(0);
      return lang === "kotlin" && is(first, "call_expression") && kids(n).some((k) => k.type === "annotated_lambda") ? first : n;
    };
    const called = (whole: Node): { name: string; on: string; before: Node | null; at: Node } => {
      const n = withoutBlock(whole);
      let what: Node = field(n, "function") ?? field(n, "macro") ?? n;
      if (what.id === n.id && /^(kotlin|swift)$/.test(lang)) what = n.namedChild(0) ?? n;
      while (is(what, "generic_function", "template_function", "parenthesized_expression")) what = field(what, "function") ?? field(what, "name") ?? what.namedChild(0)!;
      if (LEAF.test(what.type) && what.id !== n.id) return { name: plainName(what.text), on: "", before: null, at: what };
      const suffix = field(what, "suffix");
      const own = field(what, "name") ?? field(what, "method") ?? field(what, "field") ?? (suffix ? (field(suffix, "suffix") ?? suffix) : kids(what).filter((k) => LEAF.test(k.type)).at(-1));
      const before = field(what, "object") ?? field(what, "receiver") ?? field(what, "scope") ?? field(what, "expression") ?? field(what, "value") ?? field(what, "argument") ?? field(what, "path") ?? field(what, "target") ?? (kids(what).length > 1 ? what.namedChild(0) : null);
      const name = plainName((own?.text ?? "").replace(/<.*$/s, "").split("::").at(-1)!);
      if (!before || before.id === own?.id) return { name, on: "", before: null, at: own ?? what };
      const text = before.text.length > 90 ? "…" : before.text.replace(/\s+/g, "").replace(/::|->|\?\.|\?->|!!\.|\\/g, ".").replace(/<[^<>]*>/g, "").replace(/[$@?!*&]/g, "").replace(/^\.+/, "");
      const plain = /^\w[\w.]*$/.test(text);
      return { name, on: plain ? text.replace(/^self\b/, "this") : "…", before, at: own ?? what };
    };
    const argsOf = (whole: Node): Node[] => {
      const n = withoutBlock(whole);
      const list = field(n, "arguments") ?? kids(n).find((k) => /^(value_arguments|argument_list|arguments|token_tree)$/.test(k.type)) ?? kids(kids(n).find((k) => k.type === "call_suffix") ?? n).find((k) => k.type === "value_arguments");
      return (list ? kids(list) : []).map((a) => (/^(argument|value_argument)$/.test(a.type) ? (field(a, "value") ?? kids(a).at(-1) ?? a) : a)).filter((a) => !has(COMMENTS, a));
    };
    const blockOf = (n: Node): Node | null => field(n, "block") ?? kids(n).find((k) => /^(annotated_lambda|do_block|block|lambda_literal)$/.test(k.type)) ?? kids(kids(n).find((k) => k.type === "call_suffix") ?? n).find((k) => k.type === "lambda_literal") ?? null;

    /** A text, with {} for what is put in. */
    const textOf = (n: Node | null | undefined): string | null => {
      if (!n) return null;
      if (STRING.test(n.type) && !/content|fragment/.test(n.type)) {
        const text = unquoted(n.text.replace(/^[$@]+(?=")/, ""));
        if (lang === "ruby") return text.replace(/#\{[^}]*\}/g, "{}");
        if (lang === "swift") return text.replace(/\\\([^)]*\)/g, "{}");
        if (lang === "kotlin" || lang === "scala") return text.replace(/\$\{[^}]*\}|\$\w+/g, "{}");
        if (lang === "php" && n.text.startsWith('"')) return text.replace(/\{\$[^}]*\}|\$\w+(->\w+)?/g, "{}");
        return text;
      }
      if (is(n, "simple_symbol")) return n.text.slice(1);
      if (is(n, "macro_invocation") && /^format!/.test(n.text)) return /"((?:\\.|[^"\\])*)"/.exec(n.text)?.[1]?.replace(/\{[^}]*\}/g, "{}") ?? null;
      if (is(n, "reference_expression", "parenthesized_expression", "argument")) return textOf(n.namedChild(0));
      if (/^(binary_expression|additive_expression|binary|infix_expression)$/.test(n.type) && kids(n).length >= 2) {
        const all = kids(n).map((k) => textOf(k));
        return all.some((t) => t !== null) ? all.map((t) => t ?? "{}").join("") : null;
      }
      if (is(n, "method_invocation", "invocation_expression", "call_expression") && /^(URI\.create|new Uri|URL|Url)\b/.test(n.text)) return textOf(argsOf(n)[0]);
      return null;
    };
    const inString = (n: Node) => textOf(n) ?? "";

    const call = (n: Node, by: number | null) => {
      const { name, on, before, at } = called(n);
      const args = argsOf(n);
      const block = blockOf(n);
      if (name !== "") out.use(by, /^[A-Z]/.test(name) && /^(swift|kotlin)$/.test(lang) ? "shows" : "calls", name, at, on);
      if (before && on === "…") walk(before, by);
      else if (on !== "" && /^[A-Z]/.test(on)) out.use(by, "names", on.split(".")[0]!, at);
      if (lang === "rust" && n.type === "macro_invocation") tokens(n, by);
      if (web(n, by, name, on, args, block, before)) return;
      asks(n, by, name, on, args, block);
      rest(n, by, args, block);
    };
    const rest = (n: Node, by: number | null, args: readonly Node[], block: Node | null) => {
      for (const a of args) value(a, by);
      if (block) walk(block, by);
      // foo(1) { … } and what else hangs on it.
      for (const k of kids(n)) if (/^type_arguments$|template_argument_list/.test(k.type)) types(k, by);
    };
    const value = (a: Node, by: number | null) => {
      if (LEAF.test(a.type)) {
        if (/^\w+$/.test(plainName(a.text)) && !a.text.startsWith("$")) out.use(by, "names", a.text, a);
      } else if (/^(member_access_expression|scoped_identifier|navigation_expression|field_expression|field_access|method_reference|callable_reference|qualified_identifier|class_constant_access_expression)$/.test(a.type) && /^[\w.:\\]+$/.test(a.text)) {
        const all = a.text.split(/::|\.|\\/).filter((p) => p !== "" && p !== "class" && p !== "new");
        out.use(by, "names", all.at(-1)!, a, all.slice(0, -1).join("."));
      } else walk(a, by);
    };
    /** Inside of a macro there are only signs: a name before a bracket is called. */
    const tokens = (n: Node, by: number | null) => {
      for (const t of kids(n)) if (t.type === "token_tree") {
        const all = kids(t);
        all.forEach((k, i) => {
          if (k.type === "identifier" && all[i + 1]?.type === "token_tree" && all[i + 1]!.text.startsWith("(")) out.use(by, "calls", k.text, k, out.text[k.startIndex - 1] === "." ? "…" : "");
        });
        tokens(t, by);
      }
    };

    const bring = (n: Node) => {
      const text = oneLine(n.text).replace(/;$/, "");
      if (lang === "c" || lang === "cpp") return out.bring(/"([^"]+)"/.exec(text)?.[1] ?? "", "*", "*", n, true);
      if (lang === "rust") {
        if (n.type === "mod_item") {
          const body = field(n, "body");
          if (body) walk(body, null);
          else out.bring(`mod.${field(n, "name")?.text}`, "*", field(n, "name")?.text ?? "", n);
          return;
        }
        const spread = (t: string, before: string): void => {
          const open = t.indexOf("{");
          if (open !== -1) {
            let depth = 0;
            let from = open + 1;
            for (let i = open; i < t.length; i++) {
              if (t[i] === "{") depth++;
              else if ((t[i] === "}" && --depth === 0) || (t[i] === "," && depth === 1)) {
                spread(t.slice(from, i).trim(), before + t.slice(0, open));
                from = i + 1;
              }
            }
            return;
          }
          if (t === "") return;
          const [path = "", as] = t.split(/\s+as\s+/);
          const all = (before + path).split("::");
          const last = all.pop()!;
          if (last === "self") return out.bring(all.join("."), "*", as ?? all.at(-1) ?? "", n);
          out.bring(all.join("."), last, last === "*" ? "*" : (as ?? last), n);
        };
        return spread(text.replace(/^(pub(\([^)]*\))?\s+)?use\s+/, ""), "");
      }
      if (lang === "php") {
        for (const c of n.descendantsOfType("namespace_use_clause")) {
          const group = field(n, "body") ? `${kids(n).find((k) => k.type === "namespace_name")?.text ?? ""}\\` : "";
          const all = `${group}${c!.text.split(/\s+as\s+/i)[0]}`.split("\\");
          const last = all.pop()!;
          out.bring(all.join("."), last, field(c!, "alias")?.text ?? last, n);
        }
        return;
      }
      const body = text.replace(/^(import|using)\s+(static\s+|global::)?/, "").replace(/\s*=>\s*/g, " as ");
      if (lang === "scala" && body.includes("{")) {
        const [from = "", list = ""] = body.split(/\.?\{/);
        for (const one of list.replace("}", "").split(",")) out.bring(from, one.trim().split(/ as /)[0]!, one.trim().split(/ as /).at(-1)!, n);
        return;
      }
      const alias = /^(\w+)\s*=\s*(.+)$/.exec(body);
      const [path = "", as] = alias ? [alias[2]!, alias[1]!] : body.split(/\s+as\s+/);
      const all = path.split(".");
      const last = all.pop()!;
      if (lang === "csharp" && !as) out.bring(path, "*", "", n);
      else out.bring(all.join("."), last === "_" ? "*" : last, last === "_" || last === "*" ? "*" : (as ?? last), n);
    };

    const walk = (n: Node, by: number | null): void => {
      if (has(COMMENTS, n)) return;
      if (STRING.test(n.type)) {
        for (const k of kids(n)) if (/interpolat|substitut/.test(k.type)) walk(k, by);
        return;
      }
      if (isType(n)) return type(n, by);
      if (has(spec.functions, n)) return func(n, by);
      if (has(spec.imports, n)) return bring(n);
      if (has(spec.fields, n)) return variable(n, by);
      if (has(spec.calls, n)) return call(n, by);
      if (has(spec.makes, n)) {
        const t = field(n, "type") ?? kids(n).find((k) => /name|identifier|type|constant/.test(k.type));
        const name = t?.text.replace(/<.*$/s, "").split(/[.\\:]+/).at(-1) ?? "";
        if (/^\w+$/.test(name)) out.use(by, "calls", name, n);
        const args = argsOf(n);
        if (/^(HttpRequestMessage|RestRequest|Uri|URL|Request)$/.test(name)) for (const a of args) out.ask(by, /\b(GET|POST|PUT|PATCH|DELETE)\b/i.exec(n.text.replace(/"[^"]*"/g, ""))?.[1] ?? "", inString(a) || "", n);
        for (const a of args) value(a, by);
        for (const k of kids(n)) if (/body$|initializer/.test(k.type)) walk(k, by);
        return;
      }
      if (lang === "rust" && n.type === "impl_item") {
        const of = field(n, "type");
        const trait = field(n, "trait");
        return beside(of?.text.replace(/<.*$/s, "").split("::").at(-1) ?? "", field(n, "body"), by, trait ? [is(trait, "generic_type") ? (field(trait, "type") ?? trait) : trait] : []);
      }
      if (/^(type_identifier|named_type|user_type|generic_type|generic_name)$/.test(n.type)) return types(n, by);
      if (lang === "ruby" && (n.type === "identifier" || n.type === "constant")) return out.use(by, "names", n.text, n);
      if (n.type === "companion_object") {
        for (const k of kids(n)) walk(k, by);
        return;
      }
      for (const k of kids(n)) walk(k, by);
    };

    // ---------- addresses ----------

    interface Attribute {
      name: string;
      args: string;
      /** Those that can be an address. */
      texts: string[];
    }
    const attributes = (note: string): Attribute[] => {
      const all: Attribute[] = [];
      for (const m of note.matchAll(/(?:^|[@[,\s(])([A-Za-z_][\w.:\\]*)\s*(\(|(?=[\]\s,]|$))/g)) {
        let end = m.index + m[0].length;
        if (m[2] === "(") for (let depth = 1; end < note.length && depth > 0; end++) depth += note[end] === "(" ? 1 : note[end] === ")" ? -1 : 0;
        const args = m[2] === "(" ? note.slice(m.index + m[0].length, end - 1) : "";
        const plain = args.replace(/\b(name|Name|produces|consumes|params|headers|method|methods|schemes|condition|requirements|defaults|format|host|Order|data|rank)\s*[=:]\s*(\{[^}]*\}|\[[^\]]*\]|"[^"]*"|'[^']*'|[\w.]+)/g, "");
        all.push({ name: m[1]!.split(/[.:\\]+/).at(-1)!, args, texts: [...plain.matchAll(/"([^"]*)"|'([^']*)'/g)].map((t) => t[1] ?? t[2] ?? "") });
      }
      return all;
    };
    const prefixesOf = (note: string, name: string): string[] => {
      const found = attributes(note).filter((a) => /^(RequestMapping|Path|Route|RoutePrefix|Controller|HttpExchange|FeignClient)$/.test(a.name));
      const own = name.replace(/(Controller|Resource)$/, "");
      const all = found.flatMap((a) => (a.name === "FeignClient" ? [...a.args.matchAll(/\bpath\s*=\s*"([^"]*)"/g)].map((m) => m[1]!) : a.texts)).map((t) => t.replace("[controller]", own.toLowerCase()).replace("[area]", "{area}"));
      return all.length > 0 ? all : [""];
    };
    const attributeRoutes = (n: Node, by: number | null, me: number, name: string, note: string) => {
      if (note === "") return;
      const all = attributes(note);
      const of = by === null ? undefined : classes.get(by);
      const path = all.find((a) => a.name === "Path")?.texts[0];
      const add = (verb: string, texts: readonly string[]) => {
        for (const before of of?.prefixes ?? [""]) for (const t of texts.length > 0 ? texts : [""]) {
          const own = t.replace("[action]", name.toLowerCase());
          const whole = /^(~?\/)/.test(own) && lang === "csharp" ? own.replace("~", "") : joinPath(before.replace("[action]", name.toLowerCase()), own);
          if (of?.asks) out.ask(me, verb, whole.replace(/\{[^}]*\}/g, "{}"), n);
          else out.route(by, { verb, path: whole || "/", node: n, sign: oneLine(note), note: name, doc: docOf(n), group: "" });
        }
      };
      for (const a of all) {
        const verb = /^(Get|Post|Put|Patch|Delete)(Mapping|Exchange)$/.exec(a.name)?.[1] ?? /^Http(Get|Post|Put|Patch|Delete|Head|Options)$/.exec(a.name)?.[1];
        if (verb) add(verb, a.texts.length > 0 ? a.texts : lang === "csharp" ? all.filter((o) => o.name === "Route").flatMap((o) => o.texts) : []);
        else if (a.name === "RequestMapping") add([...a.args.matchAll(/RequestMethod\.(\w+)|\b(GET|POST|PUT|PATCH|DELETE)\b/g)].map((m) => m[1] ?? m[2]).join("|"), a.texts);
        else if (/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(a.name)) {
          // With an address in it, it is Retrofit: a client.
          if (a.texts.length > 0 && lang !== "scala") out.ask(me, a.name, joinPath(a.texts[0]!.replace(/\{[^}]*\}/g, "{}")), n);
          else add(a.name, path === undefined ? [] : [path]);
        } else if (a.name === "Route" && lang === "php") add([...(/methods\s*[:=]\s*(\[[^\]]*\]|["'][A-Z]+["'])/.exec(a.args)?.[1] ?? "").matchAll(/[A-Z]{3,}/g)].map((m) => m[0]).join("|"), a.texts.slice(0, 1));
        else if (a.name === "Route" && lang === "csharp" && !all.some((o) => /^Http/.test(o.name))) add("", a.texts);
        else if (lang === "rust" && (VERB.test(a.name) || a.name === "route") && a.texts[0]?.startsWith("/")) add(a.name === "route" ? (/method\s*=\s*"(\w+)"/.exec(a.args)?.[1] ?? "") : a.name, a.texts.slice(0, 1));
      }
    };

    /** The first part of a chain that says an address for the rest: web::scope("/api").service(…) */
    const chained = (n: Node | null, names: RegExp): string => {
      for (let at = n; at && has(spec.calls, at); ) {
        const c = called(at);
        if (names.test(c.name)) return joinPath(chained(c.before, names), inString(argsOf(at)[0] ?? at));
        at = c.before;
      }
      return "";
    };
    const rootOf = (n: Node | null): string => {
      let at = n;
      while (at && has(spec.calls, at)) at = called(at).before;
      return at && /^[$@\w]+$/.test(at.text) ? plainName(at.text) : "";
    };
    /** What a handler is called: OrderController::show, [OrderController::class, 'show'], "orders#show" */
    const handler = (n: Node | null | undefined): string => {
      if (!n) return "";
      if (LEAF.test(n.type)) return plainName(n.text);
      const text = n.text.replace(/\s+/g, "");
      const list = /^\[\\?([\w\\]+)::class,['"](\w+)['"]\]$/.exec(text) ?? /^['"]([\w\\]+)@(\w+)['"]$/.exec(text);
      if (list) return `${list[1]!.split("\\").at(-1)}.${list[2]}`;
      const alone = /^\\?([\w\\]+)::class$/.exec(text);
      if (alone) return alone[1]!.split("\\").at(-1)!;
      const rails = /^['"]([\w/]+)#(\w+)['"]$/.exec(text);
      if (rails) return `${camel(rails[1]!.split("/").at(-1)!)}Controller.${rails[2]}`;
      return /^[\w.:]{1,80}$/.test(text) ? text.replaceAll("::", ".") : "";
    };
    const camel = (t: string) => t.split("_").map((p) => p.slice(0, 1).toUpperCase() + p.slice(1)).join("");
    const first = (args: readonly Node[]) => (args[0] ? textOf(args[0]) : null);

    /** True = it was a route or a group of them, and all in it is read. */
    const web = (n: Node, by: number | null, name: string, on: string, args: readonly Node[], block: Node | null, before: Node | null): boolean => {
      const path = first(args);
      if (lang === "rust") {
        const base = () => chained(before, /^(scope|resource)$/);
        if (/^(route|nest|nest_service|mount)$/.test(name) && path?.startsWith("/") !== true && name !== "route") return false;
        if (name === "route" && args.length >= 1) {
          const inRes = base();
          if (!path?.startsWith("/") && inRes === "") return false;
          const all: [string, string][] = [];
          let verb = "";
          for (let at: Node | null = args.at(-1)!; at && has(spec.calls, at); at = called(at).before) {
            const c = called(at);
            if (c.name === "to") verb = handler(argsOf(at)[0]);
            else if (VERB.test(c.name) || c.name === "on") all.unshift([c.name === "any" || c.name === "on" ? "" : c.name, handler(argsOf(at)[0]) || verb]);
          }
          for (const [v, who] of all) out.route(by, { verb: v, path: joinPath(inRes, path?.startsWith("/") ? path : "") || "/", node: n, sign: oneLine(n.text), note: who, group: current });
          return false;
        }
        if (/^(nest|merge|service|configure|mount|nest_service)$/.test(name) && args.length > 0) {
          const what = args.at(-1)!;
          const prefix = joinPath(base(), path ?? "");
          const names = is(what, "macro_invocation") ? [...what.text.replace(/^\w+!/, "").matchAll(/[\w:]+/g)].map((m) => m[0]) : has(spec.calls, what) && !/^(web::|Router::new|axum::)/.test(what.text) ? [called(what).before && called(what).name !== "" && /^\w[\w:]*\(/.test(what.text) ? what.text.split("(")[0]! : called(what).name] : LEAF.test(what.type) || is(what, "scoped_identifier") ? [what.text] : [];
          for (const one of names) out.join(by, current, one.replaceAll("::", "."), prefix, n);
          if (names.length === 0) {
            out.inside(prefix, () => walk(what, by));
            return true;
          }
        }
        return false;
      }
      if (lang === "csharp") {
        const verb = /^Map(Get|Post|Put|Patch|Delete|Methods|Hub|Fallback)?$/.exec(name);
        const group = rootOf(before);
        const prefix = chained(before, /^MapGroup$/);
        if (verb && path !== null && args.length > 1 && !verb[0].endsWith("Fallback")) {
          out.route(by, { verb: /^(Methods|Hub)$/.test(verb[1] ?? "") ? "" : (verb[1] ?? ""), path: joinPath(prefix, path) || "/", node: n, sign: oneLine(n.text), note: handler(args.at(-1)), group });
          return false;
        }
        if (name === "MapGroup" && path !== null && current !== "") out.join(by, group, current, joinPath(prefix, path), n);
        else if (/^Map[A-Z]\w+$/.test(name) && !/^Map(Controllers|RazorPages|HealthChecks|OpenApi|BlazorHub)/.test(name) && group !== "" && path === null) out.join(by, group, name, prefix, n);
        return false;
      }
      if (lang === "kotlin" || lang === "swift") {
        if (on === "" && block && (name === "routing" || (name === "route" && path !== null))) {
          routing++;
          out.inside(path ?? "", () => walk(block, by));
          routing--;
          return true;
        }
        const vapor = lang === "swift" && /^(app|routes|router|\w*[rR]outes?|\w*group|api)$/.test(on);
        if (((routing > 0 && on === "") || on === "this" || vapor || (on === "" && by !== null && /^(Route|Routing|Application)\./.test(out.symbols[by]!.sign.replace(/^.*?fun\s+/, "")))) && VERB.test(name) && (block || vapor)) {
          const parts = vapor ? args.map((a) => textOf(a)).filter((t): t is string => t !== null).join("/") : (path ?? "");
          const me = out.route(by, { verb: name, path: parts || "/", node: n, sign: oneLine(n.text), note: block ? "" : handler(args.at(-1)), group: vapor ? on : "" });
          if (block) walk(block, block && !args.some((a) => LEAF.test(a.type)) ? me : by);
          return true;
        }
        if (routing > 0 && on === "" && args.length <= 2 && !block && !VERB.test(name)) out.join(by, "", name, "", n);
        if (vapor && (name === "grouped" || name === "group") && current !== "" && path !== null) out.join(by, on, current, path, n);
        return false;
      }
      if (lang === "php") {
        const root = rootOf(before) || on;
        const slim = /^(app|router|group|r|routes)$/.test(root);
        if (root !== "Route" && !slim) return false;
        const prefix = root === "Route" ? chained(before, /^prefix$/) : "";
        const last = args.at(-1);
        if (name === "group" && last) {
          const own = /['"]prefix['"]\s*=>\s*['"]([^'"]*)/.exec(args.length > 1 ? args[0]!.text : "")?.[1] ?? (slim ? (path ?? "") : "");
          const file = /['"]([^'"]+\.php)['"]/.exec(last.text)?.[1];
          if (file && !/function|fn/.test(last.text)) out.join(by, "", `from:${file.replace(/^\//, "")}`, joinPath(prefix, own), n);
          else out.inside(joinPath(prefix, own), () => walk(last, by));
          return true;
        }
        if ((VERB.test(name) || /^(match|view|redirect|map)$/.test(name)) && args.length > 1) {
          const at = name === "match" || name === "map" ? textOf(args[1]) : path;
          if (at !== null) {
            const verbs = name === "match" || name === "map" ? (args[0]!.text.toUpperCase().match(/[A-Z]{3,}/g) ?? []).join("|") : /^(any|all|view|redirect)$/.test(name) ? "" : name;
            const inline = /^(anonymous_function|arrow_function|anonymous_function_creation_expression)$/.test(last!.type);
            const me = out.route(by, { verb: verbs, path: joinPath(prefix, at) || "/", node: n, sign: oneLine(n.text), note: handler(last), group: name === "view" ? PAGE : "" });
            if (inline) walk(last!, me);
            return true;
          }
        }
        if (/^(resource|apiResource)$/.test(name) && path !== null) {
          const own = path.split(".").map((p, i, all) => (i < all.length - 1 ? `${p}/{${single(p)}}` : p)).join("/");
          pair(n, by, joinPath(prefix, own), single(path.split(".").at(-1)!), handler(args[1]), "GET|POST", "GET|PUT|PATCH|DELETE");
          return true;
        }
        return false;
      }
      if (lang === "ruby") {
        if (name === "draw" && block) {
          routing++;
          walk(block, by);
          routing--;
          return true;
        }
        const option = (key: string) => field(kids(field(n, "arguments") ?? n).find((k) => is(k, "pair") && new RegExp(`^["']?:?${key}["']?\\b`).test(k.text)) ?? n, "value");
        if (routing === 0) {
          // Sinatra: get "/orders" do … end
          if (on !== "" || !block || !VERB.test(name) || !path?.startsWith("/")) return false;
          walk(block, out.route(by, { verb: name, path, node: n, sign: oneLine(n.text.split("\n")[0]!) }));
          return true;
        }
        if (on !== "") return false;
        if (/^(namespace|scope)$/.test(name) && block) {
          const own = name === "namespace" ? (option("path") ? inString(option("path")!) : (path ?? "")) : (path ?? (option("path") ? inString(option("path")!) : ""));
          out.inside(own, () => walk(block, by));
          return true;
        }
        if (/^resources?$/.test(name) && path !== null) {
          const own = option("path") ? inString(option("path")!) : path;
          const one = name === "resource";
          const only = option("only")?.text.match(/\w+/g);
          const except: string[] = option("except")?.text.match(/\w+/g) ?? [];
          const may = (what: string) => (only ? only.includes(what) : !except.includes(what));
          const verbs = (list: Record<string, string>) => [...new Set(Object.entries(list).filter(([k]) => may(k)).map(([, v]) => v))].join("|");
          const who = `${camel(option("controller") ? inString(option("controller")!) : one ? `${path}s` : path)}Controller`;
          pair(n, by, own, one ? "" : "id", who, verbs(one ? { show: "GET", create: "POST", update: "PATCH", destroy: "DELETE" } : { index: "GET", create: "POST" }), one ? "" : verbs({ show: "GET", update: "PATCH", destroy: "DELETE" }));
          const before = owner;
          owner = who;
          if (block) out.inside(one ? own : `${own}/{${single(own)}_id}`, () => walk(block, by));
          owner = before;
          return true;
        }
        if (name === "collection" && block) {
          const top = out.within.pop() ?? "";
          out.inside(top.replace(/\/\{[^}]*\}$/, ""), () => walk(block, by));
          out.within.push(top);
          return true;
        }
        if (name === "root") {
          out.route(by, { verb: "GET", path: "/", node: n, sign: oneLine(n.text), note: handler(option("to") ?? args[0]) });
          return true;
        }
        if (VERB.test(name) && args.length > 0) {
          const arrow = is(args[0], "pair") ? args[0] : null;
          const at = arrow ? inString(field(arrow, "key") ?? arrow) : path;
          if (at === null) return false;
          const outside = option("on")?.text === ":collection" ? (out.within.pop() ?? null) : null;
          if (outside !== null) out.within.push(outside.replace(/\/\{[^}]*\}$/, ""));
          out.route(by, { verb: name, path: at || "/", node: n, sign: oneLine(n.text), note: handler((arrow ? field(arrow, "value") : null) ?? option("to")) || (owner === "" ? at : `${owner}.${at}`) });
          if (outside !== null) out.within.splice(-1, 1, outside);
          return true;
        }
      }
      return false;
    };
    const single = (t: string) => t.split("/").at(-1)!.replace(/ies$/, "y").replace(/s$/, "").replace(/-/g, "_");
    /** All of them, and one by its number. */
    const pair = (n: Node, by: number | null, path: string, id: string, who: string, many: string, one: string) => {
      if (many !== "") out.route(by, { verb: many, path, node: n, sign: oneLine(n.text.split("\n")[0]!), note: who });
      if (one !== "") out.route(by, { verb: one, path: `${path}/{${id}}`, node: n, sign: oneLine(n.text.split("\n")[0]!), note: who });
    };

    const asks = (n: Node, by: number | null, name: string, on: string, args: readonly Node[], block: Node | null) => {
      const verb = /^(get|post|put|patch|delete|head)(?=$|[A-Z_])/i.exec(name)?.[1] ?? "";
      const text = args.map((a) => textOf(a)).find((t) => t !== null && t !== "") ?? null;
      if (text === null || !/^(https?:\/\/|\/|\{\})|^[\w-]+\/[\w{}/-]*$/.test(text)) return;
      const known = /^(uri|exchange|baseUrl|newRequest|request|send|open|getForObject|getForEntity|postForObject|postForEntity|URL|fetch|execute|curl_init|file_get_contents|perform)$/.test(name);
      if (!(verb !== "" && (ASKER.test(on.split(".").at(-1)!) || /^(HTTParty|Faraday|RestClient|Http|Net\.HTTP|requests)$/.test(on) || (on === "" && !block && text.startsWith("/")))) && !(known && (on !== "" || /^(URL|curl_init|file_get_contents)$/.test(name)))) return;
      out.ask(by, verb || (/\b(?:HttpMethod|Method|HTTPMethod)[.:]+(\w+)/.exec(n.text)?.[1] ?? ""), text, n);
    };

    const top = kids(root)[0];
    if (top && has(COMMENTS, top) && (/^(\/\/!|\/\*\*)/.test(top.text) || lang === "ruby" || lang === "cpp" || lang === "c")) {
      const next = kids(root).find((k) => !has(COMMENTS, k));
      const parts = [];
      for (let at: Node | null = top; at && has(COMMENTS, at) && (parts.length === 0 || at.type === top.type); at = at.nextNamedSibling) parts.push(at);
      if (!next || next.startPosition.row - parts.at(-1)!.endPosition.row > 1) out.fileDoc = cut(plainComment(parts.map((p) => p.text.replace(/^\/\/!/, "//")).join("\n")), LONGEST_DOC);
    }
    walk(root, null);
  };
}
