// What stands in `${{ … }}` in a workflow, as GitHub reads it: docs.github.com/actions/reference/evaluate-expressions-in-workflows-and-actions

export type Value = null | boolean | number | string | Value[] | { [key: string]: Value };
type Fn = (...args: Value[]) => Value;
export interface Scope {
  contexts: Record<string, Value>;
  /** `success()`, `hashFiles()` and others that depend on where it stands. */
  functions?: Record<string, Fn>;
}

export class ExprError extends Error {}

type Token = { t: "op" | "name"; v: string } | { t: "value"; v: Value };
const TOKEN = /\s*(?:(\d+(?:\.\d+)?(?:e[+-]?\d+)?|0x[\da-f]+)|'((?:[^']|'')*)'|(&&|\|\||[=!<>]=|[()[\],.!<>*])|([a-z_][\w-]*))/iy;

function tokens(text: string): Token[] {
  const out: Token[] = [];
  TOKEN.lastIndex = 0;
  for (let at = 0; text.slice(at).trim() !== ""; at = TOKEN.lastIndex) {
    TOKEN.lastIndex = at;
    // A sign belongs to the number behind it: there is no minus to count with.
    const minus = /^\s*-(?=\d)/.exec(text.slice(at))?.[0].length ?? 0;
    TOKEN.lastIndex = at + minus;
    const m = TOKEN.exec(text);
    if (!m) throw new ExprError(`“${text.trim()}” can’t be read at “${text.slice(at).trim().slice(0, 20)}”.`);
    const [, number, quoted, op, name] = m;
    if (number !== undefined) out.push({ t: "value", v: Number(number) * (minus ? -1 : 1) });
    else if (quoted !== undefined) out.push({ t: "value", v: quoted.replaceAll("''", "'") });
    else if (op !== undefined) out.push({ t: "op", v: op });
    else if (/^(true|false|null)$/i.test(name!)) out.push({ t: "value", v: name!.toLowerCase() === "null" ? null : name!.toLowerCase() === "true" });
    else out.push({ t: "name", v: name! });
  }
  return out;
}

export const truthy = (v: Value) => !(v === null || v === false || v === 0 || v === "" || Number.isNaN(v));
export const isMap = (v: Value | undefined): v is { [key: string]: Value } => typeof v === "object" && v !== null && !Array.isArray(v);

/** As text, the way GitHub puts it into a command. */
export function asText(v: Value | undefined): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "object") return Array.isArray(v) ? "Array" : "Object";
  return String(v);
}
function asNumber(v: Value): number {
  if (v === null || v === false) return 0;
  if (v === true) return 1;
  if (typeof v === "number") return v;
  return typeof v === "string" ? (v.trim() === "" ? 0 : Number(v)) : NaN;
}
function same(a: Value, b: Value): boolean {
  if (typeof a === "string" && typeof b === "string") return a.toLowerCase() === b.toLowerCase();
  if (typeof a === "object" && typeof b === "object") return a === b;
  return asNumber(a) === asNumber(b);
}
const less = (a: Value, b: Value) => (typeof a === "string" && typeof b === "string" ? a.toLowerCase() < b.toLowerCase() : asNumber(a) < asNumber(b));

/** Names are the same in capitals and without. */
export function member(of: Value | undefined, key: Value): Value {
  if (Array.isArray(of)) return of[asNumber(key)] ?? null;
  if (!isMap(of)) return null;
  const name = asText(key);
  if (Object.hasOwn(of, name)) return of[name]!;
  const found = Object.keys(of).find((k) => k.toLowerCase() === name.toLowerCase());
  return found === undefined ? null : of[found]!;
}

const lower = (v: Value) => asText(v).toLowerCase();
const FUNCTIONS: Record<string, Fn> = {
  contains: (all = null, one = null) => (Array.isArray(all) ? all.some((x) => same(x, one)) : lower(all).includes(lower(one))),
  startswith: (a = null, b = null) => lower(a).startsWith(lower(b)),
  endswith: (a = null, b = null) => lower(a).endsWith(lower(b)),
  format: (text = null, ...rest) => asText(text).replace(/\{\{|\}\}|\{(\d+)\}/g, (all, n: string | undefined) => (n === undefined ? all[0]! : asText(rest[Number(n)]))),
  join: (all = null, by = ",") => (Array.isArray(all) ? all.map(asText).join(asText(by)) : asText(all)),
  tojson: (v = null) => JSON.stringify(v, null, 2),
  fromjson: (v = null) => {
    try {
      return JSON.parse(asText(v)) as Value;
    } catch {
      throw new ExprError(`fromJSON() was given something that is no JSON: “${asText(v).slice(0, 60)}”.`);
    }
  },
};

