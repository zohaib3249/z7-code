// What data looks like: the fields of a class, of what an API takes and of what it gives back. Said as short as it goes,
// as agents pay for every letter: "id,total:num,items[]{sku,qty:num}". A field without a type is a text, or not known.

export interface Field {
  n: string;
  /** "num", "bool", "date", "any", "file", or a few allowed texts: "open|closed". */
  t?: string;
  /** May be left out. */
  o?: true;
  /** r = only given back, w = only taken. */
  only?: "r" | "w";
  s?: Shape;
}
export interface Shape {
  f?: Field[];
  many?: true;
  /** A class or type by its name, as it is written there. */
  of?: string;
  /** What stands in its brackets: Page<Order> */
  arg?: Shape;
  /** What this function gives back. */
  call?: string;
  /** …and what it was handed that gives a part of it: self._row, OrderSerializer. */
  hand?: string;
  /** Several put together. */
  with?: Shape[];
  /** More than the text says. */
  more?: true;
  /** Django: the fields of this model, all or these, or all but these. */
  model?: string;
  pick?: string[] | "*";
  /** Those another class picks: Base.Meta.fields */
  pickOf?: string;
  drop?: string[];
}
/**
 * has = the fields of a class. takes, query, gives = of a function that answers, or gives back. args = what it is handed by its
 * framework. back = the type it says it gives back. serializer = Django's way to say both.
 * sends, params, wants = of a call that asks for an address.
 */
export type Way = "has" | "takes" | "query" | "gives" | "args" | "back" | "serializer" | "sends" | "params" | "wants";
export interface ReadShape {
  /** Where it stands, by its place in the list. */
  by: number | null;
  way: Way;
  line: number;
  shape: Shape;
}

const TEXT = /^(str|string|text|char|varchar|uuid|UUID|String|Str|EmailStr|AnyUrl|HttpUrl|UUID4|Uuid|Guid|slug|&str|NSString|bytes|CharSequence|Cow)$/;
const NUM = /^(int|integer|float|double|number|decimal|Decimal|bigint|long|short|byte|Int\d*|UInt\d*|Integer|Float|Double|Long|Short|Byte|BigDecimal|BigInteger|BigInt|Number|[iuf]\d+|[iu]size|u?int\d+|float\d+|num)$/;
const DATE = /^(date|datetime|time|timedelta|Date|DateTime|DateTimeOffset|DateOnly|TimeOnly|Instant|LocalDate|LocalDateTime|OffsetDateTime|ZonedDateTime|NaiveDate|NaiveDateTime|time\.Time|datetime\.\w+)$/;
const ANY = /^(any|Any|object|Object|unknown|dict|Dict|Mapping|Map|HashMap|BTreeMap|Dictionary|Record|JsonNode|JsonElement|JSON|Json|Value|serde_json::Value|typing\.Any|interface\{\}|dynamic|Prisma\.JsonValue)$/;
const FILE = /^(File|UploadFile|Blob|MultipartFile|IFormFile|Buffer|Express\.Multer\.File)$/;
const NOTHING = /^(None|null|undefined|void|Void|never|\(\)|Unit|NoneType|NoContent)$/;
/** What stands around the thing itself. */
const AROUND = /^(Optional|Option|Annotated|Mapped|Promise|Awaited|Readonly|Required|Partial|DeepPartial|NonNullable|ResponseEntity|HttpResponse|ActionResult|IActionResult|Task|ValueTask|Mono|Uni|CompletableFuture|Future|Json|web::Json|Form|Query|Path|Ok|Result|ClassVar|Final|Arc|Box|Rc|Ref|Observable|Response|ApiResponse|JSONResponse|Awaitable|Coroutine|NextResponse|Type|type|Created|Results|TypedResponse)$/;
const LIST = /^(list|List|Sequence|Iterable|IEnumerable|ICollection|IList|IReadOnlyList|Set|set|frozenset|tuple|Tuple|Array|ReadonlyArray|Vec|VecDeque|HashSet|Collection|Flux|Stream|QuerySet|Queryset|ArrayList|MutableList|conlist|Slice|Seq)$/;

export type Typed = Pick<Field, "t" | "o" | "s">;
/** Cuts at the top level: "a, b<c, d>" → a | b<c, d> */
export function parts(text: string, at: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  let said = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (said !== "") {
      if (c === said) said = "";
    } else if (c === '"' || c === "'" || c === "`") said = c;
    else if ("([{<".includes(c)) depth++;
    else if (")]}".includes(c) || (c === ">" && text[i - 1] !== "=" && text[i - 1] !== "-")) depth--;
    else if (c === at && depth === 0) {
      out.push(text.slice(from, i));
      from = i + 1;
    }
  }
  return [...out, text.slice(from)].map((p) => p.trim()).filter((p) => p !== "");
}

