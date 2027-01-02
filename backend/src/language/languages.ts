import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import type { CallHelp, CodeSpot, FileChanges, FileHelp, Fix, LanguageMethods, Problem, ProjectProblems, Span, Suggestion } from "../../../shared/language.ts";
import { AppError } from "../lib/errors.ts";
import { realPath } from "../lib/realPath.ts";
import { envProgram } from "../preview/environment.ts";
import { isSecretPath } from "../tools/guards.ts";
import { FolderWatch } from "../workspace/watch.ts";
import { sharedFrom } from "../workspace/packages.ts";
import type { Pythons } from "../workspace/pythons.ts";
import { between, coloursOf, fits, lintProblem, type LspItem, type LspItems, plainWhy, problemOf, spanAt, suggestionOf, wordsOf } from "./answers.ts";
import { type Checked, checkProject } from "./check.ts";
import { indentOf, settingsFrom } from "./editorConfig.ts";
import { fenceProblem, startFenced, type Where } from "./fenced.ts";
import { type LintMessage, Runner } from "./linter.ts";
import { type CodeAction, LanguageServer, type LspDiagnostic, type LspRange, type WorkspaceEdit, changesOf, rangeOf, spanOf } from "./lsp.ts";
import { type Helpers, helpersIn } from "./helpers.ts";
import { type Ox, oxFix, oxText } from "./oxlint.ts";
import { ruffFix, ruffFormat, type RuffFound, ruffProblem, ruffText, spotSpan } from "./ruff.ts";
import { adapter, formatFolder, isNative, isPython, languageOf, lintFolder, oxlintFor, pythonTools, RELOADS, typeScriptFor } from "./tools.ts";

type Result<M extends keyof LanguageMethods> = LanguageMethods[M]["result"];
type At = { line: number; column: number };

const MOST_SERVERS = 4;
const IDLE_MS = 15 * 60_000;
const MOST_OPEN = 60;
const MOST_SUGGESTED = 250;
const MOST_FIXES = 300;
/** Longer files are left to the editor alone. */
const MAX_TEXT = 1_500_000;

interface Entry {
  key: string;
  root: string;
  python: boolean;
  name: string;
  server: LanguageServer;
  used: number;
}
/** What is known about one folder. */
interface World {
  docs: Map<string, string>;
  runner: Runner;
  used: number;
  /** By file, for the quick fixes: what the code rules said, and about which text. */
  lint: Map<string, { text: string; messages: LintMessage[] }>;
  ruff: Map<string, { text: string; found: RuffFound[] }>;
  ox: Map<string, { text: string; found: Problem[] }>;
}

export interface LanguagesDeps {
  /** The chat's folder; throws in plain words when there is none. */
  folderOf(threadId: string): string;
  /** The user's own folder a copy was made from; else the folder itself. */
  ownOf(root: string): string;
  pythons: Pick<Pythons, "pick">;
  dataDir: string;
  tell(): void;
  helpers?: Helpers;
}

/** What makes the editor know the project: names, imports, problems, fixes. Each folder is checked by its own tools. */
export class Languages {
  private readonly deps: LanguagesDeps;
  private readonly helpers: Helpers;
  private readonly servers = new Map<string, Entry>();
  private readonly worlds = new Map<string, World>();
  private readonly fixes = new Map<string, () => Promise<FileChanges>>();
  private readonly offered = new Map<string, { entry: Entry; items: LspItem[]; data: unknown }>();
  private readonly checks = new Map<string, { view: ProjectProblems; stop: AbortController | null }>();
  private n = 0;
  private readonly watch: FolderWatch;
  private readonly timer: NodeJS.Timeout;

  constructor(deps: LanguagesDeps) {
    this.deps = deps;
    this.helpers = deps.helpers ?? helpersIn(deps.dataDir);
    this.watch = new FolderWatch((_, names) => {
      for (const [root, which] of names) this.moved(root, which);
    });
    this.timer = setInterval(() => this.tidy(), 60_000);
    this.timer.unref();
  }

  // ---------- one file ----------

