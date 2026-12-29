import type { Checkpoint, Item, Run, ToolPayload } from "../../../shared/protocol.ts";

type CheckpointFile = Checkpoint["files"][number];

// The lines under a finished job: what was tested, what was not, and where to look first. Only what the steps show is
// said: a result that can't be seen for certain is called that, never "passed".

export type CheckKind = "tests" | "types" | "lint" | "build";
/** `none` = it ran and found no tests. */
export type CheckResult = "passed" | "failed" | "unclear" | "none";
export interface Check {
  kind: CheckKind;
  result: CheckResult;
  /** As it was typed. */
  command: string;
}
export interface JobCard {
  checks: Check[];
  /** What was not tested, in the user's words. */
  missing: string[];
  first: { path: string; why: string }[];
}

const LOOKS = ["mcp__user__look", "mcp__user__use_page"];
const UI_FILE = /\.(tsx|jsx|vue|svelte|astro|css|scss|sass|less|html?)$/i;
const TEST_FILE = /(^|\/)(tests?|__tests__|__snapshots__|e2e|specs?)\/|[._](test|spec)\.\w+$|(^|\/)(test_[^/]*|conftest)\.py$/i;
const WORDS_ONLY = /\.(mdx?|txt|rst|png|jpe?g|gif|svg|webp|ico|pdf)$|(^|\/)(LICENSE|\.gitignore)$/i;
const LOCK_FILE = /(^|\/)([\w-]+\.lock|package-lock\.json|pnpm-lock\.yaml|go\.sum|bun\.lockb?|uv\.lock)$/i;

const KINDS: readonly [CheckKind, RegExp][] = [
  ["tests", /^(?:(?:npm|pnpm|yarn|bun|deno) (?:run )?(?:test|e2e)(?:[:.-][\w:.-]+)?|pytest|unittest|(?:manage\.py|go|cargo|swift|dotnet|make|just|mvn|gradle|gradlew|rake) (?:test|check)|vitest|jest|mocha|ava|playwright test|cypress|rspec|phpunit|tox|nox|ctest)(?:\s|$)/],
  ["types", /^(?:(?:npm|pnpm|yarn|bun) (?:run )?(?:typecheck|type-check|types|check-types|tsc)(?:[:.-][\w:.-]+)?|tsc|vue-tsc|mypy|pyright|cargo check|go vet)(?:\s|$)/],
  ["lint", /^(?:(?:npm|pnpm|yarn|bun) (?:run )?lint(?:[:.-][\w:.-]+)?|eslint|ruff check|biome (?:check|lint|ci)|oxlint|flake8|golangci-lint|cargo clippy|stylelint)(?:\s|$)/],
  ["build", /^(?:(?:npm|pnpm|yarn|bun) (?:run )?build(?:[:.-][\w:.-]+)?|(?:go|cargo|swift|dotnet|vite|next|make|gradle|gradlew|docker) build)(?:\s|$)/],
];
/** Options that have a word after them. */
const WITH_WORD = new Set(["-C", "--dir", "--filter", "-F", "--prefix", "--cwd", "-p", "--project", "-w", "--workspace", "-c", "--config", "-k", "-n"]);

interface Part {
  words: string[];
  text: string;
  /** What stands behind it. */
  then: "&&" | "||" | ";" | "|" | "&" | "";
}

/** The commands of a line. Not a whole shell: what it can't read becomes a command that is no check. */
function partsOf(line: string): Part[] {
  // What is written into a file is no command.
  const text = line.replace(/<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n\s*\2(?=\n|$)/g, "$3").replace(/\\\n/g, " ");
  const out: Part[] = [];
  let words: string[] = [];
  let word: string | null = null;
  let from = 0;
  const endWord = () => {
    if (word !== null) words.push(word);
    word = null;
  };
  const end = (to: number, then: Part["then"], skip: number) => {
    endWord();
    if (words.length > 0) out.push({ words, text: text.slice(from, to).trim(), then });
    words = [];
    from = to + skip;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === "'" || c === '"') {
      const close = text.indexOf(c, i + 1);
      const to = close === -1 ? text.length : close;
      word = (word ?? "") + text.slice(i + 1, to);
      i = to;
    } else if (c === "\\") word = (word ?? "") + (text[++i] ?? "");
    else if (c === "#" && word === null) {
      const to = text.indexOf("\n", i);
      i = (to === -1 ? text.length : to) - 1;
    } else if (c === "\n" || c === ";") end(i, ";", 1);
    else if (c === "&" && (text[i - 1] === ">" || text[i + 1] === ">")) word = (word ?? "") + c;
    else if (c === "&" || c === "|") {
      const two = text[i + 1] === c;
      end(i, two ? (c === "&" ? "&&" : "||") : c, two ? 2 : 1);
      if (two) i++;
    } else if (/[\s(){}]/.test(c)) endWord();
    else word = (word ?? "") + c;
  }
  end(text.length, "", 0);
  return out;
}

