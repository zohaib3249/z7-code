import { hash } from "node:crypto";
import type { Node } from "web-tree-sitter";
import { askedPath, joinPath, plainPath } from "./paths.ts";
import type { Shape, Way } from "./shape.ts";
import type { ReadFile, ReadSymbol, SymbolKind, UseKind } from "./types.ts";

// What every reader of a language writes into, and what they share.

const LONGEST_SIGN = 260;
export const LONGEST_DOC = 600;
const MOST_USES = 20_000;
const MOST_SHAPES = 5_000;

export interface New {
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
  /** Of a route: what it hangs on. */
  group?: string;
}

export class Out implements ReadFile {
  readonly symbols: ReadSymbol[] = [];
  readonly uses: ReadFile["uses"] = [];
  readonly imports: ReadFile["imports"] = [];
  readonly lines = 0;
  doc = "";
  fileDoc = "";
  readonly text: string;
  readonly joins: ReadFile["joins"] = [];
  readonly texts: ReadFile["texts"] = [];
  readonly shapes: ReadFile["shapes"] = [];
  readonly reads: ReadFile["reads"] = [];
  /** Addresses that hold for what is read right now: a group in a group. */
  readonly within: string[] = [];
  /** What kind of thing a name is, for each one it is written in; "" = the whole file. */
  private readonly kinds = new Map<string, Map<string, string>>();
  private readonly seen = new Set<string>();

  constructor(text: string) {
    this.text = text;
  }