  async text(threadId: string, path: string, text: string): Promise<FileHelp> {
    const root = this.root(threadId);
    const settings = editorSettings(root, path);
    const none: FileHelp = { by: [], knows: false, rules: false, missing: null, indent: indentOf(settings), formatter: null };
    if (isSecretPath(path) || text.length > MAX_TEXT) return none;
    const world = this.world(root);
    world.docs.delete(path);
    world.docs.set(path, text);
    if (world.docs.size > MOST_OPEN) this.shut(root, world.docs.keys().next().value!);
    const stopped = fenceProblem();
    if (stopped !== null) return { ...none, missing: stopped };
    const entry = await this.entry(root, path);
    entry?.server.text(path, languageOf(path)!, text);
    const python = isPython(path);
    const ruff = isPython(path) ? this.ruffFor(root, path) : null;
    const rules = ruff !== null ? "Ruff" : python ? null : lintFolder(root, path) !== null ? "ESLint" : this.oxFor(root, path) !== null ? "Oxlint" : null;
    const prettier = python ? null : formatFolder(root, path);
    return {
      ...none,
      by: [...(entry ? [entry.name] : []), ...(rules === null ? [] : [rules])],
      knows: entry !== null,
      rules: rules !== null,
      missing: entry || languageOf(path) === null ? null : python ? (this.helpers.pyright.isComing() ? "The helper for Python is being fetched. That happens once." : "The helper for Python could not be fetched. Check the internet connection, then open the file again.") : "TypeScript is not installed in this project, so only this file by itself is checked. Install the project's packages to get all of it.",
      formatter: python ? (ruff ? "Ruff" : null) : prettier ? "Prettier" : (entry?.server.canDo("documentFormattingProvider") ?? false) ? "TypeScript" : null,
    };
  }

  close(threadId: string, path: string): void {
    this.shut(this.root(threadId), path);
  }

  async problems(threadId: string, path: string, of: "names" | "rules"): Promise<Result<"language.problems">> {
    const root = this.root(threadId);
    if (isSecretPath(path) || fenceProblem() !== null) return { problems: [], failed: null };
    if (of === "rules") {
      const said = await this.rules(root, path);
      if (said.failed === null) this.renew(root, path, said.problems, ["ESLint", "Ruff", "Oxlint"]);
      return said;
    }
    const entry = await this.ready(root, path);
    if (!entry) return { problems: [], failed: null };
    const problems = (await entry.server.problems(path)).map((d) => problemOf(path, d, entry.python ? "Python" : "TypeScript"));
    this.renew(root, path, problems, ["TypeScript", "Python"]);
    return { problems, failed: null };
  }

  /** What was put right in the editor also goes from the list of the whole project. */
  private renew(root: string, path: string, now: readonly Problem[], from: readonly string[]): void {
    const known = this.checks.get(root);
    if (known?.view.state !== "done") return;
    const rest = known.view.problems.filter((p) => p.path !== path || !from.includes(p.from));
    known.view = { ...known.view, problems: [...rest, ...now.filter((p) => p.level !== "hint")] };
  }

  private async rules(root: string, path: string): Promise<Result<"language.problems">> {
    const world = this.world(root);
    const text = this.textOf(root, path);
    if (text === null) return { problems: [], failed: null };
    try {
      if (isPython(path)) {
        const ruff = this.ruffFor(root, path);
        if (ruff === null) return { problems: [], failed: null };
        const found = await ruffText(this.where(root), ruff, path, text);
        world.ruff.set(path, { text, found });
        return { problems: found.map((f) => ruffProblem(root, f)), failed: null };
      }
      const folder = lintFolder(root, path);
      const ox = folder === null ? this.oxFor(root, path) : null;
      if (ox !== null) {
        const found = (await oxText(this.where(root), ox, path, text)).filter((p) => p.rule !== null || !typeScriptFor(root, path));
        world.ox.set(path, { text, found });
        return { problems: found, failed: null };
      }
      if (folder === null) return { problems: [], failed: null };
      const { messages, links } = await world.runner.ask({ do: "lint", folder, path: join(root, path), text });
      world.lint.set(path, { text, messages });
      // Text it can't read at all: TypeScript says that too, and better.
      return { problems: messages.filter((m) => !(m.fatal && typeScriptFor(root, path))).map((m) => lintProblem(path, m, links)), failed: null };
    } catch (err) {
      return { problems: [], failed: `The code rules could not be checked. ${plainWhy(err)}` };
    }
  }

