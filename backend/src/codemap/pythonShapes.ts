import type { Node } from "web-tree-sitter";
import { field, is, kids, type Out, unquoted } from "./core.ts";
import { type Field, merged, ofType, type Shape, type Typed, type Way } from "./shape.ts";

// What Python code takes and gives: serializers of Django REST framework, pydantic, dataclasses, marshmallow, SQLAlchemy and
// Django models; what a view reads of a request, and what it answers with.

const ANSWERS = /^(Response|JsonResponse|JSONResponse|ORJSONResponse|UJSONResponse|jsonify|json_response|make_response)$/;
const TYPES: [RegExp, string][] = [[/^(Integer|BigInteger|SmallInteger|Positive\w*Integer|Float|Decimal|Numeric|Int|AutoField|BigAuto|Duration|Number|Range)/, "num"], [/^(Null)?Bool/, "bool"], [/^(Date|Time)/, "date"], [/^(File|Image)/, "file"], [/^(JSON|Dict|HStore|Raw|Mapping)/, "any"]];
/** Handed in by the framework, and nothing the caller sends. */
const GIVEN = /^(Request|Response|WebSocket|BackgroundTasks|Session|AsyncSession|HttpRequest|HTTPConnection|SecurityScopes|State|Depends)$/;

export function pythonShapes(out: Out, { dotted, called }: { dotted(n: Node | null): string; called(n: Node | null): { name: string; on: string } }) {
  const put = (by: number, way: Way, at: Node, shape: Shape) => out.shape(by, way, shape, at);
  const args = (n: Node | null) => (n ? kids(field(n, "arguments") ?? n).filter((k) => k.type !== "comment") : []);
  const option = (n: Node, name: string) => field(args(n).find((k) => is(k, "keyword_argument") && field(k, "name")?.text === name) ?? n, "value");
  const said = (n: Node, name: string) => {
    const all = args(n).find((k) => is(k, "keyword_argument") && field(k, "name")?.text === name);
    return all ? (field(all, "value")?.text ?? "") : "";
  };
  const plain = (n: Node | null | undefined): string | null => (is(n, "string") && !kids(n).some((k) => k.type === "interpolation") ? unquoted(n.text) : null);
  const strings = (n: Node | null): string[] => (n ? (is(n, "string") ? [unquoted(n.text)] : kids(n).flatMap(strings)) : []);
  const statements = (body: Node | null) => (body ? kids(body).flatMap((k) => (is(k, "expression_statement") ? kids(k) : [k])) : []);
  const bare = (n: Node | null | undefined): Node | null => {
    let at = n ?? null;
    while (is(at, "parenthesized_expression", "await")) at = at.namedChild(0);
    return at;
  };

  /** name = serializers.CharField(required=False) */
  const made = (name: string, value: Node): Field | null => {
    const { name: what, on } = called(field(value, "function"));
    const root = on.split(".")[0]!;
    const from = /^(models|serializers|fields|db|ma|forms|orm|sa|mongo|me)$/.test(root);
    if (/^(relationship|backref|Hidden\w*|GenericRelation|property|Manager)$/.test(what) || (!from && !/(Field|Serializer|Column|Nested|Related|Key)$|^mapped_column$/.test(what))) return null;
    const flag = (key: string) => said(value, key) === "True";
    const list = flag("many");
    const base: Field = { n: name, ...(said(value, "required") === "False" || said(value, "default") !== "" || flag("blank") || flag("null") || flag("nullable") ? { o: true } : {}), ...(flag("read_only") || flag("dump_only") || flag("auto_now") || flag("auto_now_add") || flag("primary_key") || said(value, "editable") === "False" || /^(SerializerMethodField|ReadOnlyField|Method|AutoField|BigAutoField)$/.test(what) ? { only: "r" as const } : flag("write_only") || flag("load_only") ? { only: "w" as const } : {}) };
    const first = args(value).find((k) => !is(k, "keyword_argument")) ?? null;
    if (/Nested$/.test(what)) return { ...base, s: { of: plain(first) ?? dotted(is(first, "call") ? field(first, "function") : first), ...(list ? { many: true } : {}) } };
    if (/Serializer$/.test(what)) return { ...base, s: { of: on && !from ? `${on}.${what}` : what, ...(list ? { many: true } : {}) } };
    if (/^(ListField|List|ArrayField|MultipleChoiceField)$/.test(what)) {
      const child = option(value, "child") ?? first;
      const inner = is(child, "call") ? made("", child) : null;
      return { ...base, s: { ...(inner?.s ?? (inner?.t ? { f: [{ n: "", t: inner.t }] } : {})), many: true } };
    }
    if (/^(ManyToManyField)$/.test(what)) return { ...base, s: { many: true } };
    // Column(Integer), mapped_column(String)
    const type = /^(Column|mapped_column|Field)$/.test(what) && first ? (dotted(is(first, "call") ? field(first, "function") : first).split(".").at(-1) ?? "") : what;
    const t = TYPES.find(([re]) => re.test(type))?.[1];
    return { ...base, ...(t ? { t } : {}) };
  };

  const klass = (n: Node, me: number): void => {
    const own: Field[] = [];
    const shape: Shape = {};
    for (const s of statements(field(n, "body"))) {
      if (is(s, "class_definition") && field(s, "name")?.text === "Meta") {
        for (const a of statements(field(s, "body"))) {
          if (!is(a, "assignment")) continue;
          const [key, value] = [field(a, "left")?.text ?? "", field(a, "right")];
          if (key === "model" && value) shape.model = dotted(value);
          if (key === "fields" && value) {
            shape.pick = plain(value) === "__all__" ? "*" : strings(value);
            const from = /([\w.]+)\.Meta\.fields\b/.exec(value.text)?.[1];
            if (from) shape.pickOf = from;
          }
          if (key === "exclude" && value) [shape.pick, shape.drop] = ["*", strings(value)];
          if (key === "read_only_fields" && value) for (const f of is(value, "identifier") ? (Array.isArray(shape.pick) ? shape.pick : []) : strings(value)) own.push({ n: f, only: "r", t: "?" });
        }
        continue;
      }
      if (!is(s, "assignment")) continue;
      const left = field(s, "left");
      const [value, type] = [field(s, "right"), field(s, "type")];
      if (!is(left, "identifier")) continue;
      const name = left.text;
      if (/^(serializer_class|output_serializer_class|input_serializer_class|request_serializer|response_serializer)$/.test(name) && value && dotted(value)) {
        put(me, "serializer", s, { of: dotted(value) });
        continue;
      }
      if (/^(filterset_fields|filter_fields)$/.test(name) && value) put(me, "query", s, { f: strings(value).filter((f) => /^\w+$/.test(f)).map((f) => ({ n: f, o: true })) });
      if (name.startsWith("_") || /^(model_config|objects|[A-Z][A-Z0-9_]+)$/.test(name)) continue;
      if (type) {
        if (/^(typing\.)?ClassVar\b/.test(type.text)) continue;
        const call = is(value, "call") ? value : null;
        const alias = call ? unquoted(said(call, "alias") || said(call, "serialization_alias")) : "";
        // Field(...) says that it must be there.
        const must = !value || (call !== null && (args(call)[0]?.type === "ellipsis" || (/^(Field|mapped_column|Column)$/.test(called(field(call, "function")).name) && said(call, "default") === "" && said(call, "default_factory") === "" && args(call).every((a) => is(a, "keyword_argument")))));
        own.push({ n: /^[\w-]+$/.test(alias) ? alias : name, ...ofType(type.text), ...(must ? {} : { o: true }), ...(call && said(call, "primary_key") === "True" ? { only: "r" as const } : {}) });
      } else if (is(value, "call")) {
        const f = made(name, value);
        if (f) own.push(f);
      }
    }
    if (own.length > 0 || shape.pick || shape.model) put(me, "has", n, { ...shape, ...(own.length > 0 ? { f: own } : {}) });
  };

  /** "takes" = the body of the request, "query" = what stands behind "?". */
  const wayOf = (node: Node | null, named: ReadonlyMap<string, "takes" | "query">): "takes" | "query" | null => {
    const n = bare(node);
    if (!n) return null;
    if (is(n, "identifier")) return named.get(n.text) ?? null;
    if (is(n, "boolean_operator")) return wayOf(field(n, "left"), named);
    if (is(n, "call") && /^(dict|copy|QueryDict|loads)$/.test(called(field(n, "function")).name) && args(n)[0]) return wayOf(is(field(n, "function"), "attribute") && called(field(n, "function")).name === "copy" ? field(field(n, "function")!, "object") : args(n)[0]!, named);
    const text = n.text.replace(/\s+/g, "");
    if (/^(?:self\.)?(?:request|req)\.(?:data|POST|json|form|FILES|files|body|json\(\)|get_json\([^()]*\)|form\(\)|validated_data)$/.test(text)) return "takes";
    return /^(?:self\.)?(?:request|req)\.(?:query_params|GET|args|query|rel_url\.query|query_string)$/.test(text) ? "query" : null;
  };

  const fn = (n: Node, me: number, decorators: readonly Node[]): void => {
    const known = new Map<string, Shape>();
    const named = new Map<string, "takes" | "query">();
    const asked: Record<"takes" | "query", Field[]> = { takes: [], query: [] };
    const takes: Shape[] = [];
    const answers: Shape[] = [];
    const backs: Shape[] = [];

    const typed = (node: Node | null): Typed => {
      const v = bare(node);
      if (is(v, "integer", "float")) return { t: "num" };
      if (is(v, "true", "false", "comparison_operator", "not_operator")) return { t: "bool" };
      if (is(v, "call")) {
        const { name, on } = called(field(v, "function"));
        if (/^(int|float|len|sum|round|count)$/.test(name) && (on === "" || name === "count")) return { t: "num" };
        if (name === "bool" || name === "exists") return { t: "bool" };
        if (name === "str" || name === "isoformat" || name === "format") return {};
      }
      const s = shapeOf(v);
      // What a function gives is only looked up for the whole answer: here it would be a guess.
      return s && !(s.call && !s.many) ? { s } : {};
    };
    const dict = (v: Node): Shape => {
      const shape: Shape = { f: [] };
      for (const p of kids(v)) {
        if (is(p, "pair")) {
          const key = plain(field(p, "key"));
          if (key === null) shape.more = true;
          else shape.f!.push({ n: key, ...typed(field(p, "value")) });
        } else if (is(p, "dictionary_splat")) {
          const inner = shapeOf(p.namedChild(0));
          if (inner) (shape.with ??= []).push(inner);
          else shape.more = true;
        }
      }
      return shape;
    };
    const list = (s: Shape | null): Shape => (s ? { ...s, many: true } : { many: true });
    const shapeOf = (node: Node | null): Shape | null => {
      const v = bare(node);
      if (!v) return null;
      if (is(v, "dictionary")) return dict(v);
      if (is(v, "list", "tuple", "set")) return list(shapeOf(kids(v)[0] ?? null));
      if (is(v, "list_comprehension", "generator_expression", "set_comprehension")) return list(shapeOf(field(v, "body")));
      if (is(v, "dictionary_comprehension")) return { more: true };
      if (is(v, "conditional_expression")) {
        const [a, , b] = kids(v);
        return shapeOf(a ?? null) ?? shapeOf(b ?? null);
      }
      if (is(v, "boolean_operator")) return shapeOf(field(v, "left"));
      if (is(v, "identifier")) return known.get(v.text) ?? null;
      if (is(v, "attribute") && /^(self|cls)\.[A-Z][A-Z0-9_]+$/.test(v.text)) {
        // Kept once for the whole class.
        let body = n.parent;
        while (body && !is(body.parent, "class_definition")) body = body.parent;
        const kept = statements(body).find((a) => is(a, "assignment") && field(a, "left")?.text === v.text.replace(/^\w+\./, ""));
        return is(field(kept ?? v, "right"), "dictionary") ? dict(field(kept!, "right")!) : null;
      }
      if (is(v, "attribute")) return /^(data|validated_data)$/.test(field(v, "attribute")?.text ?? "") ? shapeOf(field(v, "object")) : null;
      if (!is(v, "call")) return null;
      const what = field(v, "function");
      const { name, on } = called(what);
      const object = is(what, "attribute") ? field(what, "object") : null;
      const all = args(v);
      const first = all.find((a) => !is(a, "keyword_argument")) ?? null;
      const lots = said(v, "many") === "True" ? { many: true as const } : {};
      if (name === "get_serializer" || name === "get_serializer_class") return { of: "#", ...lots };
      if (/Serializer$|Schema$/.test(name)) return { of: on && on !== "…" ? `${on}.${name}` : name, ...lots };
      if (name === "dict" && on === "") {
        const f = all.filter((a) => is(a, "keyword_argument")).map((a) => ({ n: field(a, "name")!.text, ...typed(field(a, "value")) }));
        return f.length > 0 ? { f } : shapeOf(first);
      }
      if (/^(list|sorted|tuple|reversed)$/.test(name) && on === "") return list(shapeOf(first));
      if (/^(model_dump|dict|to_dict|dump|copy|asdict|jsonable_encoder)$/.test(name)) return shapeOf(name === "asdict" || name === "jsonable_encoder" || (name === "dump" && first) ? (name === "dump" ? object : first) : object);
      if (/^(get_paginated_response|paginated_response)$/.test(name)) return { f: [{ n: "count", t: "num" }, { n: "next" }, { n: "previous" }, { n: "results", s: list(shapeOf(first)) }] };
      if (/^(model_validate|from_orm|parse_obj|validate)$/.test(name) && /^[A-Z]/.test(on)) return { of: on };
      if (/^[A-Z]\w*[a-z]/.test(name) && !ANSWERS.test(name)) return { of: on && on !== "…" ? `${on}.${name}` : name };
      const hand = all.map((a) => (is(a, "keyword_argument") ? field(a, "value") : a)).map((a) => dotted(is(a, "identifier", "attribute") ? a : null)).find((a) => /^self\.\w+$|(^|\.)[A-Z]\w*Serializer$/.test(a));
      return name !== "" && on !== "…" ? { call: on ? `${on}.${name}` : name, ...(hand ? { hand } : {}) } : null;
    };
    const bad = (text: string) => /(^|\D)[45]\d\d(\D|$)|HTTP_[45]|BAD_REQUEST|NOT_FOUND|FORBIDDEN|UNAUTHORIZED/.test(text);
    const back = (node: Node | null) => {
      let v = bare(node);
      if (is(v, "expression_list", "tuple")) {
        // return jsonify(…), 404
        const [a, code] = kids(v);
        if (code && bad(code.text)) return;
        v = bare(a);
      }
      if (is(v, "conditional_expression")) return void [kids(v)[0], kids(v)[2]].forEach((k) => back(k ?? null));
      if (is(v, "call") && ANSWERS.test(called(field(v, "function")).name)) {
        const all = args(v);
        const code = said(v, "status") || said(v, "status_code") || all.filter((a) => !is(a, "keyword_argument"))[1]?.text || "";
        if (bad(code)) return;
        const body = option(v, "content") ?? option(v, "data") ?? all.find((a) => !is(a, "keyword_argument")) ?? null;
        const s = body && body.id !== v.id ? shapeOf(body) : null;
        const f = called(field(v, "function")).name === "jsonify" ? all.filter((a) => is(a, "keyword_argument")).map((a) => ({ n: field(a, "name")!.text, ...typed(field(a, "value")) })) : [];
        if (f.length > 0) answers.push({ f });
        else if (s) answers.push(s);
        return;
      }
      const s = shapeOf(v);
      if (s && (s.f?.length || s.of || s.call || s.with)) backs.push(s);
    };
    const look = (v: Node): void => {
      if (is(v, "function_definition", "class_definition", "lambda", "decorated_definition", "comment", "string")) return;
      if (is(v, "assignment")) {
        const [left, right] = [field(v, "left"), field(v, "right")];
        if (is(left, "identifier") && right) {
          const way = wayOf(right, named);
          if (way) named.set(left.text, way);
          else {
            const s = shapeOf(right);
            if (s) known.set(left.text, s);
            else known.delete(left.text);
            named.delete(left.text);
          }
        } else if (is(left, "subscript")) {
          const s = known.get(field(left, "value")?.text ?? "");
          const key = plain(field(left, "subscript"));
          if (s?.f && key !== null) s.f.push({ n: key, ...typed(right) });
        }
        if (right) look(right);
        return;
      }
      if (is(v, "return_statement")) back(v.namedChild(0));
      if (is(v, "subscript")) {
        const way = wayOf(field(v, "value"), named);
        const key = plain(field(v, "subscript"));
        if (way && key !== null) asked[way].push({ n: key });
      }
      if (is(v, "call")) {
        const what = field(v, "function");
        const { name } = called(what);
        const object = is(what, "attribute") ? field(what, "object") : null;
        const first = args(v)[0];
        if (object && /^(get|getlist|pop|getall)$/.test(name) && plain(first) !== null) {
          const way = wayOf(object, named);
          if (way) asked[way].push({ n: plain(first)!, o: true, ...(name === "getlist" || name === "getall" ? { s: { many: true } } : {}) });
        }
        if (object && name === "update" && is(first, "dictionary")) {
          const s = known.get(object.text);
          const more = dict(first);
          if (s?.f) {
            s.f.push(...more.f!);
            if (more.with) (s.with ??= []).push(...more.with);
          }
        }
        const data = option(v, "data");
        if (data && data.id !== v.id && /[Ss]erializer$|Schema$/.test(name) && wayOf(data, named) === "takes") takes.push({ of: name === "get_serializer" ? "#" : shapeOf(v)!.of!, ...(said(v, "many") === "True" ? { many: true } : {}) });
        else if (/^(load|model_validate|parse_obj|validate)$/.test(name) && first && wayOf(first, named) === "takes") {
          const s = shapeOf(object);
          const of = s?.of ?? (/^[A-Z]/.test(object?.text ?? "") ? object!.text : null);
          if (of) takes.push({ of });
        }
      }
      for (const k of kids(v)) look(k);
    };
    for (const k of kids(field(n, "body") ?? n)) look(k);

    for (const s of takes) put(me, "takes", n, s);
    for (const way of ["takes", "query"] as const) if (asked[way].length > 0) put(me, way, n, { f: merged(asked[way]) });
    const gives = answers.length > 0 ? answers : backs;
    for (const s of gives.slice(0, 6)) put(me, "gives", n, s);
    if (field(n, "name")?.text === "get_serializer_class") for (const s of n.text.matchAll(/return\s+([\w.]*Serializer)\b/g)) put(me, "serializer", n, { of: s[1]! });

    for (const d of decorators) {
      const { name, on } = called(is(d, "call") ? field(d, "function") : d);
      if (!is(d, "call")) continue;
      const one = (v: Node | null): Shape | null => {
        if (!v || v.id === d.id) return null;
        if (is(v, "dictionary")) return one(field(kids(v).find((p) => /20\d/.test(field(p, "key")?.text ?? "")) ?? kids(v)[0] ?? v, "value"));
        const s = is(v, "call") ? shapeOf(v) : ofType(v.text).s;
        return s?.call ? null : (s ?? null);
      };
      const set = option(d, "serializer_class");
      if (name === "action" && set && set.id !== d.id) put(me, "serializer", d, { of: dotted(set) });
      if (/^(extend_schema|swagger_auto_schema|response|use_kwargs|arguments|marshal_with|expect)$/.test(name)) {
        const first = args(d).find((a) => !is(a, "keyword_argument")) ?? null;
        const takesIt = one(option(d, "request") ?? option(d, "request_body")) ?? (/^(use_kwargs|arguments|expect)$/.test(name) ? one(first) : null);
        const givesIt = one(option(d, "responses")) ?? (name === "response" ? one(args(d).at(-1) ?? null) : name === "marshal_with" ? one(first) : null);
        if (takesIt) put(me, "takes", d, takesIt);
        if (givesIt) put(me, "back", d, givesIt);
      }
      if (!/^(get|post|put|patch|delete|api_route|route|websocket)$/.test(name) || on === "") continue;
      const model = option(d, "response_model");
      const s = model && model.id !== d.id ? ofType(model.text).s : undefined;
      if (s) put(me, "back", d, s);
      const f = kids(field(n, "parameters") ?? n).flatMap((p): Field[] => {
        const id = is(p, "identifier") ? p.text : is(p, "typed_parameter") ? (p.namedChild(0)?.text ?? "") : (field(p, "name")?.text ?? "");
        const type = field(p, "type")?.text ?? "";
        const usual = field(p, "value");
        const how = /\b(Query|Path|Body|Form|File|Header|Cookie|Depends|Security)\(/.exec(`${type} ${usual?.text ?? ""}`)?.[1] ?? "";
        if (/^(self|request|req|response|db|session|cls)$/.test(id) || !/^\w+$/.test(id) || /^(Header|Cookie|Security)$/.test(how)) return [];
        const t = ofType(type);
        if (how === "Depends") return t.s && /Depends\(\s*\)/.test(`${type} ${usual?.text}`) ? [{ n: id, ...t, t: "query" }] : [];
        if (t.s?.of && GIVEN.test(t.s.of.split(".").at(-1)!)) return [];
        const alias = /alias\s*=\s*["']([\w-]+)["']/.exec(`${type} ${usual?.text ?? ""}`)?.[1];
        return [{ n: alias ?? id, ...t, ...(usual && !/^\w+\(\s*\.\.\./.test(usual.text) ? { o: true } : {}), ...(/^(Body|Form|File)$/.test(how) ? { only: "w" as const } : how === "Query" ? { only: "r" as const } : {}) }];
      });
      if (f.length > 0) put(me, "args", d, { f });
    }
    const type = field(n, "return_type");
    const s = type && decorators.length > 0 ? ofType(type.text).s : undefined;
    if (s?.of && !GIVEN.test(s.of) && !ANSWERS.test(s.of.split(".").at(-1)!)) put(me, "back", n, s);
  };
  return { klass, fn };
}
