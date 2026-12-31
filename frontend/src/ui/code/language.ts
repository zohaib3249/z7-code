import { useEffect, useState } from "react";
import { COLOURED, type CodeSpot, type FileChanges, type FileHelp, type Problem, type Span } from "../../../../shared/language.ts";
import type { Desk } from "../../logic/desk.ts";
import { plainError } from "../../logic/errors.ts";
import { asTokens, fromTokens, guessKinds, tagKinds, together } from "../../logic/guess.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { monaco, uriOf } from "./monaco.ts";

// Between the editor and the project's own tools, which run on the server: names, imports, problems, fixes. Where the
// project has none, the editor's own small knowledge of single files stays.

const TYPED_MS = 180;
/** Asking about code rules starts programs, so it waits for a pause. */
const RULES_MS = 450;
const FULL = ["typescript", "javascript", "python"];

/** What one open text needs to be asked about. */
interface Here {
  client: WsClient;
  desk: Desk;
  threadId: string;
  path: string;
  model: monaco.editor.ITextModel;
  help: FileHelp | null;
  /** The version of the text the server has. */
  sent: number;
  sending: Promise<unknown> | null;
  say: (words: string, bad?: boolean) => void;
  found: { names: Problem[]; rules: Problem[] };
  tell: () => void;
}
const all = new Map<string, Here>();
const hereOf = (model: monaco.editor.ITextModel): Here | undefined => all.get(model.uri.toString());
const spanOf = (r: monaco.IRange): Span => [r.startLineNumber, r.startColumn, r.endLineNumber, r.endColumn];
const rangeOf = (s: Span): monaco.IRange => ({ startLineNumber: s[0], startColumn: s[1], endLineNumber: s[2], endColumn: s[3] });
const which = (h: Here) => ({ threadId: h.threadId, path: h.path });

/** The server has the text as it is now. */
async function sync(h: Here): Promise<void> {
  while (h.sending) await h.sending;
  const version = h.model.getVersionId();
  if (h.model.isDisposed() || h.sent === version) return;
  const asking = h.client.request("language.text", { ...which(h), text: h.model.getValue() }).then((help) => {
    h.sent = version;
    const was = h.help;
    h.help = help;
    if (JSON.stringify(was) !== JSON.stringify(help)) h.tell();
  });
  h.sending = asking.catch(() => {}).finally(() => (h.sending = null));
  await asking;
}

/** Null = nobody can answer that here. Whatever goes wrong is only not shown. */
async function asked<T>(model: monaco.editor.ITextModel, ask: (h: Here) => Promise<T>, token?: monaco.CancellationToken): Promise<T | null> {
  const h = hereOf(model);
  if (!h || h.help?.knows === false) return null;
  try {
    await sync(h);
    if (token?.isCancellationRequested || !h.help?.knows) return null;
    const got = await ask(h);
    return token?.isCancellationRequested ? null : got;
  } catch (err) {
    console.warn("the project's tools did not answer", err);
    return null;
  }
}

// ---------- the editor's own knowledge ----------

const ts = monaco.typescript;
let own = true;
/** The editor knows only single files, so it would find everything missing that comes from another one. */
function ownKnowledge(on: boolean): void {
  if (own === on) return;
  own = on;
  for (const settings of [ts.typescriptDefaults, ts.javascriptDefaults])
    settings.setModeConfiguration({ completionItems: on, hovers: on, documentSymbols: true, definitions: on, references: on, documentHighlights: true, rename: on, diagnostics: on, documentRangeFormattingEdits: on, signatureHelp: on, onTypeFormattingEdits: true, codeActions: on, inlayHints: false });
}

// ---------- what it offers ----------

const K = monaco.languages.CompletionItemKind;
/** By the numbers of the Language Server Protocol, from 1 on. */
const KINDS = [K.Text, K.Method, K.Function, K.Constructor, K.Field, K.Variable, K.Class, K.Interface, K.Module, K.Property, K.Unit, K.Value, K.Enum, K.Keyword, K.Snippet, K.Color, K.File, K.Reference, K.Folder, K.EnumMember, K.Constant, K.Struct, K.Event, K.Operator, K.TypeParameter];
const words = (value: string): monaco.IMarkdownString => ({ value });