  async suggest(threadId: string, path: string, at: At, sign: string | null): Promise<Result<"language.suggest">> {
    const entry = await this.ready(this.root(threadId), path);
    if (!entry) return { list: [], all: true };
    const said = await entry.server.ask<LspItems | LspItem[] | null>("textDocument/completion", { ...this.spot(entry, path, at), context: sign === null ? { triggerKind: 1 } : { triggerKind: 2, triggerCharacter: sign } });
    const { items, isIncomplete, itemDefaults } = Array.isArray(said) ? { items: said, isIncomplete: false, itemDefaults: undefined } : (said ?? { items: [], isIncomplete: false, itemDefaults: undefined });
    const line = (this.textOf(entry.root, path) ?? "").split("\n")[at.line - 1] ?? "";
    const typed = (/[\p{L}\p{N}_$]*$/u.exec(line.slice(0, at.column - 1))?.[0] ?? "").toLowerCase();
    const good = items.filter((i) => fits((i.filterText ?? i.label).toLowerCase(), typed)).sort((a, b) => ((a.sortText ?? a.label) < (b.sortText ?? b.label) ? -1 : 1));
    const list = good.slice(0, MOST_SUGGESTED);
    const id = String(++this.n);
    this.offered.set(id, { entry, items: list, data: itemDefaults?.data });
    if (this.offered.size > 6) this.offered.delete(this.offered.keys().next().value!);
    return { list: list.map((i, n): Suggestion => suggestionOf(i, `${id}:${n}`, itemDefaults)), all: list.length === good.length && isIncomplete !== true };
  }

  async more(id: string): Promise<Result<"language.more">> {
    const [of = "", n = ""] = id.split(":");
    const from = this.offered.get(of);
    const item = from?.items[Number(n)];
    if (!from || !item) return { more: "", doc: "", changes: [] };
    const full = await from.entry.server.ask<LspItem>("completionItem/resolve", { data: from.data, ...item });
    return { more: full.detail ?? "", doc: wordsOf(full.documentation), changes: changesOf(full.additionalTextEdits ?? []) };
  }

  async hover(threadId: string, path: string, at: At): Promise<Result<"language.hover">> {
    const entry = await this.ready(this.root(threadId), path);
    const said = entry && (await entry.server.ask<{ contents: unknown; range?: LspRange } | null>("textDocument/hover", this.spot(entry, path, at)));
    return { text: wordsOf(said?.contents), at: said?.range ? spanOf(said.range) : null };
  }

  async places(threadId: string, path: string, at: At, what: "definition" | "references" | "implementation" | "typeDefinition"): Promise<Result<"language.places">> {
    const entry = await this.ready(this.root(threadId), path);
    if (!entry || ((what === "implementation" || what === "typeDefinition") && !entry.server.canDo(`${what}Provider`))) return { places: [] };
    type Place = { uri: string; range: LspRange } | { targetUri: string; targetSelectionRange: LspRange };
    const said = await entry.server.ask<Place | Place[] | null>(`textDocument/${what}`, { ...this.spot(entry, path, at), ...(what === "references" ? { context: { includeDeclaration: true } } : {}) });
    return {
      places: (Array.isArray(said) ? said : said ? [said] : []).map((p): CodeSpot => ("uri" in p ? { path: entry.server.pathOf(p.uri), at: spanOf(p.range) } : { path: entry.server.pathOf(p.targetUri), at: spanOf(p.targetSelectionRange) })),
    };
  }

  async rename(threadId: string, path: string, at: At, name: string): Promise<{ files: FileChanges }> {
    const entry = await this.ready(this.root(threadId), path);
    if (!entry) throw new AppError("conflict", "This name can't be changed everywhere here. Use “Find and replace” in the search instead.");
    try {
      const edit = await entry.server.ask<WorkspaceEdit | null>("textDocument/rename", { ...this.spot(entry, path, at), newName: name }, 40_000);
      return { files: edit ? entry.server.filesOf([edit]) : [] };
    } catch (err) {
      console.error("a name could not be changed", err);
      throw new AppError("conflict", "This can't be renamed. Put the cursor on the name of a variable, a function, a class or a type of this project.");
    }
  }