/** Without what only says how it is started, and without options. */
function plainWords(words: readonly string[]): string[] {
  let w = [...words];
  const starts = (...first: string[]) => first.every((f, i) => w[i] === f);
  for (let before = -1; before !== w.length; ) {
    before = w.length;
    while (/^\w+=/.test(w[0] ?? "") || ["time", "env", "command", "exec"].includes(w[0] ?? "")) w.shift();
    if (starts("npx") || starts("bunx")) w = w.slice(1);
    else if (starts("pnpm", "exec") || starts("pnpm", "dlx") || starts("npm", "exec") || starts("uv", "run") || starts("poetry", "run") || starts("pipenv", "run") || starts("bundle", "exec")) w = w.slice(2);
    else if (/^python[\d.]*$/.test(w[0] ?? "")) w = w.slice(1);
    while (w[0]?.startsWith("-")) w.shift();
  }
  const out: string[] = [];
  for (let i = 0; i < w.length; i++) {
    if (WITH_WORD.has(w[i]!)) i++;
    else if (/^\d*>|^&>|^</.test(w[i]!)) i += /[>&<]$/.test(w[i]!) ? 1 : 0;
    else if (!w[i]!.startsWith("-")) out.push(i === 0 ? w[i]!.split("/").at(-1)! : w[i]!);
  }
  return out[1] === "run" ? [out[0]!, ...out.slice(2)] : out;
}

function kindOf(words: readonly string[], plain: readonly string[]): CheckKind | null {
  if (words.some((w) => w === "--help" || w === "--version" || w === "--watch")) return null;
  if (words.includes("node") && words.includes("--test")) return "tests";
  const text = plain.join(" ");
  return KINDS.find(([, is]) => is.test(text))?.[0] ?? null;
}