for (const language of FULL) {
  const python = language === "python";
  monaco.languages.registerCompletionItemProvider(language, {
    triggerCharacters: python ? [".", "[", '"', "'"] : [".", '"', "'", "`", "/", "@", "<", "#"],
    async provideCompletionItems(model, at, context, token) {
      const got = await asked(model, (h) => h.client.request("language.suggest", { ...which(h), line: at.lineNumber, column: at.column, sign: context.triggerCharacter ?? null }), token);
      if (!got) return null;
      const word = model.getWordUntilPosition(at);
      const usual = { startLineNumber: at.lineNumber, startColumn: word.startColumn, endLineNumber: at.lineNumber, endColumn: at.column };
      return {
        incomplete: !got.all,
        suggestions: got.list.map((s) => ({
          id: s.id,
          label: { label: s.label, description: s.more },
          kind: KINDS[s.kind - 1] ?? K.Text,
          insertText: s.insert,
          ...(s.snippet ? { insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet } : {}),
          range: s.at ? rangeOf(s.at) : usual,
          sortText: s.sort,
          filterText: s.filter,
          ...(s.old ? { tags: [monaco.languages.CompletionItemTag.Deprecated] } : {}),
          client: hereOf(model)?.client,
        })),
      };
    },
    async resolveCompletionItem(item) {
      const { id, client } = item as typeof item & { id?: string; client?: WsClient };
      if (!id || !client) return item;
      const more = await client.request("language.more", { id }).catch(() => null);
      return more ? { ...item, detail: more.more, documentation: words(more.doc), additionalTextEdits: more.changes.map((c) => ({ range: rangeOf(c.at), text: c.text })) } : item;
    },
  });
  monaco.languages.registerHoverProvider(language, {
    async provideHover(model, at, token) {
      const got = await asked(model, (h) => h.client.request("language.hover", { ...which(h), line: at.lineNumber, column: at.column }), token);
      return got && got.text !== "" ? { contents: [words(got.text)], ...(got.at ? { range: rangeOf(got.at) } : {}) } : null;
    },
  });
  monaco.languages.registerSignatureHelpProvider(language, {
    signatureHelpTriggerCharacters: ["(", ",", ...(python ? [] : ["<"])],
    signatureHelpRetriggerCharacters: [")"],
    async provideSignatureHelp(model, at, token) {
      const got = await asked(model, (h) => h.client.request("language.call", { ...which(h), line: at.lineNumber, column: at.column }), token);
      if (!got?.help) return null;
      const { active, part, ways } = got.help;
      return { value: { activeSignature: active, activeParameter: part, signatures: ways.map((w) => ({ label: w.label, documentation: words(w.doc), parameters: w.parts.map((p) => ({ label: p.label, documentation: words(p.doc) })) })) }, dispose() {} };
    },
  });
  const places = (what: "definition" | "references" | "implementation" | "typeDefinition") => async (model: monaco.editor.ITextModel, at: monaco.Position, token: monaco.CancellationToken) => {
    const got = await asked(model, (h) => h.client.request("language.places", { ...which(h), line: at.lineNumber, column: at.column, what }), token);
    const h = hereOf(model);
    return got && h ? inEditor(h, got.places) : null;
  };
  monaco.languages.registerDefinitionProvider(language, { provideDefinition: places("definition") });
  monaco.languages.registerTypeDefinitionProvider(language, { provideTypeDefinition: places("typeDefinition") });
  monaco.languages.registerImplementationProvider(language, { provideImplementation: places("implementation") });
  monaco.languages.registerReferenceProvider(language, { provideReferences: (model, at, _, token) => places("references")(model, at, token) });
  monaco.languages.registerRenameProvider(language, {
    async provideRenameEdits(model, at, name) {
      const h = hereOf(model);
      if (!h?.help?.knows) return { edits: [], rejectReason: "This can only be renamed where the project's own tools are installed." };
      try {
        await sync(h);
        const { files } = await h.client.request("language.rename", { ...which(h), line: at.lineNumber, column: at.column, name });
        await change(h, files, "Renamed");
        return { edits: [] };
      } catch (err) {
        return { edits: [], rejectReason: plainError(err) };
      }
    },
  });
  monaco.languages.registerCodeActionProvider(language, {
    async provideCodeActions(model, range, context, token) {
      const got = await asked(model, (h) => h.client.request("language.fixes", { ...which(h), at: spanOf(range) }), token);
      return {
        actions: (got?.fixes ?? []).map((f) => ({ title: f.title, kind: f.kind, isPreferred: f.preferred, ...(f.kind === "quickfix" ? { diagnostics: context.markers } : {}), command: { id: "z7.fix", title: f.title, arguments: [model.uri.toString(), f.id] } })),
        dispose() {},
      };
    },
  });
}

monaco.editor.registerCommand("z7.fix", (_, uri: string, id: string) => {
  const h = all.get(uri);
  if (!h) return;
  void h.client.request("language.fix", { id }).then(
    ({ files }) => change(h, files, "Fixed"),
    (err: unknown) => h.say(plainError(err), true),
  );
});