  add(parent: number | null, { name, kind, node, body, head = node, end = node, doc = "", open = true, note = "", sign, group = "" }: New): number {
    const from = head.startIndex;
    const to = body ? body.startIndex : head.endIndex;
    this.symbols.push({ name, kind, parent, line: node.startPosition.row + 1, end: end.endPosition.row + 1, sign: cut(sign ?? oneLine(this.text.slice(from, Math.min(to, from + 2_000))).replace(/\s*(=>|[{:=])$/, ""), LONGEST_SIGN), doc: cut(doc, LONGEST_DOC), open, sum: hash("md5", this.text.slice(node.startIndex, end.endIndex), "hex").slice(0, 12), note: cut(note, LONGEST_SIGN), group });
    return this.symbols.length - 1;
  }

  use(by: number | null, how: UseKind, name: string, at: Node, on = ""): void {
    const line = at.startPosition.row + 1;
    const key = `${by}:${how}:${name}:${on}:${line}`;
    if (name === "" || this.seen.has(key) || this.uses.length >= MOST_USES) return;
    this.seen.add(key);
    this.uses.push({ by, how, name, line, on: cut(on, 80) });
  }

  shape(by: number | null, way: Way, shape: Shape, at: Node): void {
    if (this.shapes.length < MOST_SHAPES) this.shapes.push({ by, way, line: at.startPosition.row + 1, shape });
  }

  /** An address this code answers. `verb` "" = any, or a page. */
  route(by: number | null, { verb = "", path, group = "", ...rest }: Omit<New, "name" | "kind"> & { verb?: string; path: string }): number {
    const at = plainPath(joinPath(...this.within, path)) || "/";
    return this.add(by, { ...rest, name: verb === "" ? at : `${verb.toUpperCase()} ${at}`, kind: "route", group });
  }

  inside(path: string, work: () => void): void {
    this.within.push(path);
    try {
      work();
    } finally {
      this.within.pop();
    }
  }

  /** What hangs on `name` answers under `prefix` of `into`. Null = `name` itself says it of all that hangs on it. */
  join(by: number | null, into: string | null, name: string, prefix: string, at: Node): void {
    if (name !== "" && name !== into) this.joins.push({ by, into, name, prefix: plainPath(joinPath(...this.within, prefix)), line: at.startPosition.row + 1 });
  }

  /** It calls an address: of this repo, maybe. `text` has {} where something is put in; "@NAME.KEY" is looked up. */
  ask(by: number | null, verb: string, text: string, at: Node): void {
    const path = text.startsWith("@") ? text : askedPath(text);
    if (path !== null) this.use(by, "asks", path, at, verb.toUpperCase());
  }

  /** `name` is a `type`, in all that stands in `by`. */
  typed(by: number | null, name: string, type: string): void {
    const plain = /^[\w.]+$/.exec(type.replace(/^(Optional|Option|Arc|Rc|Box|Lazy|Annotated|Required|Final|Mutex|RwLock|&|\*|\?|const |mut |dyn )+[<[(]?/g, "").replace(/[<[(|?,\])>].*$/s, "").trim())?.[0];
    if (!plain || name === "" || !/^(\w+\.)*_?[A-Z]/.test(plain)) return;
    const key = by === null ? "" : String(by);
    let all = this.kinds.get(key);
    if (!all) this.kinds.set(key, (all = new Map()));
    all.set(name, plain);
  }

  /** this.orders.find() where orders is an Orders: it is called on ":Orders". */
  withKinds(): void {
    if (this.kinds.size === 0) return;
    for (const u of this.uses) {
      if (u.on === "" || u.how === "asks") continue;
      const steps = u.on.split(".");
      const own = /^(this|self|cls|\$this)$/.test(steps[0]!);
      const name = steps[own ? 1 : 0];
      if (!name || steps.length > (own ? 2 : 1)) continue;
      for (let at = u.by; ; at = this.symbols[at]!.parent) {
        const kind = this.kinds.get(at === null ? "" : String(at))?.get(name);
        if (kind) u.on = `:${kind}`;
        if (kind || at === null) break;
      }
    }
  }

  /** What a function was given is not the one of the same name elsewhere. */
  withoutOwnNames(): void {
    const given = this.symbols.map((s) => (/^(class|constant|route)$/.test(s.kind) ? new Set<string>() : givenTo(s.sign)));
    const isGiven = (by: number | null, name: string): boolean => {
      for (let at = by; at !== null; at = this.symbols[at]!.parent) if (given[at]!.has(name)) return true;
      return false;
    };
    const kept = this.uses.filter((u) => u.on !== "" || u.how === "extends" || u.how === "asks" || !isGiven(u.by, u.name));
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

export const cut = (text: string, most: number) => (text.length > most ? `${text.slice(0, most - 1)}…` : text);
export const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
export const kids = (node: Node): Node[] => node.namedChildren.filter((n): n is Node => n !== null);
export const field = (node: Node, name: string) => node.childForFieldName(name);
/** So a "no" doesn't mean that there is no node. */
export type Found = Node & { readonly found: true };
export const is = (node: Node | null | undefined, ...types: string[]): node is Found => node !== null && node !== undefined && types.includes(node.type);
export const unquoted = (text: string) => text.replace(/^[a-zA-Z]{0,2}("""|'''|["'`])/, "").replace(/("""|'''|["'`])$/, "");
export const isRoute = (text: string) => /^\/[^\s]*$/.test(text) && text.length < 200;
export const VERBS = new Set(["get", "post", "put", "patch", "delete", "options", "head", "all", "websocket", "api_route", "route", "ws"]);

/** The comment right above, without its signs. */
export function commentAbove(node: Node, types: readonly string[]): string {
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
export const plainComment = (text: string) =>
  text
    .split("\n")
    .map((l) => l.replace(/^\s*(\/\*\*?|\*\/|\/\/\/?|\*(?!\*)|#+)\s?/, "").replace(/\s*\*\/\s*$/, "").trim())
    // A line drawn over a part of the file, with or without its title, is about no single thing in it.
    .filter((l) => l !== "" && !/^([─━═=\-*_#~]{2,}|[─━═=\-]{2,}.*[─━═=\-]{2,})$/.test(l) && !/^(eslint|prettier|@ts-|noqa|type: ignore|biome|istanbul|ignore_for_file|go:)/.test(l))
    .join("\n")
    .trim();

