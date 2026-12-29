import type { Lang } from "./types.ts";
import type { Out } from "./core.ts";
import { type Field, ofType, parts, type Shape } from "./shape.ts";

// Languages that say the type of everything: Java, Kotlin, Scala, C#, Rust, Go, Swift, Dart. What an API takes and gives stands in the
// head of the function that answers, and the fields stand in the class. So this only looks at the text of what was found.

const FIELD: Partial<Record<Lang, RegExp>> = {
  java: /^\s*(?:@\w+(?:\([^)]*\))?\s*)*(?:private|protected|public)?\s*(?:final\s+)?([\w.]+(?:<[^;=()]*>)?(?:\[\])?\??)\s+(\w+)\s*(?:=[^;]*)?;/gm,
  csharp: /^\s*(?:\[[^\]]*\]\s*)*(?:public|internal)\s+(?:required\s+|virtual\s+|override\s+)*([\w.]+(?:<[^;={}()]*>)?(?:\[\])?\??)\s+(\w+)\s*\{\s*get/gm,
  rust: /^\s*(?:pub(?:\([^)]*\))?\s+)?(\w+)\s*:\s*([^,\n]+?),?\s*(?:\/\/.*)?$/gm,
  go: /^\s*(\w+)\s+([\w.*[\]{}]+)(?:\s+`([^`]*)`)?\s*(?:\/\/.*)?$/gm,
  swift: /^\s*(?:public\s+|private\s+)?(?:let|var)\s+(\w+)\s*:\s*([\w.<>[\], ?]+?)\s*(?:=.*)?$/gm,
  dart: /^\s*(?:late\s+)?(?:final\s+)?([\w.]+(?:<[^;=()]*>)?\??)\s+(\w+)\s*(?:=[^;]*)?;/gm,
};
const NAME_FIRST = new Set<Lang>(["rust", "go", "swift"]);
const lower = (name: string) => name.slice(0, 1).toLowerCase() + name.slice(1);
/** The text between the first bracket and the one that closes it. */
const inBrackets = (text: string, from = text.indexOf("(")): string => {
  let depth = 0;
  for (let i = from; i >= 0 && i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")" && --depth === 0) return text.slice(from + 1, i);
  }
  return "";
};

export function typedShapes(out: Out, lang: Lang): void {
  const re = FIELD[lang];
  const heads = /^(kotlin|scala)$/.test(lang);
  if (!re && !heads) return;
  const lines = out.text.split("\n");
  out.symbols.forEach((s, me) => {
    const text = () => lines.slice(s.line - 1, s.end).join("\n");
    const put = (way: "has" | "takes" | "query" | "back" | "gives", shape: Shape | undefined) => shape && (shape.f?.length || shape.of) && out.shapes.push({ by: me, way, line: s.line, shape });
    if (s.kind === "class" || s.kind === "interface") {
      const whole = text();
      const f: Field[] = [];
      // record NewOrder(String sku, int qty), data class NewOrder(val sku: String)
      const head = heads || /\brecord\b/.test(whole.slice(0, whole.indexOf("{") === -1 ? undefined : whole.indexOf("{"))) ? inBrackets(whole) : "";
      for (const p of parts(head, ",")) {
        const plain = p.replace(/@[\w.:]+(\([^)]*\))?\s*|\[[^\]]*\]\s*|\b(override|private|public|val|var|final)\s+/g, "").trim();
        const m = heads ? /^(\w+)\s*:\s*([^=]+?)\s*(=.*)?$/s.exec(plain) : /^(.+?)\s+(\w+)\s*(=.*)?$/s.exec(plain);
        if (m) f.push({ n: lower(heads ? m[1]! : m[2]!), ...ofType(heads ? m[2]! : m[1]!), ...(m[3] ? { o: true } : {}) });
      }
      if (re) {
        // Not what stands in a method.
        let depth = 0;
        const top = lines.slice(s.line - 1, s.end).filter((l) => {
          const at = depth;
          depth += (l.match(/[{]/g)?.length ?? 0) - (l.match(/[}]/g)?.length ?? 0);
          return at === 1;
        });
        for (const m of top.join("\n").matchAll(re)) {
          const [type, name] = NAME_FIRST.has(lang) ? [m[2]!, m[1]!] : [m[1]!, m[2]!];
          if (/^(return|package|import|static|class|func|fn|type|final|else|throw|new|get|set)$/.test(type) || (lang === "java" && /\bstatic\b/.test(m[0]))) continue;
          const tag = lang === "go" ? /(?:json|form|uri|query):"([\w-]+)?([^"]*)"/.exec(m[3] ?? "") : null;
          if (tag?.[1] === "-" || (lang === "go" && !/^[A-Z]/.test(name))) continue;
          f.push({ n: tag?.[1] ?? (lang === "csharp" ? lower(name) : name), ...ofType(type.replace(/^\*/, "")), ...(tag?.[2]?.includes("omitempty") ? { o: true } : {}) });
        }
      }
      if (f.length > 0) put("has", { f });
      return;
    }
    if (s.kind !== "function" && s.kind !== "method" && s.kind !== "route") return;
    if (lang === "go") {
      const body = text();
      if (!/\b(c|ctx|r|w|e)\b/.test(body.slice(0, 300)) || !/Bind|Decode|JSON|Query|Parser/.test(body)) return;
      const typeNamed = (name: string) => new RegExp(`\\bvar\\s+${name}\\s+([\\w.\\[\\]*]+)|\\b${name}\\s*:?=\\s*&?((?:\\[\\])?[\\w.]+)\\{|\\b${name}\\s*:?=\\s*new\\(([\\w.]+)\\)`).exec(body)?.slice(1).find(Boolean);
      for (const m of body.matchAll(/\.(?:ShouldBind\w*|Bind\w*|BodyParser|QueryParser|Decode)\(\s*&?(\w+)/g)) {
        const type = typeNamed(m[1]!);
        if (type) put(/Query/.test(m[0]) ? "query" : "takes", ofType(type.replace("*", "")).s);
      }
      const query = [...body.matchAll(/\.(?:Query|DefaultQuery|QueryParam|FormValue)\(\s*"([\w-]+)"|Query\(\)\.Get\(\s*"([\w-]+)"/g)].map((m) => ({ n: (m[1] ?? m[2])!, o: true as const }));
      if (query.length > 0) put("query", { f: query });
      for (const m of body.matchAll(/\.(?:JSON|IndentedJSON|Encode)\(\s*(?:(http\.\w+|\d+)\s*,\s*)?(.+)\)/g)) {
        if (/^[45]|Bad|NotFound|Unauth|Forbid|Internal|Conflict|Unproc/.test(m[1]?.replace("http.Status", "") ?? "")) continue;
        const said = m[2]!.trim();
        const keys = /^(?:gin\.H|fiber\.Map|echo\.Map|map\[string\](?:any|interface\{\}|string))\{/.test(said) ? [...said.matchAll(/"([\w-]+)"\s*:/g)].map((k) => ({ n: k[1]! })) : [];
        const type = keys.length > 0 ? undefined : (/^&?([\w.[\]]+)\{/.exec(said)?.[1] ?? typeNamed(said));
        put("gives", keys.length > 0 ? { f: keys } : type ? ofType(type).s : undefined);
      }
      return;
    }
    // Only what a framework calls.
    if (s.kind !== "route" && !/Mapping\b|\bHttp(Get|Post|Put|Patch|Delete)|@(GET|POST|PUT|PATCH|DELETE|Path)\b|#\[(\w+::)?(get|post|put|patch|delete|route)|\bMap(Get|Post)/.test(s.note) && lang !== "rust") return;
    const head = text().split(/\{\s*$|\)\s*=>|\n\s*\{/m)[0] ?? "";
    const at = lang === "rust" ? head.indexOf("(", Math.max(0, head.search(/\bfn\s/))) : head.indexOf(`${s.name}(`) === -1 ? head.lastIndexOf("(") : head.indexOf(`${s.name}(`) + s.name.length;
    const query: Field[] = [];
    for (const p of parts(inBrackets(head, at), ",")) {
      if (lang === "rust") {
        const m = /(?:web::)?\b(Json|Form|Query)<([\w:<>]+)>/.exec(p);
        if (m) put(m[1] === "Query" ? "query" : "takes", ofType(m[2]!).s);
        continue;
      }
      const plain = p.replace(/@[\w.:]+(\([^)]*\))?\s*|\[[^\]]*\]\s*|\b(final|val|var|this)\s+/g, "").trim();
      const m = heads ? /^(\w+)\s*:\s*([^=]+)/.exec(plain) : /^(.+?)\s+(\w+)\s*(=.*)?$/s.exec(plain);
      if (!m) continue;
      const [name, type] = heads ? [m[1]!, m[2]!.trim()] : [m[2]!, m[1]!];
      const t = ofType(type);
      if (/@(RequestParam|QueryParam|QueryValue)|FromQuery/.test(p)) t.s?.of && !t.s.many ? put("query", t.s) : query.push({ n: /@\w+\(\s*(?:value\s*=\s*|name\s*=\s*)?"([\w-]+)"/.exec(p)?.[1] ?? name, ...t, ...(/required\s*=\s*false|defaultValue/.test(p) || m[3] ? { o: true } : {}) });
      else if (/@(RequestBody|Body|Valid|ModelAttribute)|From(Body|Form)/.test(p) || (lang === "csharp" && t.s?.of && !/^(I[A-Z]|CancellationToken|Http)|Service$|Context$|Repository$/.test(t.s.of) && !/\[From/.test(p))) put("takes", t.s);
    }
    if (query.length > 0) put("query", { f: query });
    const type = lang === "rust" ? /->\s*(.+?)\s*$/s.exec(head)?.[1] : heads ? /\)\s*:\s*([\w.<>, ?]+)\s*=?\s*$/s.exec(head)?.[1] : /([\w.]+(?:<[\w.<>, ?[\]]*>)?(?:\[\])?)\s*$/.exec(head.slice(0, Math.max(0, head.indexOf(`${s.name}(`))))?.[1];
    const back = type ? ofType(type.replace(/^\(\s*StatusCode\s*,\s*(.+)\)$/, "$1").replace(/^impl .*/, "")).s : undefined;
    if (back?.of && !/^(I?ActionResult|IResult|ResponseEntity|HttpResponse|Response|Redirect\w*|StatusCode|IntoResponse|ModelAndView)$/.test(back.of)) put("back", back);
  });
}