/** Of a type, in any of the languages. */
export function ofType(text: string, deep = 0): Typed {
  let type = text.trim().replace(/^:\s*/, "").replace(/^["']([\w.[\] |]+)["']$/, "$1").replace(/^(&'?\w*\s*(mut )?|\*|out |final |readonly |const |var )+/, "").trim();
  if (type === "" || deep > 6) return {};
  let o: Typed = {};
  if (/\?$/.test(type)) [type, o] = [type.slice(0, -1), { o: true }];
  const either = parts(type, "|");
  const real = either.filter((p) => !NOTHING.test(p));
  if (real.length < either.length) o = { o: true };
  if (real.length === 0) return {};
  if (real.length > 1 && real.every((p) => /^["'].*["']$/.test(p))) return { ...o, t: real.length > 8 ? undefined : real.map((p) => p.slice(1, -1)).join("|") };
  type = real[0]!;
  const infer = /^(?:z|v|t|yup)\.(?:infer|input|output|InferOutput|Static|InferType)<\s*typeof\s+([\w$.]+)\s*>$/.exec(type)?.[1];
  if (infer) return { ...o, s: { of: infer } };
  if (type.endsWith("[]") || type.startsWith("[]") || /^\[[^\]]+\]$/.test(type)) return { ...o, s: many(ofType(type.endsWith("[]") ? type.slice(0, -2).replace(/^\((.*)\)$/, "$1") : type.startsWith("[]") ? type.slice(2) : type.slice(1, -1), deep + 1)) };
  const cut = /^([\w$.:]+)\s*[<[](.*)[>\]]$/s.exec(type);
  if (cut) {
    const [, name = "", inside = ""] = cut;
    const last = name.split(/\.|::/).at(-1)!;
    const args = parts(inside, ",");
    if (last === "Literal" || last === "Enum") return { ...o, t: args.length > 8 ? undefined : args.map((a) => a.replace(/^["']|["']$/g, "")).join("|") };
    if (last === "Union") return { ...ofType(args.join(" | "), deep + 1), ...o };
    if (/^(Pick|Omit)$/.test(last) && args.length === 2) {
      const names = [...args[1]!.matchAll(/["']([\w$-]+)["']/g)].map((m) => m[1]!);
      return { ...o, s: { ...(ofType(args[0]!, deep + 1).s ?? {}), ...(last === "Pick" ? { pick: names } : { drop: names }) } };
    }
    if (AROUND.test(last) || AROUND.test(name)) {
      const inner = ofType(args[0] ?? "", deep + 1);
      return /^(Optional|Option)$/.test(last) ? { ...inner, o: true } : { ...inner, ...o };
    }
    if (LIST.test(last)) return { ...o, s: many(ofType(args[0] ?? "", deep + 1)) };
    if (ANY.test(last)) return { ...o, t: "any" };
    if (/^[A-Z]/.test(last)) {
      const arg = ofType(args[0] ?? "", deep + 1).s;
      return { ...o, s: { of: name.replaceAll("::", "."), ...(arg ? { arg } : {}) } };
    }
    return o;
  }
  if (TEXT.test(type) || /^["'`]/.test(type)) return o;
  if (NUM.test(type) || /^\d/.test(type)) return { ...o, t: "num" };
  if (/^(bool|boolean|Boolean|Bool|true|false)$/.test(type)) return { ...o, t: "bool" };
  if (DATE.test(type)) return { ...o, t: "date" };
  if (FILE.test(type)) return { ...o, t: "file" };
  if (ANY.test(type) || LIST.test(type)) return { ...o, t: "any" };
  if (AROUND.test(type)) return o;
  return /^[\w$.:]+$/.test(type) && /(^|[.:])_?[A-Z]\w*$/.test(type) ? { ...o, s: { of: type.replaceAll("::", ".") } } : o;
}
/** A list of it. */
export const many = (one: Typed): Shape => (one.s && !one.s.many ? { ...one.s, many: true } : { many: true, ...(one.t ? { f: [{ n: "", t: one.t }] } : {}) });

/** "brandLogo", "brand_logo" and "brand-logo" are the same field. */
export const plainName = (name: string): string => name.replace(/[_\-\s]/g, "").toLowerCase();

const MOST_SAID = 60;
/** With everything looked up already. `given` = no "?" for what may be left out: it is about what comes back. */
export function fieldsText(all: readonly Field[], { given = false, most = MOST_SAID }: { given?: boolean; most?: number } = {}): string {
  const one = (f: Field): string => {
    const mark = !given && f.o ? "?" : "";
    const s = f.s;
    if (!s) return `${f.n}${mark}${f.t ? `:${f.t}` : ""}`;
    const inner = s.f ?? [];
    const plain = inner.length === 1 && inner[0]!.n === "" ? `:${inner[0]!.t}` : inner.length > 0 ? `{${fieldsText(inner, { given, most })}}` : s.of ? `:${s.of}` : "";
    return `${f.n}${mark}${s.many ? "[]" : ""}${plain}`;
  };
  return `${all.slice(0, most).map(one).join(",")}${all.length > most ? `,+${all.length - most}` : ""}`;
}
export function shapeText(s: Shape, options: { given?: boolean; most?: number } = {}): string {
  const text = fieldsText(s.f ?? [], options);
  return `${s.many ? "[]" : ""}${s.many ? `{${text}}` : text}${s.more ? `${text ? "," : ""}…` : ""}`;
}
/** One field each, the last one that says more wins. */
export function merged(all: readonly Field[]): Field[] {
  const out = new Map<string, Field>();
  for (const f of all) {
    const old = out.get(f.n);
    out.set(f.n, old && !f.t && !f.s ? { ...old, ...(old.o && f.o ? {} : { o: undefined }), ...(f.only ? { only: f.only } : {}) } : f);
  }
  return [...out.values()];
}