  async call(threadId: string, path: string, at: At): Promise<{ help: CallHelp | null }> {
    const entry = await this.ready(this.root(threadId), path);
    if (!entry?.server.canDo("signatureHelpProvider")) return { help: null };
    type Said = { activeSignature?: number; activeParameter?: number; signatures: { label: string; documentation?: unknown; activeParameter?: number; parameters?: { label: string | [number, number]; documentation?: unknown }[] }[] };
    const said = await entry.server.ask<Said | null>("textDocument/signatureHelp", this.spot(entry, path, at));
    if (!said || said.signatures.length === 0) return { help: null };
    const active = said.activeSignature ?? 0;
    return { help: { active, part: said.signatures[active]?.activeParameter ?? said.activeParameter ?? 0, ways: said.signatures.map((s) => ({ label: s.label, doc: wordsOf(s.documentation), parts: (s.parameters ?? []).map((p) => ({ label: p.label, doc: wordsOf(p.documentation) })) })) } };
  }

  async colours(threadId: string, path: string): Promise<{ data: number[] }> {
    const entry = await this.ready(this.root(threadId), path);
    const legend = entry?.server.legend();
    if (!entry || !legend) return { data: [] };
    const said = await entry.server.ask<{ data: number[] } | null>("textDocument/semanticTokens/full", { textDocument: { uri: entry.server.uri(path) } });
    return { data: coloursOf(said?.data ?? [], legend) };
  }

  // ---------- putting right ----------

  async fixesAt(threadId: string, path: string, at: Span): Promise<{ fixes: Fix[] }> {
    const root = this.root(threadId);
    const entry = await this.ready(root, path);
    const out: Fix[] = [];
    const offer = (title: string, kind: Fix["kind"], preferred: boolean, run: () => Promise<FileChanges>) => {
      const id = String(++this.n);
      this.fixes.set(id, run);
      if (this.fixes.size > MOST_FIXES) this.fixes.delete(this.fixes.keys().next().value!);
      out.push({ id, title, kind, preferred });
    };
    if (entry) {
      const near = entry.server.known(path).filter((d: LspDiagnostic) => touches(spanOf(d.range), at));
      const said = await entry.server.ask<CodeAction[] | null>("textDocument/codeAction", { textDocument: { uri: entry.server.uri(path) }, range: rangeOf(at), context: { diagnostics: near, triggerKind: 1 } }).catch(() => null);
      for (const a of said ?? []) {
        if (a.disabled || (a.kind ?? "").startsWith("source")) continue;
        offer(a.title, (a.kind ?? "quickfix").startsWith("refactor") ? "refactor" : "quickfix", a.isPreferred === true, () => entry.server.changesBy(a));
      }
    }
    const world = this.world(root);
    const text = this.textOf(root, path) ?? "";
    const lint = world.lint.get(path);
    if (lint?.text === text) {
      for (const m of lint.messages) {
        if (!touches(lintProblem(path, m, {}).at, at)) continue;
        const one = (f: { range: [number, number]; text: string }) => () => Promise.resolve([{ path, changes: [{ at: spanAt(text, ...f.range), text: f.text }] }]);
        if (m.fix) offer(`Fix this: ${m.ruleId ?? "code rule"}`, "quickfix", true, one(m.fix));
        for (const s of m.suggestions ?? []) offer(s.desc, "quickfix", false, one(s.fix));
        if (m.ruleId !== null) offer(`Allow this once: ${m.ruleId}`, "quickfix", false, () => Promise.resolve([{ path, changes: [allowOnce(text, m.line ?? 1, m.ruleId!, /x$/.test(path))] }]));
      }
    }
    const ox = world.ox.get(path);
    if (ox?.text === text) for (const p of ox.found) if (p.rule !== null && touches(p.at, at)) offer(`Allow this once: ${p.rule}`, "quickfix", false, () => Promise.resolve([{ path, changes: [allowOnce(text, p.at[0], p.rule!, /x$/.test(path))] }]));
    const ruff = world.ruff.get(path);
    if (ruff?.text === text) {
      for (const f of ruff.found) {
        if (!touches(spotSpan(f.location, f.end_location), at)) continue;
        if (f.fix) offer(f.fix.message ?? `Fix this: ${f.code ?? "code rule"}`, "quickfix", f.fix.applicability === "safe", () => Promise.resolve([{ path, changes: f.fix!.edits.map((e) => ({ at: spotSpan(e.location, e.end_location), text: e.content })) }]));
        if (f.code !== null) offer(`Allow this once: ${f.code}`, "quickfix", false, () => Promise.resolve([{ path, changes: [allowOncePython(text, f.location.row, f.code!)] }]));
      }
    }
    return { fixes: out };
  }