/** The file may be closed, and the editor shows only texts it holds: they are read for a while. */
async function inEditor(h: Here, places: readonly CodeSpot[]): Promise<monaco.languages.Location[]> {
  const inside = places.filter((p): p is CodeSpot & { path: string } => p.path !== null);
  if (inside.length === 0 && places.length > 0) h.say("This comes from outside of the project, so it can't be opened here.");
  const files = [...new Set(inside.map((p) => p.path))].slice(0, 60);
  await Promise.all(
    files.map(async (path) => {
      const uri = uriOf(h.threadId, path);
      if (monaco.editor.getModel(uri)) return;
      const view = await h.client.request("code.open", { threadId: h.threadId, path, secret: false }).catch(() => null);
      if (view?.state !== "text" || monaco.editor.getModel(uri)) return;
      const model = monaco.editor.createModel(view.text, undefined, uri);
      setTimeout(() => !model.isDisposed() && !h.desk.bufferOf(path) && model.dispose(), 5 * 60_000);
    }),
  );
  return inside.filter((p) => monaco.editor.getModel(uriOf(h.threadId, p.path))).map((p) => ({ uri: uriOf(h.threadId, p.path), range: rangeOf(p.at) }));
}
monaco.editor.registerEditorOpener({
  openCodeEditor(source, uri, at) {
    const h = source.getModel() ? hereOf(source.getModel()!) : undefined;
    const start = `/${h?.threadId}/`;
    if (!h || uri.scheme !== "file" || !uri.path.startsWith(start)) return false;
    const spot = at && "startLineNumber" in at ? { line: at.startLineNumber, column: at.startColumn, length: at.startLineNumber === at.endLineNumber ? at.endColumn - at.startColumn : 0 } : at ? { line: at.lineNumber, column: at.column, length: 0 } : null;
    h.desk.open(uri.path.slice(start.length), { line: spot?.line ?? null, ...(spot ? { mark: { column: spot.column, length: spot.length } } : {}) });
    return true;
  },
});

async function change(h: Here, files: FileChanges, did: string): Promise<void> {
  const others = files.filter((f) => f.path !== h.path && !h.desk.bufferOf(f.path)).length;
  const left = await h.desk.change(files);
  if (left.length > 0) h.say(`These files could not be changed: ${left.join(", ")}. Open them to see why.`, true);
  else if (files.length > 1) h.say(`${did} in ${files.length} files.${others > 0 ? ` ${others === 1 ? "The one that was not open is saved already." : `The ${others} that were not open are saved already.`}` : ""}`);
}

// ---------- colours ----------

const legend: monaco.languages.SemanticTokensLegend = { tokenTypes: [...COLOURED, "tag", "attribute.name"], tokenModifiers: [] };
/** Those with names to colour. The rest is texts and settings. */
const CODE = [...FULL, "go", "rust", "java", "kotlin", "swift", "c", "cpp", "csharp", "php", "ruby", "scala", "dart", "lua", "r", "julia", "elixir", "perl", "objective-c", "graphql", "proto", "hcl", "shell", "powershell", "solidity"];
const MOST_GUESSED = 400_000;
const repaint = new monaco.Emitter<void>();
monaco.languages.registerDocumentSemanticTokensProvider(CODE, {
  onDidChange: repaint.event,
  getLegend: () => legend,
  async provideDocumentSemanticTokens(model, _, token) {
    const got = await asked(model, (h) => h.client.request("language.colours", which(h)), token);
    if (token.isCancellationRequested) return null;
    const text = model.getValue();
    const known = got && got.data.length > 0 ? new Uint32Array(got.data) : null;
    const tags = /\.[jt]sx$/.test(model.uri.path);
    if (text.length > MOST_GUESSED || (known && !tags)) return { data: known ?? new Uint32Array() };
    const pieces = monaco.editor.tokenize(text, model.getLanguageId());
    const names = known ? fromTokens(known, COLOURED) : guessKinds(text.split("\n"), pieces);
    return { data: asTokens(tags ? together(tagKinds(text, pieces), names) : names, legend.tokenTypes) };
  },
  releaseDocumentSemanticTokens() {},
});

// ---------- problems ----------

const SEVERITY = { error: monaco.MarkerSeverity.Error, warning: monaco.MarkerSeverity.Warning, hint: monaco.MarkerSeverity.Hint };
function mark(h: Here, of: "names" | "rules", problems: readonly Problem[]): void {
  h.found[of] = [...problems];
  monaco.editor.setModelMarkers(
    h.model,
    `z7.${of}`,
    problems.map((p) => ({
      ...rangeOf(p.at),
      message: p.text,
      severity: SEVERITY[p.level],
      source: p.from,
      ...(p.rule === null ? {} : { code: p.link ? { value: p.rule, target: monaco.Uri.parse(p.link) } : p.rule }),
      ...(p.faded ? { tags: [p.faded === "unused" ? monaco.MarkerTag.Unnecessary : monaco.MarkerTag.Deprecated] } : {}),
    })),
  );
  h.tell();
}

