import type { Node } from "web-tree-sitter";
import { PAGE } from "./apis.ts";
import { commentAbove, field, is, kids, oneLine, type Out, unquoted, VERBS } from "./core.ts";
import { joinPath } from "./paths.ts";
import type { scriptShapes } from "./scriptShapes.ts";

// The web frameworks of JavaScript and TypeScript. On the server: Express, Hono, Fastify, Koa, Elysia, Nest, hapi, tRPC. In the
// browser: the routers of React, Vue, Angular and TanStack, links, and every way a page asks for an address.
// Pages that are named by where their file lies (Next, Nuxt, SvelteKit, Astro, Remix, Expo) are in apis.ts.

export interface ScriptTools {
  called(n: Node | null): { name: string; on: string };
  walk(n: Node, by: number | null): void;
  shapes: ReturnType<typeof scriptShapes>;
}

const FUNCTIONS = ["arrow_function", "function_expression", "generator_function", "function"];
const SERVER_MADE = /^(express|Router|Hono|OpenAPIHono|fastify|Fastify|Elysia|KoaRouter|polka|restify|createServer|AutoRouter|IttyRouter|Koa)$/;
const CLIENT_MADE = /^(create|extend|hc|treaty|createClient|createFetch|createTRPC\w*|\w*(Client|Api|API|Http))$/;
const SERVER = /(^|\.)(\w*(app|router|routes?|server|fastify|hono)\d*)$/i;
const CLIENT = /(axios|api|http|client|request|fetch|fetcher|\bky|got|superagent|instance|agent|\$)\w*$/i;
const FETCH = /^(\$?fetch|ofetch|useFetch|useLazyFetch|\$api|useSWR\w*|useApi\w*|ky|got|axios|request|\w*(Fetch|fetch|Request|Fetcher|fetcher))$/;
const PAGE_KEYS = ["element", "component", "Component", "children", "lazy", "loadComponent", "loadChildren", "redirectTo", "redirect", "components", "errorElement"];
const GO = /^(push|replace|navigate|redirect|permanentRedirect|prefetch|navigateByUrl|navigateTo|goto)$/;