  async fix(id: string): Promise<{ files: FileChanges }> {
    const run = this.fixes.get(id);
    if (!run) throw new AppError("conflict", "The text changed since then. Open the list of fixes again.");
    return { files: await run() };
  }

  async tidyFile(threadId: string, path: string, what: "format" | "imports" | "missing" | "all"): Promise<{ files: FileChanges }> {
    const root = this.root(threadId);
    const text = this.textOf(root, path);
    if (text === null || isSecretPath(path)) return { files: [] };
    const stopped = fenceProblem();
    if (stopped !== null) throw new AppError("conflict", stopped);
    const as = (now: string | null) => ({ files: now === null || now === text ? [] : [{ path, changes: between(text, now) }] });
    const where = this.where(root);
    try {
      if (isPython(path)) {
        const ruff = this.ruffFor(root, path);
        if (what === "missing") return { files: [] };
        if (ruff === null) throw new AppError("conflict", this.helpers.ruff.isComing() ? "The helper that does this for Python is still being fetched. Try again in a moment." : "The helper that does this for Python could not be fetched. Check the internet connection, then try again.");
        return as(await (what === "format" ? ruffFormat(where, ruff, path, text) : ruffFix(where, ruff, path, text, what === "imports" ? "I,F401" : undefined)));
      }
      if (what === "format") {
        const folder = formatFolder(root, path);
        if (folder !== null) return as((await this.world(root).runner.ask({ do: "format", folder, root, path: join(root, path), text })).text);
        const entry = await this.ready(root, path);
        if (!entry?.server.canDo("documentFormattingProvider")) return { files: [] };
        const indent = indentOf(editorSettings(root, path));
        const edits = await entry.server.ask<Parameters<typeof changesOf>[0] | null>("textDocument/formatting", { textDocument: { uri: entry.server.uri(path) }, options: { tabSize: indent?.size ?? 2, insertSpaces: indent?.spaces ?? !/^\t/m.test(text) } });
        return { files: edits && edits.length > 0 ? [{ path, changes: changesOf(edits) }] : [] };
      }
      if (what === "all") {
        const folder = lintFolder(root, path);
        const ox = folder === null ? this.oxFor(root, path) : null;
        if (ox !== null) return as(await oxFix(where, ox, path, text));
        return folder === null ? { files: [] } : as((await this.world(root).runner.ask({ do: "lintFix", folder, path: join(root, path), text })).text);
      }
      const entry = await this.ready(root, path);
      if (!entry) throw new AppError("conflict", "TypeScript is not installed in this project. Install its packages, then try again.");
      const kind = what === "imports" ? "source.organizeImports" : "source.addMissingImports";
      const said = await entry.server.ask<CodeAction[] | null>("textDocument/codeAction", { textDocument: { uri: entry.server.uri(path) }, range: rangeOf([1, 1, text.split("\n").length, 1]), context: { diagnostics: entry.server.known(path), only: [kind, `${kind}.ts`] } }, 30_000);
      const action = said?.find((a) => a.kind?.startsWith(kind));
      if (!action && what === "missing") return { files: await this.missing(entry, path) };
      return { files: action ? await entry.server.changesBy(action) : [] };
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError("conflict", `Nothing was changed. ${plainWhy(err)}`);
    }
  }