export interface Helped {
  help: FileHelp | null;
  /** Both together, as they are right now. */
  problems: readonly Problem[];
  /** Why the code rules could not be looked at. */
  failed: string | null;
}
const NOTHING: Helped = { help: null, problems: [], failed: null };

/** Keeps the project's tools informed about an open text and shows what they find. `off` = a file with passwords. */
export function useHelp({ client, desk, threadId, path, model, off, say }: { client: WsClient; desk: Desk; threadId: string; path: string; model: monaco.editor.ITextModel | undefined; off: boolean; say: (words: string, bad?: boolean) => void }): Helped {
  const [state, setState] = useState<Helped & { of: monaco.editor.ITextModel | undefined }>({ ...NOTHING, of: undefined });
  useEffect(() => {
    if (!model || off) return;
    let over = false;
    let failed: string | null = null;
    const key = model.uri.toString();
    const h: Here = { client, desk, threadId, path, model, help: null, sent: -1, sending: null, say, found: { names: [], rules: [] }, tell: () => !over && setState({ of: model, help: h.help, problems: [...h.found.names, ...h.found.rules], failed }) };
    all.set(key, h);
    let timers: ReturnType<typeof setTimeout>[] = [];
    let turn = 0;
    const look = async (of: "names" | "rules", mine: number) => {
      try {
        await sync(h);
        if (over || mine !== turn) return;
        if (of === "names" && FULL.includes(model.getLanguageId())) {
          const knew = own;
          ownKnowledge(h.help?.knows !== true);
          if (knew !== own) repaint.fire();
        }
        if (of === "names" ? !h.help?.knows : !h.help?.rules) return mark(h, of, []);
        const got = await client.request("language.problems", { ...which(h), of });
        if (over || mine !== turn) return;
        if (of === "rules") failed = got.failed;
        mark(h, of, got.problems);
        if (of === "names") repaint.fire();
      } catch (err) {
        // Without a connection it is asked again when that is back.
        console.warn("problems could not be asked for", err);
      }
    };
    const later = (names: number, rules: number) => {
      const mine = ++turn;
      timers.forEach(clearTimeout);
      timers = [setTimeout(() => void look("names", mine), names), setTimeout(() => void look("rules", mine), rules)];
    };
    later(0, 0);
    const again = () => {
      h.sent = -1;
      later(100, 100);
    };
    const typed = model.onDidChangeContent(() => later(TYPED_MS, RULES_MS));
    const offs = [client.onChanged((what) => what === "problems" && again()), client.onStatus(() => client.status === "open" && again())];
    return () => {
      over = true;
      timers.forEach(clearTimeout);
      typed.dispose();
      for (const stop of offs) stop();
      if (all.get(key) === h) all.delete(key);
      if (client.status === "open" && !desk.getState().groups.some((g) => g.tabs.includes(path))) void client.request("language.close", { threadId, path }).catch(() => {});
    };
  }, [client, desk, threadId, path, model, off, say]);
  return state.of === model && model !== undefined ? state : NOTHING;
}

// ---------- putting the whole file right ----------

export type Tidy = "format" | "imports" | "missing" | "all";
const SAID: Record<Tidy, string> = { format: "The format is right already.", imports: "The imports are in order already.", missing: "No import is missing that could be found.", all: "There is nothing the code rules could fix by themselves." };

/** `quiet` = says nothing when there is nothing to do. */
export async function tidy(model: monaco.editor.ITextModel, what: Tidy, quiet = false): Promise<boolean> {
  const h = hereOf(model);
  if (!h) return false;
  await sync(h);
  if (what === "format" && h.help?.formatter === null) return false;
  if (what === "all" && !h.help?.rules) {
    if (!quiet) h.say("This project has no code rules for this file.");
    return true;
  }
  const version = model.getVersionId();
  const { files } = await h.client.request("language.tidy", { ...which(h), what });
  if (model.isDisposed() || model.getVersionId() !== version) return true;
  if (files.length > 0) await h.desk.change(files);
  else if (!quiet) h.say(SAID[what]);
  return true;
}

/** What the user wants done with each file before it is saved. One after the other: each needs the text of the one before. */
export async function beforeSave(threadId: string, path: string, { fix, format }: { fix: boolean; format: boolean }): Promise<void> {
  const h = all.get(uriOf(threadId, path).toString());
  if (!h || (!fix && !format)) return;
  const work = async () => {
    if (fix) await tidy(h.model, "all", true);
    if (format) await tidy(h.model, "format", true);
  };
  await Promise.race([work(), new Promise((r) => setTimeout(r, 5000))]);
}