export function scriptWeb(out: Out, { called, walk, shapes }: ScriptTools) {
  const texts = new Map<string, string>();
  const servers = new Set<string>();
  const clients = new Set<string>();
  let current = "";

  const bare = (n: Node | null | undefined): Node | null => {
    let at = n ?? null;
    while (is(at, "as_expression", "satisfies_expression", "parenthesized_expression", "non_null_expression", "await_expression", "type_assertion")) at = at.namedChild(is(at, "type_assertion") ? 1 : 0);
    // Object.freeze({…})
    if (is(at, "call_expression") && /^(Object\.freeze|defineRoutes|Object\.seal)$/.test(field(at, "function")?.text ?? "")) return bare(kids(field(at, "arguments") ?? at)[0]);
    return at;
  };
  const fnText = (fn: Node): string | null => {
    const body = bare(field(fn, "body"));
    if (!is(body, "statement_block")) return textOf(body);
    const back = kids(body).find((k) => is(k, "return_statement"));
    return back ? textOf(back.namedChild(0)) : null;
  };
  /** An address, with {} for what is put in, or "@NAME.KEY" for one that is kept elsewhere. */
  const textOf = (node: Node | null | undefined): string | null => {
    const n = bare(node);
    if (!n) return null;
    if (is(n, "string")) return unquoted(n.text);
    if (is(n, "template_string")) {
      let text = "";
      let at = n.startIndex + 1;
      for (const k of kids(n)) if (is(k, "template_substitution")) {
        const inner = k.namedChild(0);
        const known = inner ? texts.get(inner.text) : undefined;
        text += out.text.slice(at, k.startIndex) + (known ?? (text === "" && k.startIndex === n.startIndex + 1 && inner && /^[A-Z][\w$]*(\.[\w$]+)*$/.test(inner.text) ? `@${inner.text}` : "{}"));
        at = k.endIndex;
      }
      return text + out.text.slice(at, n.endIndex - 1);
    }
    if (is(n, "identifier")) return texts.get(n.text) ?? `@${n.text}`;
    if (is(n, "member_expression")) return texts.get(n.text) ?? (/^[\w$.]+$/.test(n.text) ? `@${n.text}` : null);
    if (is(n, "call_expression")) {
      const what = field(n, "function");
      return is(what, "member_expression", "identifier") && /^[\w$.]+$/.test(what.text) ? (texts.get(what.text) ?? (/^[A-Z]|[A-Z_]{3,}|(url|path|route|endpoint)s?/i.test(what.text) ? `@${what.text}` : null)) : null;
    }
    if (is(n, "new_expression") && field(n, "constructor")?.text === "URL") return textOf(kids(field(n, "arguments") ?? n)[0]);
    if (is(n, "binary_expression")) {
      const all = [field(n, "left"), field(n, "right")].map((k) => textOf(k));
      return all.every((t) => t === null) ? null : all.map((t) => (t === null || t.startsWith("@") ? "{}" : t)).join("");
    }
    if (is(n, "ternary_expression")) return textOf(field(n, "consequence"));
    return null;
  };
  const isAddress = (t: string | null): t is string => t !== null && /^(\/|https?:\/\/|\{\}|@)/.test(t);
  /** Constants that hold addresses: a string, a list by name, or a function that puts one together. */
  const keep = (key: string, node: Node | null, top: boolean): void => {
    const n = bare(node);
    if (!n) return;
    if (is(n, "object")) {
      if (key.split(".").length > 7) return;
      for (const p of kids(n)) {
        if (is(p, "pair")) keep(`${key}.${unquoted(field(p, "key")?.text ?? "")}`, field(p, "value"), top);
        else if (is(p, "method_definition")) keepText(`${key}.${field(p, "name")?.text}`, fnText(p), top);
      }
      return;
    }
    if (is(n, "string", "template_string", "binary_expression")) keepText(key, textOf(n), top);
    else if (is(n, "arrow_function", "function_expression", "function_declaration")) keepText(key, fnText(n), top);
  };
  const keepText = (key: string, text: string | null, top: boolean) => {
    if (text === null || text.startsWith("@") || !text.includes("/") || /\s/.test(text) || text.length > 300) return;
    texts.set(key, text);
    if (top && out.texts.length < 5_000) out.texts.push({ key, text });
  };

  const pairs = (n: Node) => new Map(kids(n).flatMap((p): [string, Node][] => (is(p, "pair") ? [[unquoted(field(p, "key")?.text ?? ""), field(p, "value")!]] : is(p, "method_definition") ? [[field(p, "name")?.text ?? "", p]] : is(p, "shorthand_property_identifier") ? [[p.text, p]] : [])));
  const argsOf = (n: Node) => kids(field(n, "arguments") ?? n).filter((k) => k.type !== "comment");
  const isFn = (n: Node | null | undefined): n is Node => is(n, ...FUNCTIONS);
  const verbOf = (options: Node | null | undefined): string | null => {
    const n = bare(options);
    if (!n) return "GET";
    if (is(n, "string")) return VERBS.has(unquoted(n.text).toLowerCase()) ? unquoted(n.text) : "GET";
    if (!is(n, "object")) return "";
    const method = pairs(n).get("method");
    return method ? (is(method, "string") ? unquoted(method.text) : "") : kids(n).some((k) => is(k, "spread_element")) ? "" : "GET";
  };
  /** Who answers: list, ctrl.list, wrap(ctrl.list), ctrl.list.bind(ctrl) */
  const handler = (node: Node | null | undefined): string => {
    const n = bare(node);
    if (is(n, "identifier", "member_expression")) return /^[\w$.]{1,100}$/.test(n.text) ? n.text : "";
    if (!is(n, "call_expression")) return "";
    const { name, on } = called(field(n, "function"));
    if (name === "bind" && on !== "…") return on;
    return argsOf(n).filter((a) => !is(a, "string", "object")).map(handler).find(Boolean) ?? "";
  };
  /** The first in a.b().c().d(): its name, or what makes it; and the address said on the way. */
  const chainOf = (n: Node): { root: Node; path: string | null } => {
    let path: string | null = null;
    let at: Node = n;
    for (;;) {
      if (is(at, "call_expression")) {
        const what = field(at, "function");
        if (!is(what, "member_expression")) return { root: at, path };
        if (field(what, "property")?.text === "route" && path === null) path = textOf(argsOf(at)[0]);
        at = field(what, "object")!;
      } else return { root: at, path };
    }
  };
  const makerOf = (n: Node | null): string => (is(n, "call_expression") ? called(field(n, "function")).name : is(n, "new_expression") ? called(field(n, "constructor")).name : "");
  const isServer = (name: string) => servers.has(name) || (!clients.has(name) && SERVER.test(name));
  const walkFn = (fn: Node, by: number | null) => {
    for (const part of ["parameters", "return_type", "body"]) {
      const p = field(fn, part);
      if (p) walk(p, by);
    }
  };
  /** import("./Home.vue") is Home. */
  const lazyName = (n: Node | null | undefined, by: number | null): { name: string; file: string } => {
    const file = /import\(\s*(?:\/\*.*?\*\/\s*)?["'`]([^"'`]+)["'`]\s*\)/s.exec(n?.text ?? "")?.[1] ?? "";
    if (file === "") return { name: "", file };
    const name = /\.then\(\s*\(?\s*\w+\s*\)?\s*=>\s*\w+\.(\w+)/.exec(n!.text)?.[1];
    const as = name ?? file.split("/").at(-1)!.replace(/\.\w+$/, "").replace(/\W/g, "_");
    out.bring(file, name ?? "default", as, n!);
    void by;
    return { name: as, file };
  };
  const pageHandler = (all: ReadonlyMap<string, Node>, by: number | null): string => {
    for (const key of ["element", "component", "Component", "loadComponent", "lazy"]) {
      const n = all.get(key);
      if (!n) continue;
      const shown = /^\(?\s*<([\w.]+)/.exec(n.text)?.[1];
      // <Guard><Home /></Guard> is about Home.
      if (shown) return [...n.text.matchAll(/<([A-Z][\w.]*)/g)].map((m) => m[1]!).filter((c) => !/^(Suspense|Fragment|React\.|\w*(Guard|Provider|Boundary|Protected\w*|Private\w*|Require\w*|Layout)$)/.test(c))[0] ?? shown;
      const lazy = lazyName(n, by).name;
      if (lazy) return lazy;
      if (is(n, "identifier", "member_expression")) return n.text;
    }
    return "";
  };

  /** Objects that say an address. True = all in it is read. */
  const object = (n: Node, by: number | null): boolean => {
    const all = pairs(n);
    const path = all.get("path") ?? (all.has("index") ? null : undefined);
    if (path !== undefined && PAGE_KEYS.some((k) => all.has(k)) && !all.has("handler")) {
      const text = path === null ? "" : (textOf(path) ?? "");
      const lazy = all.get("loadChildren");
      if (!lazy || all.has("component")) out.route(by, { path: text, node: n, note: pageHandler(all, by), sign: oneLine(n.text).slice(0, 200), group: PAGE });
      if (lazy) {
        const { name, file } = lazyName(lazy, by);
        if (file) out.join(by, PAGE, name || `from:${file}`, text, n);
      }
      for (const [key, value] of all) {
        if (key === "path") continue;
        if (key === "children" || key === "routes") {
          if (is(value, "identifier", "shorthand_property_identifier")) out.join(by, PAGE, value.text, text, n);
          out.inside(text, () => (is(value, "identifier", "shorthand_property_identifier") ? out.use(by, "names", value.text, value) : walk(value, by)));
        } else if (is(value, "identifier", "shorthand_property_identifier")) out.use(by, "names", value.text, value);
        else walk(value, by);
      }
      return true;
    }
    // fastify.route({ method, url, handler }), hapi, and routes of @hono/zod-openapi
    const method = all.get("method");
    const where = all.get("url") ?? all.get("path");
    if (method && where && (all.has("handler") || (all.has("path") && all.has("responses")))) {
      const text = textOf(where);
      const who = all.get("handler");
      if (text !== null) {
        const verbs = [...method.text.toUpperCase().matchAll(/[A-Z]{3,}/g)].map((m) => m[0]).join("|");
        const to = is(n.parent, "arguments") ? called(field(n.parent.parent!, "function")).on : "";
        out.route(by, { verb: verbs, path: text || "/", node: n, note: handler(who), sign: `${verbs} ${text}`, group: to || current });
      }
      return false;
    }
    if (all.has("url")) {
      const text = textOf(all.get("url"));
      const call = is(n.parent, "arguments") ? (field(n.parent.parent!, "function")?.text ?? "") : "";
      const back = n.parent && !is(n.parent, "arguments", "pair", "array");
      if (isAddress(text) || (text && back && /query|mutation|request/i.test(out.text.slice(Math.max(0, n.startIndex - 80), n.startIndex)))) {
        if (method || /axios|request|http|fetch|api|client/i.test(call) || back) out.ask(by, verbOf(n) ?? "", isAddress(text) ? text : `/${text}`, n);
      }
    }
    return false;
  };

  const call = (n: Node, by: number | null, name: string, on: string): boolean => {
    const args = argsOf(n);
    const [first] = args;
    const last = args.at(-1);
    const what = field(n, "function");
    const chain = on === "…" ? chainOf(field(what!, "object") ?? n) : null;
    const maker = chain ? makerOf(chain.root) : "";
    const root = chain && is(chain.root, "identifier", "member_expression") ? chain.root.text : on;
    const group = SERVER_MADE.test(maker) ? current : root;
    const server = SERVER_MADE.test(maker) || isServer(root);

    if (VERBS.has(name) && name !== "route" && on !== "") {
      const said = is(bare(first), "array") ? kids(bare(first)!).map((k) => textOf(k)) : [textOf(first)];
      const inChain = chain?.path ?? null;
      const paths = inChain !== null && !(said[0] ?? "").startsWith("/") ? [inChain] : said.filter((t): t is string => t !== null && /^(\/|\*|@|$)/.test(t));
      const many = args.length > (inChain !== null && paths[0] === inChain ? 0 : 1);
      const handles = isFn(bare(last)) || (is(bare(last), "identifier", "member_expression", "call_expression") && (servers.has(root) || SERVER_MADE.test(maker) || (server && !CLIENT.test(root)))) || (server && is(bare(last), "array"));
      if (paths.length > 0 && many && handles && (server || (isFn(bare(last)) && !clients.has(root) && /(^|\.)\w*api\w*$/i.test(root)))) {
        const fn = isFn(bare(last)) ? bare(last) : null;
        const verb = /^(all|route|use)$/.test(name) ? "" : name === "ws" || name === "websocket" ? "WEBSOCKET" : name;
        let me: number | null = by;
        for (const p of paths) if (!p.startsWith("@") || /[A-Z]/.test(p)) me = out.route(by, { verb, path: p || "/", node: n, body: fn, doc: commentAbove(n.parent ?? n, ["comment"]), note: handler(last), sign: oneLine(out.text.slice(n.startIndex, Math.min(fn?.startIndex ?? n.endIndex, n.startIndex + 300))), group });
        if (me !== null && me !== by) {
          if (fn) shapes.server(fn, me);
          shapes.checks(args.slice(1), me);
        }
        if (chain) walk(field(what!, "object")!, by);
        for (const a of args) {
          if (fn && a === last) walkFn(fn, me);
          else if (is(a, "identifier", "member_expression")) out.use(by, "names", called(a).name, a, called(a).on);
          else walk(a, by);
        }
        return true;
      }
    }
    if ((/^(use|route|register|mount|group|basePath|prefix)$/.test(name) || (name === "get" && false)) && (server || on === "…")) {
      const text = textOf(first);
      const path = text !== null && /^[/@]/.test(text) && !is(bare(first), "identifier", "call_expression", "member_expression") ? text : text !== null && args.length > 1 && text.startsWith("@") && /^@[A-Z_.\d]+$/.test(text) ? text : "";
      const options = is(bare(last), "object") ? pairs(bare(last)!) : null;
      const prefix = options?.get("prefix") ? (textOf(options.get("prefix")) ?? "") : path;
      const fn = args.map(bare).find((a) => isFn(a)) ?? null;
      if (/^(group|register)$/.test(name) && fn) {
        for (const a of args) if (bare(a) === fn) out.inside(prefix, () => {
          const before = current;
          current = "";
          // Its first parameter is the app in there.
          const param = /^[\w$]+/.exec((field(fn, "parameters") ?? field(fn, "parameter"))?.text.replace(/^\(/, "").trim() ?? "")?.[0];
          if (param) servers.add(param);
          walkFn(fn, by);
          current = before;
        });
        else walk(a, by);
        return true;
      }
      for (const a of args) {
        const b = bare(a);
        const file = is(b, "call_expression") ? /^(?:require|import)\(\s*["'`]([^"'`]+)["'`]\s*\)/.exec(b.text)?.[1] : undefined;
        if (file) out.join(by, group, `from:${file}`, prefix, n);
        else if (is(b, "identifier", "member_expression") && /^[\w$.]+$/.test(b.text) && textOf(b) !== path) out.join(by, group, b.text, prefix, n);
        else if (is(b, "call_expression")) {
          const c = called(field(b, "function"));
          // Koa: app.use(router.routes())
          if (c.name === "routes" && c.on !== "" && c.on !== "…") out.join(by, group, c.on, prefix, n);
          else if (c.name !== "" && c.on !== "…") out.join(by, group, c.on ? `${c.on}.${c.name}` : c.name, prefix, n);
        } else if (is(b, "new_expression") && SERVER_MADE.test(makerOf(b))) out.inside(prefix, () => walk(b, by));
      }
      if (/^(basePath|prefix)$/.test(name) && text && !chain) out.join(by, null, root, text, n);
    }
    if (name === "setGlobalPrefix" && textOf(first)) out.join(by, null, "#nest", textOf(first)!, n);

    // tRPC: router({ list: procedure.query(…), users: usersRouter })
    if (/^(router|createTRPCRouter|createRouter|mergeRouters)$/.test(name) && is(bare(first), "object") && (/procedure|Router\b/i.test(first!.text) || kids(bare(first)!).every((k) => is(k, "shorthand_property_identifier")))) {
      const inner = (o: Node, before: string) => {
        for (const [key, value] of pairs(o)) {
          const v = bare(value)!;
          if (is(v, "object")) inner(v, joinPath(before, key));
          else if (is(v, "identifier", "shorthand_property_identifier")) out.join(by, current, v.text, joinPath(before, key), v);
          else if (is(v, "call_expression") && /\.(query|mutation|subscription)$/.test(field(v, "function")?.text ?? "")) out.route(by, { path: joinPath(before, key), node: v.parent ?? v, note: handler(argsOf(v)[0]), sign: `${key}: ${/(\w+)$/.exec(field(v, "function")!.text)![1]}`, doc: commentAbove(v.parent ?? v, ["comment"]), group: current });
        }
      };
      inner(bare(first)!, "");
    }
    const rpc = /^(useQuery|useMutation|useSuspenseQuery|useInfiniteQuery|query|mutate|useSubscription|subscribe|fetch|prefetch|invalidate|queryOptions|mutationOptions)$/.test(name) ? /^(?:trpc|api|utils|client|trpcClient)\.([\w$]+(?:\.[\w$]+)*)$/.exec(on) : null;
    if (rpc) out.ask(by, "", `/${rpc[1]!.replaceAll(".", "/")}`, n);
    // Hono: client.api.orders[":id"].$get()
    const hono = /^\$(get|post|put|patch|delete)$/.exec(name);
    if (hono && what) {
      const steps = (field(what, "object")?.text ?? "").replace(/\[\s*["'`]([^"'`]+)["'`]\s*\]/g, ".$1").split(".").slice(1).filter((p) => p !== "index");
      out.ask(by, hono[1]!, `/${steps.map((p) => (p.startsWith(":") ? "{}" : p)).join("/")}`, n);
    }

    // It asks for an address.
    const before = out.uses.length;
    const text = textOf(first);
    if (isAddress(text)) {
      const last_ = root.split(".").at(-1)!;
      const plain = !text.startsWith("@");
      if (VERBS.has(name) && on !== "" && !/^(all|route|use|ws)$/.test(name)) {
        if (plain ? !servers.has(root) || CLIENT.test(root) : clients.has(root) || CLIENT.test(last_)) out.ask(by, name, text, n);
      } else if ((on === "" || /^(window|globalThis|self|this|\$|nuxtApp)$/.test(on.split(".")[0]!) || on === "…") && FETCH.test(name) && !/^use(?!Fetch|LazyFetch|SWR|Api)/.test(name)) out.ask(by, /^useSWR/.test(name) ? (name === "useSWRMutation" ? "" : "GET") : (verbOf(args[1]) ?? ""), text, n);
      else if (plain && FETCH.test(name)) out.ask(by, verbOf(args[1]) ?? "", text, n);
      if (GO.test(name) && (plain || /[A-Z]/.test(text)) && !/^(Array|arr|list|items)$/.test(root)) out.ask(by, "PAGE", text, n);
    } else if (GO.test(name) && first) {
      const b = bare(first);
      if (is(b, "object")) {
        const to = textOf(pairs(b).get("pathname") ?? pairs(b).get("path") ?? pairs(b).get("to"));
        if (isAddress(to)) out.ask(by, "PAGE", to, n);
      } else if (is(b, "array") && textOf(kids(b)[0])?.startsWith("/")) out.ask(by, "PAGE", kids(b).map((k) => (is(k, "string") ? unquoted(k.text) : "{}")).join("/").replace(/\/{2,}/g, "/"), n);
      // React Navigation: navigate("Home")
      else if (is(b, "string") && name !== "redirect" && /^[A-Z]\w+$/.test(unquoted(b.text)) && /navigation|nav$/i.test(root)) out.ask(by, "PAGE", `/${unquoted(b.text)}`, n);
    }
    if (out.uses.slice(before).some((u) => u.how === "asks" && u.on !== "PAGE")) shapes.asks(n, by, name);
    // TanStack Router: createFileRoute("/posts/$id")({ component })
    if (name === "" && is(what, "call_expression") && called(field(what, "function")).name === "createFileRoute") {
      const path = textOf(argsOf(what)[0]);
      const all = is(bare(first), "object") ? pairs(bare(first)!) : new Map<string, Node>();
      if (path !== null) out.route(by, { path: path.split("/").filter((p) => !p.startsWith("_") && !/^\(.*\)$/.test(p)).map((p) => (p === "$" ? "{rest*}" : p.replace(/^\$(.+)/, "{$1}"))).join("/") || "/", node: n, note: pageHandler(all, by), sign: oneLine(what.text), group: PAGE });
    }
    // def routes(app) { … } called with the app
    if (!VERBS.has(name) && name !== "use" && name !== "") for (const a of args) if (is(a, "identifier") && servers.has(a.text) && on !== a.text) out.join(by, a.text, on && on !== "…" ? `${on}.${name}` : name, "", n);
    return false;
  };

  const attributes = (n: Node) => new Map(kids(n).filter((k) => is(k, "jsx_attribute")).map((a): [string, Node | null] => [a.namedChild(0)?.text ?? "", a.namedChild(1)]));
  const valueOf = (n: Node | null | undefined): Node | null => (is(n, "jsx_expression") ? n.namedChild(0) : (n ?? null));

  return {
    call,
    object,
    textOf,
    /** `new WebSocket("/ws")`, `new Request("/x")` */
    made(n: Node, by: number | null, name: string): void {
      const [first, second] = argsOf(n);
      if (/^(WebSocket|EventSource|Request|ReconnectingWebSocket|XMLHttpRequest)$/.test(name) && isAddress(textOf(first))) out.ask(by, name === "Request" ? (verbOf(second) ?? "") : "", textOf(first)!, n);
    },
    /** `const name = value`: its routes hang on that name while it is read. */
    named(name: string, value: Node | null, by: number | null, work: () => void): void {
      if (name !== "" && value) {
        const b = bare(value);
        const root = is(b, "call_expression") ? chainOf(b).root : b;
        const maker = makerOf(root);
        const last = makerOf(b);
        // A router of pages has the same name as one that answers.
        const pages = is(root, "new_expression") && is(bare(argsOf(root)[0]), "object") && /\broutes\b/.test(argsOf(root)[0]!.text.slice(0, 400));
        if ((SERVER_MADE.test(maker) || SERVER_MADE.test(last)) && !pages) {
          servers.add(name);
          const options = root ? argsOf(root).map(bare).find((a) => is(a, "object")) : undefined;
          const prefix = options ? textOf(pairs(options).get("prefix")) : null;
          const base = /\.basePath\(\s*["'`]([^"'`]+)/.exec(value.text.slice(0, 300))?.[1];
          if (prefix ?? base) out.join(by, null, name, (prefix ?? base)!, value);
        } else if (CLIENT_MADE.test(last) || (is(b, "new_expression") && CLIENT_MADE.test(maker))) clients.add(name);
        keep(name, value, by === null);
      }
      const before = current;
      current = name || current;
      work();
      current = before;
    },
    keep,
    /** RTK Query: query: (id) => `orders/${id}` */
    pair(n: Node, by: number | null): void {
      const value = field(n, "value");
      if (!/^query(Fn)?$/.test(field(n, "key")?.text ?? "") || !is(value, "arrow_function")) return;
      const text = textOf(is(field(value, "body"), "statement_block") ? null : field(value, "body"));
      if (text && !text.startsWith("@") && /^[\w/{}?=&.-]+$/.test(text)) out.ask(by, "GET", text.startsWith("/") || text.startsWith("{}/") ? text : `/${text}`, n);
    },
    /** The address of <Route path>. Null = it is none. */
    jsx(n: Node, by: number | null, name: string): void {
      const all = attributes(n);
      const plain = name.split(".").at(-1)!;
      if (plain === "Route" && (all.has("path") || all.has("index"))) {
        const at = textOf(valueOf(all.get("path"))) ?? "";
        const parts = new Map([...all].flatMap(([k, v]): [string, Node][] => (valueOf(v) ? [[k, valueOf(v)!]] : [])));
        out.route(by, { path: at, node: n, sign: oneLine(n.text), note: pageHandler(parts, by), group: PAGE });
      } else if (plain === "Screen" && all.has("name") && all.has("component")) {
        const at = textOf(valueOf(all.get("name")));
        if (at) out.route(by, { path: at, node: n, sign: oneLine(n.text), note: valueOf(all.get("component"))?.text.slice(0, 80) ?? "", group: PAGE });
      } else for (const key of ["href", "to"]) {
        const v = valueOf(all.get(key));
        const text = is(v, "object") ? textOf(pairs(v).get("pathname")) : textOf(v);
        if (isAddress(text) && (!text.startsWith("@") || /[A-Z]/.test(text)) && !/^https?:/.test(text)) out.ask(by, "PAGE", text, n);
      }
      if (name === "form" && isAddress(textOf(valueOf(all.get("action"))))) out.ask(by, "", textOf(valueOf(all.get("action")))!, n);
    },
    /** The part of the address that <Route path="…"> gives to those inside of it. */
    jsxInside(n: Node): string | null {
      const open = kids(n).find((k) => is(k, "jsx_opening_element"));
      if (!open || !/(^|\.)Route$/.test(field(open, "name")?.text ?? "")) return null;
      return textOf(valueOf(attributes(open).get("path"))) ?? "";
    },
    /** Nest, and others with @Controller() and @Get(). */
    prefixesOf(decorators: readonly Node[]): string[] | null {
      for (const d of decorators) {
        const c = d.namedChild(0);
        if (!is(c, "call_expression") || !/^(Controller|JsonController|RestController|Route)$/.test(field(c, "function")?.text ?? "")) continue;
        const first = bare(argsOf(c)[0]);
        const at = is(first, "object") ? bare(pairs(first).get("path")) : first;
        const all = is(at, "array") ? kids(at).map((k) => textOf(k)) : [at ? textOf(at) : ""];
        return all.map((t) => t ?? "");
      }
      return null;
    },
    method(m: Node, by: number, name: string, prefixes: readonly string[], doc: string): void {
      for (let d = m.previousNamedSibling; is(d, "decorator", "comment"); d = d.previousNamedSibling) {
        const c = d.namedChild(0);
        const verb = is(c, "call_expression") ? /^(Get|Post|Put|Patch|Delete|Head|Options|All|Sse)$/.exec(field(c, "function")?.text ?? "")?.[1] : undefined;
        if (!verb || !c) continue;
        const first = bare(argsOf(c)[0]);
        const all = is(first, "array") ? kids(first).map((k) => textOf(k) ?? "") : [textOf(first) ?? ""];
        for (const p of prefixes) for (const a of all) out.route(by, { verb: verb === "All" ? "" : verb === "Sse" ? "GET" : verb, path: joinPath(p, a) || "/", node: m, note: name, sign: oneLine(d.text), doc, group: "#nest" });
      }
    },
  };
}