  /** For a TypeScript that adds only one import at a time. */
  private async missing(entry: Entry, path: string): Promise<FileChanges> {
    const names = (await entry.server.problems(path)).filter((d) => /^(2304|2503|2552|2686|2693|18004)$/.test(String(d.code))).slice(0, 40);
    const found = new Map<string, FileChanges[number]["changes"][number]>();
    for (const d of names) {
      const said = await entry.server.ask<CodeAction[] | null>("textDocument/codeAction", { textDocument: { uri: entry.server.uri(path) }, range: d.range, context: { diagnostics: [d], only: ["quickfix"] } });
      const action = said?.find((a) => /^(add|update) import\b/i.test(a.title));
      for (const c of action ? (await entry.server.changesBy(action)).flatMap((f) => f.changes) : []) found.set(JSON.stringify(c), c);
    }
    return found.size === 0 ? [] : [{ path, changes: [...found.values()] }];
  }

  // ---------- the whole project ----------

  project(threadId: string): ProjectProblems {
    return this.checks.get(this.root(threadId))?.view ?? NEVER;
  }

  /** Goes on by itself; `problems` is told when there is more to see. */
  check(threadId: string): void {
    const root = this.root(threadId);
    const stopped = fenceProblem();
    if (stopped !== null) throw new AppError("conflict", stopped);
    const known = this.checks.get(root);
    if (known?.stop) return;
    const stop = new AbortController();
    const now = { view: { ...(known?.view ?? NEVER), state: "running" as const } as ProjectProblems, stop: stop as AbortController | null };
    this.checks.set(root, now);
    this.deps.tell();
    void this.whole(root, null, stop.signal)
      .then((done) => (now.view = { state: "done", at: new Date().toISOString(), old: false, ...done }))
      .catch((err: unknown) => {
        console.error("the project could not be checked", err);
        now.view = { ...now.view, state: "done", at: new Date().toISOString(), old: false, problems: [], more: 0, checkers: [{ name: "The check", folder: "", state: "failed", why: plainWhy(err) }] };
      })
      .finally(() => {
        now.stop = null;
        this.deps.tell();
      });
  }

  /** `files` = only what these reach; null = all. */
  async whole(root: string, files: readonly string[] | null, signal: AbortSignal): Promise<Checked> {
    const real = realPath(root);
    return checkProject({ where: this.where(real), files, pythons: this.deps.pythons, helpers: this.helpers, signal });
  }

  /** The folder is taken away: nothing of ours stays open in it. */
  async leave(folder: string): Promise<void> {
    const root = realPath(folder);
    for (const e of [...this.servers.values()]) if (e.root === root) this.end(e);
    this.worlds.get(root)?.runner.stop();
    this.worlds.delete(root);
    this.checks.get(root)?.stop?.abort();
    this.checks.delete(root);
  }

  stop(): void {
    clearInterval(this.timer);
    this.watch.stop();
    for (const e of this.servers.values()) e.server.stop();
    for (const w of this.worlds.values()) w.runner.stop();
    for (const c of this.checks.values()) c.stop?.abort();
  }

  // ---------- behind it ----------

  private root = (threadId: string): string => realPath(this.deps.folderOf(threadId));

  private where(root: string): Where {
    const own = realPath(this.deps.ownOf(root));
    const picked = this.deps.pythons.pick(root, root);
    const home = "env" in picked && picked.env ? picked.env.home : null;
    const shared = home === null ? null : sharedFrom(home);
    return { root, also: [...new Set([own, ...(home === null ? [] : [realPath(home)]), ...(shared === null ? [] : [realPath(shared)]), join(realPath(this.deps.dataDir), "helpers")])] };
  }

  private world(root: string): World {
    let w = this.worlds.get(root);
    if (!w) this.worlds.set(root, (w = { docs: new Map(), runner: new Runner(() => this.where(root)), used: 0, lint: new Map(), ruff: new Map(), ox: new Map() }));
    w.used = Date.now();
    this.watch.look(root);
    return w;
  }

  /** As it is in the editor; else as it is on the disk. */
  private textOf(root: string, path: string): string | null {
    const open = this.world(root).docs.get(path);
    if (open !== undefined) return open;
    const full = join(root, path);
    try {
      if (path.split("/").includes("..") || relative(root, realPath(full)).startsWith("..") || statSync(full).size > MAX_TEXT) return null;
      return readFileSync(full, "utf8").replaceAll("\r\n", "\n");
    } catch {
      return null;
    }
  }

