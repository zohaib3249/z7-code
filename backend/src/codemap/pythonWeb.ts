import type { Node } from "web-tree-sitter";
import { field, is, kids, oneLine, type Out, unquoted, VERBS } from "./core.ts";
import { joinPath } from "./paths.ts";

// The web frameworks of Python, each as it is written: Django and its REST framework, FastAPI and Starlette, Flask, aiohttp,
// Litestar, Falcon, Tornado, Bottle, Sanic. And the clients that ask for addresses.

export interface PythonTools {
  dotted(n: Node | null): string;
  called(n: Node | null): { name: string; on: string };
  walk(n: Node, by: number | null): void;
}

const SERVER = /^(FastAPI|APIRouter|Flask|Blueprint|Starlette|Sanic|Quart|Bottle|Robyn|Namespace|Api|Router|Application|Litestar|\w*Router)$/;
const VERB = /^(get|post|put|patch|delete|head|options)$/;

export function pythonWeb(out: Out, { dotted, called, walk }: PythonTools) {
  const texts = new Map<string, string>();
  const servers = new Set<string>();
  /** feed = NotificationViewSet: feed.as_view() is that one. */
  const same = new Map<string, string>();
  /** The list of addresses that is written right now: urlpatterns is the one of its file. */
  let list = "";

  const textOf = (n: Node | null | undefined): string | null => {
    if (!n) return null;
    if (is(n, "string")) return n.namedChildren.some((k) => k?.type === "interpolation") ? kids(n).map((k) => (is(k, "string_content") ? k.text : is(k, "interpolation") ? (texts.get(dotted(k.namedChild(0))) ?? "{}") : "")).join("") : unquoted(n.text);
    if (is(n, "concatenated_string")) return kids(n).map((k) => textOf(k) ?? "").join("");
    if (is(n, "parenthesized_expression")) return textOf(n.namedChild(0));
    if (is(n, "identifier", "attribute")) return texts.get(dotted(n)) ?? (dotted(n).includes("…") ? null : `@${dotted(n)}`);
    if (is(n, "binary_operator")) {
      const [left, right] = [textOf(field(n, "left")), textOf(field(n, "right"))];
      if (field(n, "operator")?.text === "%") return left?.replace(/%\(?\w*\)?[sd]/g, "{}") ?? null;
      const plain = (t: string | null) => (t === null || t.startsWith("@") ? "{}" : t);
      return left === null && right === null ? null : plain(left) + plain(right);
    }
    if (is(n, "call") && called(field(n, "function")).name === "format") return textOf(field(field(n, "function")!, "object"))?.replace(/\{[^}]*\}/g, "{}") ?? null;
    return null;
  };
  const given = (n: Node | null) => (n ? kids(n).filter((k) => k.type !== "comment") : []);
  const plain = (all: readonly Node[]) => all.filter((k) => !is(k, "keyword_argument"));
  const option = (all: readonly Node[], ...names: string[]) => {
    const hit = all.find((k) => is(k, "keyword_argument") && names.includes(field(k, "name")?.text ?? ""));
    return hit ? field(hit, "value") : null;
  };
  const verbsIn = (n: Node | null) => [...new Set((n?.text.toUpperCase().match(/[A-Z]{3,}/g) ?? []))].filter((v) => VERB.test(v.toLowerCase())).join("|");
  const isName = (n: Node | null | undefined): n is Node => is(n, "identifier", "attribute") && !dotted(n).includes("…");

  /** Who answers in Django: views.list, Orders.as_view(), csrf_exempt(views.pay), Orders.as_view({"get": "one"}) */
  const answers = (n: Node | null | undefined): { note: string; verb: string }[] => {
    if (isName(n)) return [{ note: dotted(n), verb: "" }];
    if (!is(n, "call")) return [];
    const { name, on: said } = called(field(n, "function"));
    const on = same.get(said) ?? said;
    const args = given(field(n, "arguments"));
    if (name !== "as_view") return args.map(answers).find((a) => a.length > 0) ?? [{ note: on ? `${on}.${name}` : name, verb: "" }];
    const each = kids(args.find((a) => is(a, "dictionary")) ?? n).filter((p) => is(p, "pair")).map((p) => ({ note: `${on}.${textOf(field(p, "value"))}`, verb: textOf(field(p, "key")) ?? "" }));
    return each.length > 0 ? each : [{ note: on, verb: "" }];
  };
  /** True = it hangs other addresses in here. */
  const include = (n: Node | null | undefined, prefix: string, by: number | null, at: Node): boolean => {
    if (is(n, "attribute") && field(n, "attribute")?.text === "urls") {
      const on = dotted(field(n, "object"));
      if (/(^|\.)site$/.test(on)) return false;
      out.join(by, list, on, prefix, at);
      return true;
    }
    if (!is(n, "call") || !/include/i.test(called(field(n, "function")).name)) return false;
    let what: Node | undefined = given(field(n, "arguments"))[0];
    while (is(what, "tuple", "parenthesized_expression")) what = what.namedChild(0) ?? undefined;
    if (is(what, "string")) out.join(by, list, `from:${unquoted(what.text)}`, prefix, at);
    else if (is(what, "list")) out.inside(prefix, () => walk(what, by));
    else if (is(what, "attribute") && field(what, "attribute")?.text === "urls") {
      const on = dotted(field(what, "object"));
      out.join(by, list, on, prefix, at);
    } else if (isName(what)) out.join(by, list, dotted(what), prefix, at);
    return true;
  };

  const call = (n: Node, by: number | null, name: string, on: string): boolean => {
    const all = given(field(n, "arguments"));
    const args = plain(all);
    const first = args[0];
    const sign = oneLine(n.text);
    // Django
    if (/^(path|re_path|url)$/.test(name) && on === "" && is(first, "string", "concatenated_string") && args.length > 1) {
      const at = (textOf(first) ?? "").replace(/^\^/, "").replace(/\$$/, "");
      const who = args[1];
      if (include(who, at, by, n)) return is(given(field(who!, "arguments") ?? null)[0], "list");
      const admin = is(who, "attribute") && /site\.urls$/.test(who.text);
      const found = answers(who);
      for (const a of found.length > 0 ? found : [{ note: "", verb: "" }]) out.route(by, { verb: a.verb, path: at || "/", node: n, note: admin ? "" : a.note, sign, group: list });
      return false;
    }
    // REST framework: router.register("orders", OrderViewSet)
    if (name === "register" && on !== "" && is(first, "string") && isName(args[1])) {
      const at = textOf(first)!;
      const who = dotted(args[1]);
      out.route(by, { path: `${at}/`, node: n, note: `${who}#list`, sign, group: on });
      out.route(by, { path: `${at}/{id}/`, node: n, note: `${who}#detail`, sign, group: on });
      out.join(by, on, who, at, n);
      return false;
    }
    // FastAPI, Flask, Flask-RESTX, Starlette
    if (/^(include_router|register_blueprint|add_namespace|include_routes|blueprint)$/.test(name) && isName(first)) {
      const prefix = option(all, "prefix", "url_prefix", "path");
      const text = textOf(prefix);
      out.join(by, on, dotted(first), text === null ? "" : name === "register_blueprint" ? `!${text}` : text, n);
      return false;
    }
    if (name === "mount" && on !== "" && isName(args[1]) && textOf(first)) {
      out.join(by, on, dotted(args[1]), textOf(first)!, n);
      return false;
    }
    if (/^(add_api_route|add_url_rule|add_route|add_websocket_route|add_api_websocket_route)$/.test(name) && first) {
      // aiohttp says the verb first.
      const verbFirst = /^[A-Z*]+$/.test(textOf(first) ?? "");
      const at = textOf(verbFirst ? args[1] : first);
      const who = option(all, "endpoint", "view_func", "handler") ?? args.at(-1)!;
      if (at !== null) for (const a of answers(who)) out.route(by, { verb: verbFirst ? textOf(first)!.replace("*", "") : verbsIn(option(all, "methods")), path: at, node: n, note: a.note, sign, group: on });
      return false;
    }
    if (name === "add_resource" && args.length > 1) {
      for (const a of args.slice(1)) if (textOf(a)) out.route(by, { path: textOf(a)!, node: n, note: answers(first)[0]?.note ?? "", sign, group: on });
      return false;
    }
    if (/^(Route|WebSocketRoute|Mount)$/.test(name) && first) {
      const at = textOf(first);
      const who = option(all, "endpoint", "app") ?? args[1];
      const inside = option(all, "routes") ?? (is(args[1], "list") ? args[1] : null);
      if (at === null) return false;
      if (is(inside, "list")) {
        out.inside(at, () => walk(inside, by));
        return true;
      }
      if (inside) out.join(by, "", dotted(inside), at, n);
      else if (name !== "Mount") out.route(by, { verb: verbsIn(option(all, "methods")), path: at, node: n, note: answers(who)[0]?.note ?? "", sign });
      return false;
    }
    // aiohttp: web.get("/x", list), app.router.add_get("/x", list)
    const verb = /^(?:add_)?(get|post|put|patch|delete|head|view)$/.exec(name)?.[1];
    if (verb && (on === "web" || name.startsWith("add_")) && args.length > 1 && textOf(first)?.startsWith("/")) {
      out.route(by, { verb: verb === "view" ? "" : verb, path: textOf(first)!, node: n, note: answers(args[1])[0]?.note ?? "", sign });
      return false;
    }
    // Tornado: [(r"/x", Handler)]
    if (/^(Application|add_handlers|URLSpec|url)$/.test(name)) {
      const pairs = name === "URLSpec" ? [args] : args.flatMap((a) => (is(a, "list") ? kids(a) : [])).filter((t) => is(t, "tuple")).map((t) => kids(t));
      for (const [at, who] of pairs) if (is(at, "string") && isName(who)) out.route(by, { path: textOf(at)!.replace(/^\^|\$$/g, ""), node: at.parent ?? n, note: dotted(who), sign: oneLine((at.parent ?? n).text) });
    }
    // Litestar: Router(path="/x", route_handlers=[Orders])
    const handlers = option(all, "route_handlers");
    if (handlers) for (const h of kids(handlers)) if (isName(h)) out.join(by, name === "Router" ? list : "", dotted(h), textOf(option(all, "path")) ?? "", n);

    // It asks for an address.
    const asks = VERB.test(name) || /^(request|stream|urlopen|websocket_connect|ws_connect)$/.test(name);
    if (asks && on !== "web") {
      const verbFirst = /^(request|stream)$/.test(name) && args.length > 1;
      const at = textOf(verbFirst ? args[1] : (first ?? option(all, "url")));
      const client = /(requests|httpx|client|session|http|api|aiohttp|urllib\w*)\w*$/i.test(on);
      if (at !== null && (client || /^(\/|https?:|\{\})/.test(at)) && (client || !at.startsWith("@"))) out.ask(by, verbFirst ? (textOf(first)?.replace(/^@.*/, "") ?? "") : VERB.test(name) ? name : "", at, n);
    }
    // def routes(app): … called with the app
    if (on !== "app") for (const a of args) if (isName(a) && servers.has(dotted(a)) && !VERBS.has(name)) out.join(by, dotted(a), on ? `${on}.${name}` : name, "", n);
    return false;
  };

  /** Above a function or class. */
  const decorator = (d: Node, what: { by: number | null; name: string; node: Node; isClass: boolean; inClass: boolean; doc: string }): void => {
    const call_ = is(d, "call") ? d : null;
    const { name, on } = called(call_ ? field(call_, "function") : d);
    const all = given(call_ ? field(call_, "arguments") : null);
    const args = plain(all);
    const sign = `@${oneLine(d.text)}`;
    if (name === "action" && what.inClass) {
      const at = textOf(option(all, "url_path")) ?? what.name;
      out.route(what.by, { verb: verbsIn(option(all, "methods")) || "GET", path: `${option(all, "detail")?.text === "True" ? "{id}/" : ""}${at}/`, node: what.node, note: what.name, sign, doc: what.doc, group: "@action" });
      return;
    }
    const own = on === "" && out.imports.some((i) => i.as === name && /^(litestar|starlite|bottle)/.test(i.from));
    if (!VERBS.has(name) || (on === "" && !own) || /(^|\.)(mock|requests|responses|patch)$/.test(on)) return;
    const paths = (args.length > 0 ? args : [option(all, "path", "rule")]).map((a) => textOf(a)).filter((t): t is string => t !== null && (t === "" || /^[/@{]/.test(t)));
    if (paths.length === 0 && !own && !/(router|app|bp|blueprint|api|ns|routes?)$/i.test(on)) return;
    const verb = name === "route" || name === "api_route" ? verbsIn(option(all, "methods", "method")) || (what.isClass || name === "api_route" ? "" : "GET") : name;
    for (const at of paths.length > 0 ? paths : own ? [""] : []) out.route(what.by, { verb, path: at || "/", node: what.node, note: what.name, sign, doc: what.doc, group: on });
  };

  return {
    call,
    decorator,
    /** `x = …` */
    assigned(left: Node | null, right: Node | null, by: number | null, work: () => void): void {
      const name = left ? dotted(left) : "";
      const text = right ? textOf(right) : null;
      const inClass = by !== null && out.symbols[by]!.kind === "class";
      if (name !== "" && text !== null && /^(\/|https?:|\{\})/.test(text) && text.length < 300 && !/\s/.test(text)) {
        texts.set(name, text);
        if (by === null || inClass) out.texts.push({ key: inClass ? `${out.symbols[by]!.name}.${name}` : name, text });
      }
      if (by === null && isName(right) && /(^|\.)[A-Z]\w*[a-z]\w*$/.test(dotted(right))) same.set(name, dotted(right));
      if (is(right, "call")) {
        const made = called(field(right, "function")).name;
        const all = given(field(right, "arguments"));
        if (SERVER.test(made)) servers.add(name);
        const prefix = option(all, "prefix", "url_prefix", ...(/^(Namespace|Router)$/.test(made) ? ["path"] : []));
        if (SERVER.test(made) && prefix && textOf(prefix)) out.join(by, null, name, textOf(prefix)!, right);
        // drf-nested-routers: NestedSimpleRouter(router, "users", lookup="user")
        const [above, at] = plain(all);
        if (/^Nested\w*Router$/.test(made) && isName(above) && textOf(at)) out.join(by, dotted(above), name, joinPath(textOf(at)!, `{${textOf(option(all, "lookup")) ?? "parent"}_id}`), right);
        if (by !== null) out.typed(/^self\./.test(name) ? out.symbols[by]!.parent : by, name.replace(/^self\./, ""), made);
        else out.typed(null, name, made);
      }
      const before = list;
      list = /^(urlpatterns|urls|routes|url_patterns)$/.test(name) || !/^\w+$/.test(name) ? "" : name;
      // urlpatterns = router.urls, urlpatterns += router.urls
      for (const part of is(right, "binary_operator") ? [field(right, "left"), field(right, "right")] : [right]) if (part && /urls?|patterns/.test(name)) include(part, "", by, part);
      work();
      list = before;
    },
    /** `class Orders(Controller): path = "/orders"` */
    prefixOf(body: Node | null): string {
      for (const s of body ? kids(body) : []) {
        const a = is(s, "expression_statement") ? s.namedChild(0) : null;
        if (is(a, "assignment") && field(a, "left")?.text === "path" && is(field(a, "right"), "string")) return textOf(field(a, "right")) ?? "";
      }
      return "";
    },
  };
}