const BAD = [/\b[1-9]\d* (?:tests? |suites? |specs? )?(?:failed|failing|failures?|errors?)\b/i, /^\W*fail:? [1-9]/im, /\bFAILED\b/, /^\s*FAIL\b/m, /\berror TS\d+/, /\bnpm ERR!|ELIFECYCLE/];
const GOOD = [/\b[1-9]\d* (?:tests? )?(?:passed|passing)\b/i, /^\W*pass:? [1-9]/im, /^OK\b/m, /test result: ok/, /^ok\s+\S+\s+[\d(]/m, /All checks passed/i, /no issues found/i, /\bfound 0 errors/i];
const EMPTY = [/\bno tests? (?:found|ran|to run|files? found)/i, /\bcollected 0 items/i, /^\W*tests:? 0\b/im];

const read = (output: string): CheckResult | null => (BAD.some((r) => r.test(output)) ? "failed" : EMPTY.some((r) => r.test(output)) && !GOOD.some((r) => r.test(output)) ? "none" : GOOD.some((r) => r.test(output)) ? "passed" : null);

interface Found extends Check {
  dir: string | null;
  plain: string[];
  /** Only some of the tests, by name. */
  only: string;
}

function checksIn(item: Item): Found[] {
  const { input = {}, output = null } = (item.payload ?? {}) as Partial<ToolPayload>;
  if (typeof input.command !== "string") return [];
  const parts = partsOf(input.command);
  let dir: string | null = null;
  const found: (Found & { sure: boolean })[] = [];
  parts.forEach((p, i) => {
    if (p.words[0] === "cd") dir = p.words[1] ?? null;
    const plain = plainWords(p.words);
    const kind = kindOf(p.words, plain);
    if (kind === null) return;
    const at = p.words.findIndex((w) => ["-C", "--dir", "--filter", "-F", "--prefix", "--cwd"].includes(w));
    // Only when everything behind it runs because it went well does the line as a whole say how it went.
    const sure = parts.slice(i).every((q, n, rest) => q.then === "&&" || n === rest.length - 1) && parts.at(-1)!.then !== "&";
    found.push({ kind, only: p.words.flatMap((w, n) => (/^(-k|-t|-g|--grep|--testNamePattern|--test-name-pattern|--run|-run)(=|$)/.test(w) ? [w, p.words[n + 1] ?? ""] : [])).join(" "), plain, dir: at === -1 ? dir : (p.words[at + 1] ?? dir), command: p.text.replace(/\s*\d?>\s*(?:&\d|\/dev\/null)/g, "").trim(), result: "unclear", sure });
  });
  const said = output === null ? null : read(output);
  // Claude's own tool fails when the command does. Of others only the text is known.
  const known = (item.payload as ToolPayload).tool === "Bash";
  return found.map(({ sure, ...f }): Found => {
    if (input.run_in_background === true) return { ...f, result: "unclear" };
    // Of several, a line of output does not say which one it is about.
    const own = found.length === 1 ? said : null;
    if (!sure) return { ...f, result: own ?? "unclear" };
    if (own === "none") return { ...f, result: own };
    if (item.status === "failed") return { ...f, result: found.length === 1 ? "failed" : "unclear" };
    if (item.status !== "completed") return { ...f, result: "unclear" };
    return { ...f, result: known ? "passed" : (own ?? "passed") };
  });
}

/** The later one ran at least as much as the earlier one. */
const covers = (later: Found, earlier: Found) => later.kind === earlier.kind && (later.only === "" || later.only === earlier.only) && (later.dir === earlier.dir || later.dir === null || earlier.dir === null) && later.plain.every((w, i) => w === earlier.plain[i]);

const WHY: readonly [RegExp, string][] = [
  [/(^|\/)migrations?\/|(^|\/)schema\.\w+$|\.sql$/i, "changes the database"],
  [/(^|[/._-])(auth|oauth|login|sign-?in|passwords?|permissions?|credentials?|secrets?|jwt)([/._-]|$)/i, "decides who gets in"],
  [/(^|[/._-])(payments?|billing|invoices?|prices?|pricing|checkout|payouts?)([/._-]|$)/i, "is about money"],
  [/(^|\/)(Dockerfile[^/]*|docker-compose[^/]*|\.gitlab-ci\.yml|Jenkinsfile)$|(^|\/)\.github\/workflows\/|(^|\/)(k8s|helm|terraform|deploy)\/|\.tf$/i, "changes how it is built or deployed"],
  [/(^|\/)(package\.json|pyproject\.toml|requirements[^/]*\.txt|go\.mod|Cargo\.toml|Gemfile|pom\.xml|build\.gradle(\.kts)?)$/i, "changes what it depends on"],
];

function lookFirst(files: readonly CheckpointFile[]): JobCard["first"] {
  if (files.length < 2) return [];
  const code = files.filter((f) => !TEST_FILE.test(f.path) && !LOCK_FILE.test(f.path) && !WORDS_ONLY.test(f.path));
  const out = WHY.flatMap(([is, why]) => code.filter((f) => is.test(f.path)).map(({ path }) => ({ path, why })));
  const most = [...code].sort((a, b) => b.additions + b.deletions - a.additions - a.deletions)[0];
  if (most && code.length > 1) out.push({ path: most.path, why: "has the most changes" });
  return out.filter((f, i) => out.findIndex((o) => o.path === f.path) === i).slice(0, 2);
}

/** `items` = the steps of the job, also those of its helpers, in order. Null = there is nothing to say: only words or pictures changed. */
export function jobCard(items: readonly Item[], files: readonly CheckpointFile[]): JobCard | null {
  const code = files.filter((f) => !WORDS_ONLY.test(f.path) && !LOCK_FILE.test(f.path));
  if (code.length === 0) return null;
  let checks: Found[] = [];
  let looked = false;
  let since = new Set<string>();
  for (const i of items) {
    if (i.type === "command") {
      const found = checksIn(i);
      for (const f of found) {
        // Once it ran again, the time before is over.
        checks = checks.filter((c) => !covers(f, c) && !(c.kind === f.kind && c.result !== "failed" && f.result === "passed"));
        checks.push(f);
      }
      if (found.some((f) => f.kind === "tests" && f.result !== "none")) since = new Set();
    } else if (i.type === "file_change" && i.status === "completed") {
      const { input = {} } = (i.payload ?? {}) as Partial<ToolPayload>;
      const path = input.file_path ?? input.notebook_path;
      if (typeof path === "string" && code.some((f) => path === f.path || path.endsWith(`/${f.path}`))) since.add(path);
    } else if (i.type === "tool_call" && i.status === "completed" && (i.payload as Partial<ToolPayload> | null)?.tool !== undefined && LOOKS.includes((i.payload as Partial<ToolPayload>).tool!)) looked = true;
  }
  const missing: string[] = [];
  if (!checks.some((c) => c.kind === "tests" && c.result !== "none")) missing.push(checks.some((c) => c.kind === "tests") ? "No test was found to run" : "No tests were run");
  else if (since.size > 0) missing.push(since.size === 1 ? `${[...since][0]!.split("/").at(-1)} changed after the last test` : `${since.size} files changed after the last test`);
  if (!looked && code.some((f) => UI_FILE.test(f.path) && !TEST_FILE.test(f.path))) missing.push("Nobody looked at the page");
  const order: CheckKind[] = ["tests", "types", "lint", "build"];
  return {
    checks: checks.filter((c) => c.result !== "none").map(({ kind, result, command }) => ({ kind, result, command })).sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind)),
    missing,
    first: lookFirst(files),
  };
}

const GOES_ON: readonly Run["source"][] = ["auto", "restart_continue", "limit_resume"];
/** The answers of one job: the user's message, and what went on from it by itself. */
export function jobOf(runs: readonly Run[], run: Run): Run[] {
  const all = runs.filter((r) => r.status !== "queued");
  let from = all.indexOf(run);
  let to = from;
  while (from > 0 && GOES_ON.includes(all[from]!.source)) from--;
  while (to + 1 < all.length && GOES_ON.includes(all[to + 1]!.source)) to++;
  return all.slice(from, to + 1);
}