  /** The server for a file, with the file open in it. */
  private async ready(root: string, path: string): Promise<Entry | null> {
    if (isSecretPath(path) || fenceProblem() !== null) return null;
    const entry = await this.entry(root, path);
    const text = entry && this.textOf(root, path);
    if (!entry || text === null) return null;
    entry.server.text(path, languageOf(path)!, text);
    return entry;
  }

  private spot = (entry: Entry, path: string, at: At) => ({ textDocument: { uri: entry.server.uri(path) }, position: { line: at.line - 1, character: at.column - 1 } });

  private async entry(root: string, path: string): Promise<Entry | null> {
    if (languageOf(path) === null) return null;
    const python = isPython(path);
    const ts = python ? null : typeScriptFor(root, path);
    if (!python && ts === null) return null;
    const key = `${root}\n${python ? "python" : ts!.folder}`;
    const now = () => {
      const known = this.servers.get(key);
      if (!known || known.server.ended) return null;
      known.used = Date.now();
      return known;
    };
    const known = now();
    if (known) return this.begun(known);
    let helper: string | null = null;
    if (python) {
      // The page is told when it has come, and asks again.
      const coming = this.helpers.pyright.here() === null;
      if (coming) void this.helpers.pyright.get().then((got) => got !== null && this.deps.tell());
      helper = this.helpers.pyright.here();
      if (helper === null) return null;
    }
    const where = this.where(root);
    const node = process.execPath;
    const server = python
      ? new LanguageServer({ root, child: startFenced(where, node, [helper!, "--stdio"]), settings: (section) => this.pythonSettings(root, section) })
      : new LanguageServer({ root, child: isNative(ts!) ? startFenced(where, node, [join(ts!.folder, "bin/tsc"), "--lsp", "--stdio"]) : startFenced(where, node, [adapter(), "--stdio"]), settings: scriptSettings, options: { disableAutomaticTypingAcquisition: true, tsserver: { path: join(ts!.folder, "lib/tsserver.js") }, preferences: { includeCompletionsForModuleExports: true, includeCompletionsForImportStatements: true, includeCompletionsWithInsertText: true, includeCompletionsWithSnippetText: true, includePackageJsonAutoImports: "auto", allowIncompleteCompletions: true, providePrefixAndSuffixTextForRename: false } } });
    const entry: Entry = { key, root, python, name: python ? "Python" : `TypeScript ${ts!.version}`, server, used: Date.now() };
    this.servers.set(key, entry);
    for (const old of [...this.servers.values()].sort((a, b) => a.used - b.used).slice(0, Math.max(0, this.servers.size - MOST_SERVERS))) this.end(old);
    return this.begun(entry);
  }

  private async begun(entry: Entry): Promise<Entry | null> {
    try {
      await entry.server.ready;
      return entry;
    } catch (err) {
      console.error(`${entry.name} did not start as a helper of the editor`, err);
      this.end(entry);
      return null;
    }
  }

  /** The project's own; else the app's, which is fetched now if it is not there yet. */
  private ruffFor = (root: string, path: string): string | null => pythonTools(this.deps.pythons, root, dirname(join(root, path))).ruff ?? this.fetched("ruff");
  private oxFor(root: string, path: string): Ox | null {
    const ox = oxlintFor(root, path);
    const program = ox && (ox.own ?? this.fetched("oxlint"));
    return program ? { program, config: ox.config } : null;
  }
  private fetched(which: "ruff" | "oxlint"): string | null {
    const helper = this.helpers[which];
    const here = helper.here();
    // The page is told when it has come, and asks again.
    if (here === null && !helper.isComing()) void helper.get().then((got) => got !== null && this.deps.tell());
    return here;
  }

  private pythonSettings(root: string, section: string): unknown {
    const tools = pythonTools(this.deps.pythons, root, root);
    const analysis = { ...(tools.strict ? {} : { typeCheckingMode: "off" }), diagnosticMode: "openFilesOnly", autoSearchPaths: true, useLibraryCodeForTypes: true, autoImportCompletions: true };
    const all = { analysis, ...(tools.home === null ? {} : { pythonPath: envProgram(tools.home, "python") }) };
    return section === "python" ? all : section === "python.analysis" ? analysis : section === "pyright" ? {} : null;
  }