/** One expression, without the `${{ }}` around it. */
export function evaluate(text: string, scope: Scope): Value {
  const all = tokens(text);
  let i = 0;
  const is = (op: string) => all[i]?.t === "op" && all[i]!.v === op;
  const take = (op: string) => is(op) && ((i += 1), true);
  const need = (op: string) => {
    if (!take(op)) throw new ExprError(`“${text.trim()}” can’t be read: “${op}” is missing.`);
  };
  // `&&` and `||` give one of their sides, so `a && 'x' || 'y'` works as an if.
  const or = (): Value => {
    let a = and();
    while (take("||")) {
      const b = and();
      a = truthy(a) ? a : b;
    }
    return a;
  };
  const and = (): Value => {
    let a = equal();
    while (take("&&")) {
      const b = equal();
      a = truthy(a) ? b : a;
    }
    return a;
  };
  const equal = (): Value => {
    let a = compare();
    for (;;) {
      if (take("==")) a = same(a, compare());
      else if (take("!=")) a = !same(a, compare());
      else return a;
    }
  };
  const compare = (): Value => {
    let a = not();
    for (;;) {
      if (take("<=")) {
        const b = not();
        a = less(a, b) || same(a, b);
      } else if (take(">=")) {
        const b = not();
        a = less(b, a) || same(a, b);
      } else if (take("<")) a = less(a, not());
      else if (take(">")) a = less(not(), a);
      else return a;
    }
  };
  const not = (): Value => (take("!") ? !truthy(not()) : one());
  const one = (): Value => {
    const now = all[i];
    if (now === undefined) throw new ExprError(`“${text.trim()}” ends too early.`);
    i += 1;
    if (now.t === "value") return now.v;
    if (now.t === "op") {
      if (now.v !== "(") throw new ExprError(`“${text.trim()}” can’t be read at “${now.v}”.`);
      const inside = or();
      need(")");
      return after(inside);
    }
    if (take("(")) {
      const args: Value[] = [];
      while (!is(")")) {
        args.push(or());
        if (!take(",")) break;
      }
      need(")");
      const name = now.v.toLowerCase();
      const fn = Object.entries(scope.functions ?? {}).find(([k]) => k.toLowerCase() === name)?.[1] ?? FUNCTIONS[name];
      if (!fn) throw new ExprError(`There is no function ${now.v}().`);
      return after(fn(...args));
    }
    return after(member(scope.contexts, now.v));
  };
  const after = (from: Value): Value => {
    let v = from;
    /** Behind `.*` everything is asked of each one. */
    let each = false;
    const get = (key: Value) => (v = each && Array.isArray(v) ? v.map((x) => member(x, key)).filter((x) => x !== null) : member(v, key));
    for (;;) {
      if (take(".")) {
        if (take("*")) {
          v = Array.isArray(v) ? v : isMap(v) ? Object.values(v) : [];
          each = true;
          continue;
        }
        const name = all[i];
        if (name?.t !== "name") throw new ExprError(`“${text.trim()}” can’t be read behind a dot.`);
        i += 1;
        get(name.v);
      } else if (take("[")) {
        if (take("*")) {
          v = Array.isArray(v) ? v : isMap(v) ? Object.values(v) : [];
          each = true;
        } else get(or());
        need("]");
      } else return v;
    }
  };
  const value = or();
  if (i < all.length) throw new ExprError(`“${text.trim()}” can’t be read at its end.`);
  return value;
}

/** A closing bracket inside quotes does not end it. */
const INSIDE = /\$\{\{((?:[^'}]|'(?:[^']|'')*'|\}(?!\}))*)\}\}/g;

/** A text with expressions in it. One that is nothing else keeps its kind: a list stays a list. */
export function filled(v: Value | undefined, scope: Scope): Value {
  if (typeof v === "string") {
    const whole = new RegExp(`^\\s*${INSIDE.source}\\s*$`).exec(v);
    return whole ? evaluate(whole[1]!, scope) : v.replace(INSIDE, (_, inside: string) => asText(evaluate(inside, scope)));
  }
  if (Array.isArray(v)) return v.map((x) => filled(x, scope));
  if (isMap(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [asText(filled(k, scope)), filled(x, scope)]));
  return v ?? null;
}
export const filledText = (v: Value | undefined, scope: Scope): string => asText(filled(v, scope));

/** An `if:`. Unless it asks how things went itself, it only counts while everything went well. */
export function holds(given: Value | undefined, scope: Scope): boolean {
  if (given === undefined || given === null || given === "") return truthy(evaluate("success()", scope));
  if (typeof given !== "string") return truthy(given) && truthy(evaluate("success()", scope));
  const whole = new RegExp(`^\\s*${INSIDE.source}\\s*$`).exec(given);
  const text = whole ? whole[1]! : given.replace(INSIDE, (_, inside: string) => `(${inside})`);
  const asks = /\b(success|failure|always|cancelled)\s*\(/i.test(text);
  return (asks || truthy(evaluate("success()", scope))) && truthy(evaluate(text, scope));
}
