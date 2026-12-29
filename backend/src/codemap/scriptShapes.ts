import type { Node } from "web-tree-sitter";
import { field, is, kids, type Out, unquoted } from "./core.ts";
import { type Field, many, merged, ofType, type Shape, type Typed, type Way } from "./shape.ts";

// What JavaScript and TypeScript take and give: types, classes and zod schemas; what a server reads of a request and what it
// answers with; and what a page sends with a call.

const FUNCTIONS = ["arrow_function", "function_expression", "generator_function", "function", "function_declaration", "method_definition"];
const BODY = /^(?:\w+\.)*(?:req|request|event|evt)\.(?:body|json\(\)|formData\(\)|payload)$|^(?:ctx|c|context)\.(?:request\.body|req\.(?:json|parseBody)\(\)|req\.valid\(["']json["']\)|body)$|^await(?:readBody|parseBody|req\.json)\(|^(?:readBody|getBody)\(\w+\)$/;
const QUERY = /^(?:\w+\.)*(?:req|request)\.(?:query|nextUrl\.searchParams)$|^(?:ctx|c|context)\.(?:query|request\.query|req\.query\(\)|req\.valid\(["']query["']\))$|^getQuery\(\w+\)$|^new URL\((?:req|request)\.url\)\.searchParams$|^newURL\((?:\w+\.)?(?:req|request|ctx\.req|c\.req)\.url[^)]*\)\.searchParams$/;

export function scriptShapes(out: Out, called: (n: Node | null) => { name: string; on: string }) {
  const put = (by: number | null, way: Way, at: Node, shape: Shape) => out.shape(by, way, shape, at);
  const args = (n: Node) => kids(field(n, "arguments") ?? n).filter((k) => k.type !== "comment");
  const bare = (n: Node | null | undefined): Node | null => {
    let at = n ?? null;
    while (is(at, "as_expression", "satisfies_expression", "parenthesized_expression", "non_null_expression", "await_expression", "type_assertion")) at = at.namedChild(is(at, "type_assertion") ? 1 : 0);
    return at;
  };
  const keyOf = (n: Node | null) => (n ? unquoted(n.text) : "");

  // ---------- types ----------

  const typeOf = (node: Node | null, deep = 0): Typed => {
    let n = node;
    while (is(n, "type_annotation", "parenthesized_type", "readonly_type")) n = n.namedChild(0);
    if (!n || deep > 5) return {};
    if (is(n, "object_type")) return { s: { f: members(n, deep) } };
    if (is(n, "array_type")) return { s: many(typeOf(n.namedChild(0), deep + 1)) };
    if (is(n, "union_type")) {
      const all = kids(n).flatMap((k): Node[] => (is(k, "union_type") ? kids(k) : [k]));
      const object = all.find((k) => /object_type|array_type|intersection_type/.test(k.type) || /\{/.test(k.text));
      return object ? { ...typeOf(object, deep + 1), ...(/\b(null|undefined)\b/.test(n.text) ? { o: true } : {}) } : ofType(n.text);
    }
    if (is(n, "intersection_type")) return { s: { with: kids(n).flatMap((k) => typeOf(k, deep + 1).s ?? []) } };
    if (is(n, "generic_type") && /\{/.test(n.text)) {
      const name = n.namedChild(0)?.text ?? "";
      const first = kids(n).find((k) => k.type === "type_arguments")?.namedChild(0) ?? null;
      const inner = typeOf(first, deep + 1);
      if (/^(Promise|Readonly|Partial|Required|NonNullable)$/.test(name)) return inner;
      if (/^(Array|ReadonlyArray)$/.test(name)) return { s: many(inner) };
      return /^(Record|Map)$/.test(name) ? { t: "any" } : { s: { of: name, ...(inner.s ? { arg: inner.s } : {}) } };
    }
    return ofType(n.text);
  };
  const members = (n: Node, deep = 0): Field[] =>
    kids(n).flatMap((m): Field[] => {
      if (!is(m, "property_signature", "public_field_definition")) return [];
      const name = keyOf(field(m, "name"));
      if (name === "" || /^(private|protected|static|declare)\b/.test(m.text)) return [];
      const type = typeOf(field(m, "type"), deep + 1);
      return [{ n: name, ...type, ...(m.children.some((k) => k?.type === "?") || type.o ? { o: true } : {}) }];
    });

  /** z.object({ … }).optional() */
  const zod = (node: Node | null): Typed | null => {
    const n = bare(node);
    if (is(n, "identifier")) return { s: { of: n.text } };
    if (!is(n, "call_expression")) return null;
    const what = field(n, "function");
    if (!is(what, "member_expression")) return null;
    const name = field(what, "property")?.text ?? "";
    const object = field(what, "object");
    const root = object?.text ?? "";
    const first = bare(args(n)[0]);
    if (/^(z|zod|yup|Yup|v|t|Type|Joi|joi|z\.coerce)$/.test(root)) {
      if (/^(object|strictObject|looseObject|Object)$/.test(name) && is(first, "object")) return { s: { f: fieldsIn(first) } };
      if (/^(array|Array|set)$/.test(name)) return { s: many(zod(first) ?? {}) };
      if (/^(number|int|bigint|Number|Integer|Numeric)$/.test(name)) return { t: "num" };
      if (/^(boolean|bool|Boolean)$/.test(name)) return { t: "bool" };
      if (/^(date|Date)$/.test(name)) return { t: "date" };
      if (/^(any|unknown|record|map|Any|Record|Unknown)$/.test(name)) return { t: "any" };
      if (/^(enum|nativeEnum|picklist)$/.test(name)) {
        const all = is(first, "array") ? kids(first).filter((k) => is(k, "string")).map(keyOf) : [];
        return all.length > 0 && all.length <= 8 ? { t: all.join("|") } : {};
      }
      if (/^(optional|nullable|Optional)$/.test(name)) return { ...(zod(first) ?? {}), o: true };
      return {};
    }
    const before = zod(object);
    if (!before) return null;
    if (/^(optional|nullish|nullable|default|catch|notRequired)$/.test(name)) return { ...before, o: true };
    if (name === "array") return { s: many(before) };
    if ((name === "extend" || name === "merge" || name === "and" || name === "augment") && before.s) {
      const more = is(first, "object") ? { f: fieldsIn(first) } : zod(first)?.s;
      return { ...before, s: { with: [before.s, ...(more ? [more] : [])] } };
    }
    if ((name === "pick" || name === "omit") && before.s && is(first, "object")) return { ...before, s: { ...before.s, [name === "pick" ? "pick" : "drop"]: kids(first).map((p) => keyOf(field(p, "key"))) } };
    return before;
  };
  const fieldsIn = (o: Node): Field[] => kids(o).flatMap((p): Field[] => (is(p, "pair") ? [{ n: keyOf(field(p, "key")), ...(zod(field(p, "value")) ?? {}) }] : []));

  /** interface, type, class, or a schema kept under a name */
  const data = (n: Node, me: number): void => {
    if (is(n, "interface_declaration", "class_declaration", "abstract_class_declaration", "class")) {
      const body = field(n, "body");
      const f = body ? members(body) : [];
      if (f.length > 0) put(me, "has", n, { f });
    } else if (is(n, "type_alias_declaration")) {
      const { s } = typeOf(field(n, "value"));
      if (s && (s.f?.length || s.of || s.with)) put(me, "has", n, s);
    }
  };
  const constant = (value: Node | null, me: number): void => {
    if (!value || !/^(z|zod|yup|Yup|v|t|Type|Joi|joi)\b|^\w+(Schema|Dto|Input|Body)\b/.test(value.text)) return;
    const s = zod(value)?.s;
    if (s) put(me, "has", value, s);
  };

  // ---------- servers ----------

  const wayOf = (node: Node | null, named: ReadonlyMap<string, "takes" | "query">): "takes" | "query" | null => {
    const n = bare(node);
    if (!n) return null;
    if (is(n, "identifier")) return named.get(n.text) ?? null;
    if (is(n, "binary_expression") && /\?\?|\|\|/.test(n.children[1]?.text ?? "")) return wayOf(field(n, "left"), named);
    // await req.json().catch(() => null)
    if (is(n, "call_expression") && /^(catch|then)$/.test(called(field(n, "function")).name)) return wayOf(field(field(n, "function")!, "object"), named);
    if (n.endIndex - n.startIndex > 120 || !/member|call|identifier/.test(n.type)) return null;
    const text = n.text.replace(/\s+|[?!](?=\.)/g, "");
    return BODY.test(text) ? "takes" : QUERY.test(text) ? "query" : null;
  };
  const fromPattern = (p: Node): Field[] => kids(p).flatMap((k): Field[] => (is(k, "shorthand_property_identifier_pattern") ? [{ n: k.text }] : is(k, "pair_pattern") ? [{ n: keyOf(field(k, "key")) }] : is(k, "object_assignment_pattern") ? [{ n: k.namedChild(0)?.text ?? "", o: true }] : []));

  const typedValue = (node: Node | null, known: ReadonlyMap<string, Shape>): Typed => {
    const v = bare(node);
    if (is(v, "number")) return { t: "num" };
    if (is(v, "true", "false") || (is(v, "unary_expression") && v.text.startsWith("!")) || (is(v, "binary_expression") && /^([=!]==?|[<>]=?)$/.test(v.children[1]?.text ?? ""))) return { t: "bool" };
    if (is(v, "call_expression") && /^(Number|parseInt|parseFloat)$/.test(field(v, "function")?.text ?? "")) return { t: "num" };
    if (is(v, "member_expression") && field(v, "property")?.text === "length") return { t: "num" };
    const s = shapeOf(v, known);
    return s && !(s.call && !s.many) ? { s } : {};
  };
  const shapeOf = (node: Node | null, known: ReadonlyMap<string, Shape>): Shape | null => {
    // Says itself what it is: rows as Order[]
    if (is(node, "as_expression", "satisfies_expression")) {
      const said = typeOf(node.namedChild(1)).s;
      if (said && (said.of || said.f)) return said;
    }
    const v = bare(node);
    if (is(v, "object")) {
      const shape: Shape = { f: [] };
      for (const p of kids(v)) {
        if (is(p, "pair")) is(field(p, "key"), "computed_property_name") ? (shape.more = true) : shape.f!.push({ n: keyOf(field(p, "key")), ...typedValue(field(p, "value"), known) });
        else if (is(p, "shorthand_property_identifier")) {
          const s = known.get(p.text);
          shape.f!.push({ n: p.text, ...(s && !s.call ? { s } : {}) });
        } else if (is(p, "spread_element")) {
          const s = shapeOf(p.namedChild(0), known);
          if (s) (shape.with ??= []).push(s);
          else shape.more = true;
        }
      }
      return shape;
    }
    if (is(v, "array")) return { ...(shapeOf(kids(v)[0] ?? null, known) ?? {}), many: true };
    if (is(v, "identifier")) return known.get(v.text) ?? null;
    if (is(v, "ternary_expression")) return shapeOf(field(v, "consequence"), known) ?? shapeOf(field(v, "alternative"), known);
    if (is(v, "binary_expression") && /\?\?|\|\|/.test(v.children[1]?.text ?? "")) return shapeOf(field(v, "left"), known) ?? shapeOf(field(v, "right"), known);
    if (!is(v, "call_expression")) return null;
    const { name, on } = called(field(v, "function"));
    const first = args(v)[0] ?? null;
    if (/^(map|flatMap)$/.test(name)) {
      const f = bare(first);
      if (is(f, ...FUNCTIONS)) return { ...(ofFunction(f, known) ?? {}), many: true };
      return is(f, "identifier") ? { call: f.text, many: true } : { many: true };
    }
    if (/^(filter|sort|slice|toSorted|concat|reverse)$/.test(name)) return shapeOf(field(field(v, "function")!, "object"), known);
    if (/^(plainToInstance|plainToClass)$/.test(name) && first) return { of: first.text, ...(is(bare(args(v)[1]), "array") ? { many: true } : {}) };
    if (/^(parse|validateSync)$/.test(name) && /^[\w$.]+$/.test(on) && on !== "JSON" && on !== "…") return { of: on };
    return name !== "" && on !== "…" && /^[\w$.]*$/.test(on) ? { call: on ? `${on}.${name}` : name } : null;
  };
  const ofFunction = (f: Node, known: ReadonlyMap<string, Shape>): Shape | null => {
    const body = bare(field(f, "body"));
    if (!is(body, "statement_block")) return shapeOf(body, known);
    const last = kids(body).filter((k) => is(k, "return_statement")).at(-1);
    return last ? shapeOf(last.namedChild(0), known) : null;
  };

  const bad = (n: Node | null | undefined) => /(^|\D)[45]\d\d(\D|$)|HttpStatus\.(BAD|NOT|FORB|UNAUTH|CONFL|INTERNAL|UNPROC)/.test(n?.text.slice(0, 300) ?? "");
  const server = (fn: Node, me: number): void => {
    const body = field(fn, "body");
    const text = out.text.slice(fn.startIndex, fn.endIndex);
    const isServer = /\b(req|request|ctx|c|reply|res|response|event|context)\b\s*[.,):!?]|NextResponse|\bResponse\.json|@(Body|Query)\(/.test(text);
    const known = new Map<string, Shape>();
    const named = new Map<string, "takes" | "query">();
    const asked: Record<"takes" | "query", Field[]> = { takes: [], query: [] };
    const takes: { way: "takes" | "query"; s: Shape }[] = [];
    const answers: Shape[] = [];
    const backs: Shape[] = [];
    for (const p of kids(field(fn, "parameters") ?? fn).filter((k) => is(k, "required_parameter", "optional_parameter"))) {
      // @Body() order: NewOrder, @Query("page") page: number
      const d = kids(p).find((k) => k.type === "decorator")?.namedChild(0);
      const which = is(d, "call_expression") ? field(d, "function")?.text : undefined;
      const type = typeOf(field(p, "type"));
      if (d && (which === "Body" || which === "Query" || which === "UploadedFile")) {
        const way = which === "Query" ? "query" : "takes";
        const first = args(d)[0];
        if (which === "UploadedFile" || is(first, "string")) asked[way].push({ n: is(first, "string") ? keyOf(first) : "file", ...(which === "UploadedFile" ? { t: "file" } : type), ...(p.type === "optional_parameter" ? { o: true } : {}) });
        else if (type.s) takes.push({ way, s: type.s });
      }
      // (req: Request<P, Answer, NewOrder>)
      const generic = /^:?\s*(?:express\.)?Request<\s*[^,<>]*,\s*[^,<>]*,\s*([\w.]+)/.exec(field(p, "type")?.text ?? "")?.[1];
      if (generic && !/^(any|unknown|ParamsDictionary)$/.test(generic)) takes.push({ way: "takes", s: { of: generic } });
      // Next, Fastify and Elysia: ({ body, query }) => …
      const pattern = field(p, "pattern");
      if (is(pattern, "object_pattern")) for (const f of fromPattern(pattern)) if (f.n === "body" || f.n === "query") named.set(f.n, f.n === "body" ? "takes" : "query");
      if (is(pattern, "identifier") && type.s) known.set(pattern.text, type.s);
    }
    const back = (node: Node | null) => {
      const s = shapeOf(node, known);
      if (s && (s.f?.length || s.of || s.call || s.with)) backs.push(s);
    };
    const answer = (node: Node | null | undefined) => {
      const s = shapeOf(node ?? null, known);
      if (s && (s.f?.length || s.of || s.call || s.with)) answers.push(s);
    };
    const isOwn = (n: Node) => is(n, ...FUNCTIONS) || is(n, "class", "class_declaration");
    const look = (v: Node, own: boolean): void => {
      if (is(v, "comment", "string") || v.type.startsWith("jsx_")) return;
      if (is(v, "variable_declarator")) {
        const [name, value] = [field(v, "name"), field(v, "value")];
        const way = isServer ? wayOf(value, named) : null;
        const said = typeOf(field(v, "type")).s ?? (is(value, "as_expression") ? typeOf(value.namedChild(1)).s : undefined);
        if (way) {
          if (is(name, "identifier")) named.set(name.text, way);
          else if (is(name, "object_pattern")) asked[way].push(...fromPattern(name));
          if (said) takes.push({ way, s: said });
        } else if (isServer && is(name, "object_pattern") && /\.url\b/.test(value?.text ?? "") && /searchParams/.test(name.text)) named.set("searchParams", "query");
        else if (is(name, "identifier")) {
          const s = said ?? shapeOf(value, known);
          if (s) known.set(name.text, s);
          else known.delete(name.text);
          // const got = Orders.safeParse(await req.json())
          const call = bare(value);
          if (isServer && is(call, "call_expression")) schema(call);
        }
      }
      if (own && is(v, "return_statement")) back(v.namedChild(0));
      if (isServer && is(v, "member_expression")) {
        const way = wayOf(field(v, "object"), named);
        const key = field(v, "property")?.text ?? "";
        if (way && !/^(get|getAll|has|entries|forEach|keys|toString|catch|then|map|filter|length|append|set|delete)$/.test(key)) asked[way].push({ n: key });
      }
      if (isServer && is(v, "subscript_expression")) {
        const way = wayOf(field(v, "object"), named);
        const key = field(v, "index");
        if (way && is(key, "string")) asked[way].push({ n: keyOf(key) });
      }
      if (isServer && is(v, "assignment_expression") && /^(ctx|context)\.(body|response\.body)$/.test(field(v, "left")?.text ?? "")) answer(field(v, "right"));
      if (is(v, "call_expression") && isServer) {
        const what = field(v, "function");
        const { name } = called(what);
        const object = is(what, "member_expression") ? field(what, "object") : null;
        const all = args(v);
        const root = object?.text.replace(/\s+/g, "") ?? "";
        if (/^(json|send|jsonp)$/.test(name) && /^(res|response|reply|rep|c|ctx|NextResponse|Response|HttpResponse)\b/.test(root)) {
          const wrong = /\.(status|code|sendStatus)\(\D*[45]\d\d/.test(root) || bad(all[1]);
          if (!wrong && !(name === "json" && all.length === 0)) answer(all[0]);
        }
        if (/^(get|getAll)$/.test(name) && is(all[0], "string")) {
          const way = wayOf(object, named);
          if (way) asked[way].push({ n: keyOf(all[0]), o: true, ...(name === "getAll" ? { s: { many: true } } : {}) });
        }
        // Hono: c.req.query("page")
        if (/^(query|queries)$/.test(name) && /\breq$/.test(root) && is(all[0], "string")) asked.query.push({ n: keyOf(all[0]), o: true });
        schema(v);
      }
      for (const k of kids(v)) look(k, own && !isOwn(k));
    };
    const schema = (v: Node) => {
      const what = field(v, "function");
      const { name, on } = called(what);
      const first = args(v)[0];
      if (!/^(parse|safeParse|parseAsync|safeParseAsync|validate|validateAsync|validateSync|assert|is)$/.test(name) || !first || !/^[\w$.]+$/.test(on)) return;
      const way = wayOf(first, named) ?? (/searchParams/.test(first.text) ? "query" : null);
      if (way && !takes.some((t) => t.s.of === on)) takes.push({ way, s: { of: on } });
    };
    if (body && is(body, "statement_block")) for (const k of kids(body)) look(k, !isOwn(k));
    else if (body) {
      look(body, false);
      back(body);
    }
    for (const { way, s } of takes) put(me, way, fn, s);
    for (const way of ["takes", "query"] as const) if (asked[way].length > 0) put(me, way, fn, { f: merged(asked[way]) });
    const gives = answers.length > 0 ? answers : backs;
    for (const s of gives.slice(0, 6)) put(me, "gives", fn, s);
    const said = typeOf(field(fn, "return_type")).s;
    if (said && (said.of || said.f?.length)) put(me, "back", fn, said);
  };
  /** app.post("/orders", validate(NewOrder), zValidator("query", Page), …) */
  const checks = (all: readonly Node[], me: number): void => {
    for (const a of all) {
      if (!is(a, "call_expression") || !/valid|parse|schema|body/i.test(field(a, "function")?.text ?? "")) continue;
      const [first, second] = args(a);
      const query = /["']query["']/.test(first?.text ?? "") || /query/i.test(field(a, "function")!.text);
      const s = zod(second ?? first ?? null)?.s;
      if (s) put(me, query ? "query" : "takes", a, s);
    }
  };

  // ---------- pages that ask ----------

  /** From where it is handed in: (order: NewOrder) => api.post("/orders", order) */
  const handed = (name: string, from: Node): Shape | null => {
    for (let at = from.parent; at; at = at.parent) {
      if (is(at, ...FUNCTIONS)) {
        for (const p of kids(field(at, "parameters") ?? at)) if (is(field(p, "pattern"), "identifier") && field(p, "pattern")!.text === name) return typeOf(field(p, "type")).s ?? null;
      }
      if (is(at, "statement_block")) for (const s of kids(at)) if (is(s, "lexical_declaration")) for (const d of kids(s)) if (field(d, "name")?.text === name && field(d, "value")) return typeOf(field(d, "type")).s ?? (is(bare(field(d, "value")), "object") ? shapeOf(field(d, "value"), new Map()) : null);
    }
    return null;
  };
  const sent = (node: Node | null | undefined, from: Node): Shape | null => {
    let v = bare(node);
    if (is(v, "call_expression") && field(v, "function")?.text === "JSON.stringify") v = bare(args(v)[0]);
    if (is(v, "identifier", "shorthand_property_identifier")) return handed(v.text, from);
    if (!is(v, "object")) return null;
    const s = shapeOf(v, new Map())!;
    // { params: { page, …rest } }: the rest is what it was handed.
    for (const p of kids(v)) if (is(p, "spread_element") && is(p.namedChild(0), "identifier")) {
      const more = handed(p.namedChild(0)!.text, from);
      if (more) {
        (s.with ??= []).push(more);
        delete s.more;
      }
    }
    return s;
  };
  const asks = (n: Node, by: number | null, name: string): void => {
    const all = args(n);
    const wanted = kids(field(n, "type_arguments") ?? n);
    if (field(n, "type_arguments") && wanted[0]) {
      const s = typeOf(wanted[0]).s;
      if (s) put(by, "wants", n, s);
    }
    const takesBody = /^(post|put|patch)$/i.test(name);
    const options = bare(all.slice(1).find((a, i) => is(bare(a), "object") && !(takesBody && i === 0)));
    const option = (...keys: string[]) => {
      const p = is(options, "object") ? kids(options).find((k) => keys.includes(is(k, "pair") ? keyOf(field(k, "key")) : k.text)) : undefined;
      return is(p, "pair") ? field(p, "value") : p;
    };
    const body = takesBody ? all[1] : option("body", "data", "json");
    const s = body ? sent(body, n) : null;
    if (s) put(by, "sends", n, s);
    const query = option("params", "query", "searchParams");
    const q = query ? sent(query, n) : null;
    if (q) put(by, "params", n, q);
  };

  return { data, constant, server, checks, asks };
}

/** Which fields a file reads: order.total, { total } = order, order["total"], and a column with the key "total". */
export const READS = `
(member_expression property: (property_identifier) @r)
(shorthand_property_identifier_pattern) @r
(pair_pattern key: (property_identifier) @r)
(subscript_expression index: (string) @s)
(pair value: (string) @s)
(array (string) @s)
(arguments (string) @s)
`;
export const READS_JSX = `${READS}(jsx_attribute (string) @s)
`;