  private end(entry: Entry): void {
    if (this.servers.get(entry.key) === entry) this.servers.delete(entry.key);
    entry.server.stop();
  }

  private shut(root: string, path: string): void {
    const w = this.worlds.get(root);
    w?.docs.delete(path);
    w?.lint.delete(path);
    w?.ruff.delete(path);
    w?.ox.delete(path);
    for (const e of this.servers.values()) if (e.root === root) e.server.close(path);
  }

  private moved(root: string, names: ReadonlySet<string> | null): void {
    const own = [...this.servers.values()].filter((e) => e.root === root);
    if (names === null || [...names].some((n) => RELOADS.test(n))) {
      this.worlds.get(root)?.runner.stop();
      if (names === null || [...names].some((n) => /lock|requirements|pyproject/.test(n))) for (const e of own) this.end(e);
    }
    const check = this.checks.get(root);
    if (check && (names === null || [...names].some((n) => languageOf(n) !== null))) check.view = { ...check.view, old: true };
    if (names !== null) {
      const files = [...names].map((path) => {
        const at = statSync(join(root, path), { throwIfNoEntry: false });
        return { path, how: at === undefined ? (3 as const) : Date.now() - at.birthtimeMs < 5000 ? (1 as const) : (2 as const) };
      });
      for (const e of own) if (!e.server.ended) e.server.changed(files);
    }
    this.deps.tell();
  }

  private tidy(): void {
    const old = Date.now() - IDLE_MS;
    for (const e of [...this.servers.values()]) if (e.used < old || !existsSync(e.root)) this.end(e);
    for (const [root, w] of this.worlds) if (w.used < old) w.runner.stop();
  }
}

/** A new name goes everywhere, not only into this file as another name for it. */
const scriptSettings = (section: string): unknown => {
  const preferences = { useAliasesForRenames: false, preferTypeOnlyAutoImports: false };
  return section === "typescript" || section === "javascript" || section === "js/ts" ? { preferences } : section.endsWith(".preferences") ? preferences : null;
};

const NEVER: ProjectProblems = { state: "never", at: null, old: false, problems: [], more: 0, checkers: [] };

function editorSettings(root: string, path: string): Record<string, string> {
  const files: { text: string; path: string }[] = [];
  for (let at = dirname(path); ; at = dirname(at)) {
    const file = join(root, at, ".editorconfig");
    if (existsSync(file)) files.push({ text: readFileSync(file, "utf8"), path: relative(at, path) });
    if (at === "." || at === "/") break;
  }
  return settingsFrom(files);
}

const touches = (a: Span, b: Span): boolean => (a[0] < b[2] || (a[0] === b[2] && a[1] <= b[3])) && (a[2] > b[0] || (a[2] === b[0] && a[3] >= b[1]));

/** In between tags a comment is written another way. */
export function allowOnce(text: string, line: number, rule: string, tags: boolean): { at: Span; text: string } {
  const lines = text.split("\n");
  const own = lines[line - 1] ?? "";
  const indent = /^\s*/.exec(own)![0];
  const before = lines.slice(0, line - 1).reverse().find((l) => l.trim() !== "")?.trim() ?? "";
  const inTags = tags && own.trim().startsWith("<") && /(>|\})$/.test(before) && !/=>$/.test(before);
  return { at: [line, 1, line, 1], text: inTags ? `${indent}{/* eslint-disable-next-line ${rule} */}\n` : `${indent}// eslint-disable-next-line ${rule}\n` };
}
export function allowOncePython(text: string, line: number, rule: string): { at: Span; text: string } {
  const own = text.split("\n")[line - 1] ?? "";
  const known = /#\s*noqa:\s*[A-Z0-9, ]*[A-Z0-9]/.exec(own);
  const column = (known ? known.index + known[0].length : own.trimEnd().length) + 1;
  return { at: [line, column, line, known ? column : own.length + 1], text: known ? `, ${rule}` : `  # noqa: ${rule}` };
}
