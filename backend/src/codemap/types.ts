import type { ReadShape } from "./shape.ts";

export type Lang = "python" | "javascript" | "typescript" | "tsx" | "dart" | "go" | "vue" | "svelte" | "astro" | More;
export type More = "rust" | "csharp" | "java" | "kotlin" | "php" | "ruby" | "swift" | "scala" | "c" | "cpp";
/** Languages where a name is found all over the program, not only in what a file imports; those that see each other are one. */
export const FAMILY: Partial<Record<Lang, string>> = { rust: "rust", csharp: "csharp", java: "jvm", kotlin: "jvm", scala: "jvm", php: "php", ruby: "ruby", swift: "swift", c: "c", cpp: "c" } satisfies Record<More, string>;
export type SymbolKind = "class" | "interface" | "type" | "enum" | "function" | "method" | "component" | "hook" | "widget" | "constant" | "route";
/** "names" = passed on or named as a type, not called. "asks" = over the network, or a page it leads to: `name` is the address, `on` the verb. */
export type UseKind = "calls" | "shows" | "extends" | "names" | "asks";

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
  /** Of a route: the router it hangs on, "" for none. */
  group: string;
}
/** Routers hang on each other, often from file to file: app.use("/users", users). */
export interface ReadJoin {
  /** Where it stands, by its place in the list. */
  by: number | null;
  /** The one it hangs on. Null = `name` says it of itself: APIRouter(prefix="/users"). */
  into: string | null;
  /** A name of this file, or "from:" and a file or module. */
  name: string;
  prefix: string;
  line: number;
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
  joins: ReadJoin[];
  /** Addresses that are kept under a name: USERS.ONE → /users/{} */
  texts: { key: string; text: string }[];
  /** What it takes and gives, and the fields of its classes. */
  shapes: ReadShape[];
  /** The names of fields it reads, by where. */
  reads: { by: number | null; names: string[] }[];
}

const LANGS: Record<string, Lang> = { py: "python", pyi: "python", js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript", ts: "typescript", mts: "typescript", cts: "typescript", tsx: "tsx", dart: "dart", go: "go", pyw: "python", ipynb: "python", vue: "vue", svelte: "svelte", astro: "astro", rs: "rust", cs: "csharp", java: "java", kt: "kotlin", kts: "kotlin", php: "php", rb: "ruby", rake: "ruby", swift: "swift", scala: "scala", c: "c", h: "cpp", cc: "cpp", cpp: "cpp", cxx: "cpp", hpp: "cpp", hh: "cpp", hxx: "cpp" };
export const langOf = (path: string): Lang | null => LANGS[path.slice(path.lastIndexOf(".") + 1).toLowerCase()] ?? null;

/** Fetched or made by tools, also where somebody put it into git. */
const MADE = /(^|\/)(node_modules|bower_components|site-packages|__pycache__|\.?venv|virtualenv|\.tox|\.next|\.nuxt|\.svelte-kit|\.dart_tool|\.pub-cache|\.gradle|Pods|\.git|\.yarn|\.cortex|graphify-out|\.ipynb_checkpoints|\.nx|\.turbo|\.angular|\.output|\.build|DerivedData|\.mypy_cache|\.pytest_cache|\.ruff_cache|htmlcov|coverage)\//;
const MADE_FILE = /(\.min\.[cm]?js|\.bundle\.js|\.chunk\.js|-min\.js|\.g\.dart|\.freezed\.dart|\.gr\.dart|\.mocks\.dart|\.pb(\.\w+)?\.(dart|go)|_pb2(_grpc)?\.pyi?|\.generated\.\w+|\.Designer\.cs|\.g(\.i)?\.cs|\.blade\.php|\.pnp\.[cm]?js)$/;
export const isOwnCode = (path: string): boolean => langOf(path) !== null && !MADE.test(path) && !MADE_FILE.test(path);
/** Of its path, and not only what is in it: these files are named after what they are. */
export const isNamedByFile = (lang: Lang): boolean => lang === "vue" || lang === "svelte" || lang === "astro";
export const isTestFile = (path: string): boolean => /(^|\/)(tests?|__tests__|integration_test|e2e)\/|(^|\/)(test_[^/]+|conftest)\.py$|_test\.(py|go|dart)$|\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)(spec|androidTest)\/|_(test|spec)\.rb$|(Tests?|Spec|IT)\.(java|kt|cs|php|swift|scala)$/.test(path);
