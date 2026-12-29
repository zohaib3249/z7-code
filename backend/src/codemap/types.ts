export type Lang = "python" | "javascript" | "typescript" | "tsx" | "dart" | "go";
export type SymbolKind = "class" | "interface" | "type" | "enum" | "function" | "method" | "component" | "hook" | "widget" | "constant" | "route";
/** "names" = passed on or named as a type, not called. */
export type UseKind = "calls" | "shows" | "extends" | "names";

export interface ReadSymbol {
  name: string;
  kind: SymbolKind;
  /** The one it stands in, by its place in the list. */
  parent: number | null;
  line: number;
  end: number;
  /** Its head, on one line. */
  sign: string;
  doc: string;
  /** Others may use it. */
  open: boolean;
  /** Of its text: another one = it was changed. */
  sum: string;
  /** Decorators, and for a route who answers it. */
  note: string;
}
export interface ReadUse {
  /** Where it stands, by its place in the list. Null = at the top of the file. */
  by: number | null;
  name: string;
  how: UseKind;
  line: number;
  /** What stands before the dot. */
  on: string;
}
export interface ReadImport {
  /** "=" = this file itself: what it hands out as "default". */
  from: string;
  /** "*" = all of it. */
  name: string;
  as: string;
  line: number;
  /** It is handed on under this name. */
  out: boolean;
}
export interface ReadFile {
  lines: number;
  doc: string;
  symbols: ReadSymbol[];
  uses: ReadUse[];
  imports: ReadImport[];
}

const LANGS: Record<string, Lang> = { py: "python", pyi: "python", js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript", ts: "typescript", mts: "typescript", cts: "typescript", tsx: "tsx", dart: "dart", go: "go" };
export const langOf = (path: string): Lang | null => LANGS[path.slice(path.lastIndexOf(".") + 1).toLowerCase()] ?? null;

/** Fetched or made by tools, also where somebody put it into git. */
const MADE = /(^|\/)(node_modules|bower_components|site-packages|__pycache__|\.?venv|virtualenv|\.tox|\.next|\.nuxt|\.svelte-kit|\.dart_tool|\.pub-cache|\.gradle|Pods|\.git|\.yarn|\.cortex|graphify-out|\.mypy_cache|\.pytest_cache|\.ruff_cache|htmlcov|coverage)\//;
const MADE_FILE = /(\.min\.[cm]?js|\.bundle\.js|\.chunk\.js|-min\.js|\.g\.dart|\.freezed\.dart|\.gr\.dart|\.mocks\.dart|\.pb(\.\w+)?\.(dart|go)|_pb2(_grpc)?\.pyi?|\.generated\.\w+|\.pnp\.[cm]?js)$/;
export const isOwnCode = (path: string): boolean => langOf(path) !== null && !MADE.test(path) && !MADE_FILE.test(path);
export const isTestFile = (path: string): boolean => /(^|\/)(tests?|__tests__|integration_test|e2e)\/|(^|\/)(test_[^/]+|conftest)\.py$|_test\.(py|go|dart)$|\.(test|spec)\.[cm]?[jt]sx?$/.test(path);
