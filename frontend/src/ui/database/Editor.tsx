import { conf as mysqlConf, language as mysql } from "monaco-editor/languages/definitions/mysql/mysql.js";
import { conf as pgsqlConf, language as pgsql } from "monaco-editor/languages/definitions/pgsql/pgsql.js";
import { conf as sqlConf, language as sql } from "monaco-editor/languages/definitions/sql/sql.js";
import { useEffect, useLayoutEffect, useRef } from "react";
import type { DbKind } from "../../../../shared/database.ts";
import type { Catalog } from "../../logic/database/catalog.ts";
import { offers, placeAt, type Offer } from "../../logic/database/complete.ts";
import { format } from "../../logic/database/format.ts";
import { statementAt, statements } from "../../logic/database/sql.ts";
import { LOOK, monaco } from "../code/monaco.ts";
import { models } from "./texts.ts";

const LANGUAGE: Record<DbKind, string> = { postgres: "pgsql", mysql: "mysql", sqlite: "sql", sqlserver: "sql" };

// The editor draws JOIN and AND like a "+", and doesn't know BY. Here all words of SQL look the same.
const MORE = "BY OVER PARTITION FILTER ROLLBACK COMMIT BEGIN RETURNING CONFLICT NOTHING ROWS RANGE RECURSIVE MATERIALIZED VIEW INDEX SCHEMA TRIGGER FUNCTION PROCEDURE REPLACE EXPLAIN DROP ALTER ADD COLUMN IF DELETE UPDATE INSERT SET VALUES TRUNCATE KEY NULLS FIRST LAST INTERVAL EXISTS".split(" ");
for (const [id, { keywords, operators, ...rest }] of Object.entries({ sql, mysql, pgsql })) monaco.languages.setMonarchTokensProvider(id, { ...rest, keywords: [...new Set([...keywords, ...operators, ...MORE])], operators: [] });
// Else what a comment looks like is known only a moment later, and ⌘/ does nothing till then.
for (const [id, conf] of Object.entries({ sql: sqlConf, mysql: mysqlConf, pgsql: pgsqlConf })) monaco.languages.setLanguageConfiguration(id, conf);

const plainBrackets = (model: monaco.editor.ITextModel) => model.updateOptions({ bracketColorizationOptions: { enabled: false, independentColorPoolPerBracketType: false } });

/** Where a text runs, for what is offered while writing in it. */
interface Source { kind: DbKind; id: string | null; database: string | null; catalog: Catalog }
const sources = new Map<string, () => Source>();
const { CompletionItemKind: Kind, CompletionItemInsertTextRule: Rule } = monaco.languages;
const KIND: Record<Offer["kind"], monaco.languages.CompletionItemKind> = { table: Kind.Struct, view: Kind.Interface, column: Kind.Field, join: Kind.Reference, function: Kind.Function, keyword: Kind.Keyword, schema: Kind.Module };
const inTime = <T,>(work: Promise<T>, ms: number) => Promise.race([work, new Promise<null>((r) => setTimeout(() => r(null), ms))]);
const none = { schemas: [], tables: [], functions: [], cut: false };

for (const language of new Set(Object.values(LANGUAGE))) {
  monaco.languages.registerCompletionItemProvider(language, {
    triggerCharacters: [".", " ", "(", ","],
    async provideCompletionItems(model, position, context) {
      const source = sources.get(model.uri.toString())?.();
      if (!source) return { suggestions: [] };
      const { kind, id, database, catalog } = source;
      const names = (id === null ? null : await inTime(catalog.loadNames(id, database), 2500)) ?? none;
      const place = placeAt(model.getValue(), model.getOffsetAt(position), kind, names);
      // After a space only what surely comes now; a list after every word would be in the way.
      const char = context.triggerCharacter;
      if (char === " " && !(place.wants === "table" || place.wants === "join" || place.joined !== null)) return { suggestions: [] };
      if ((char === "(" || char === ",") && place.wants !== "column" && place.wants !== "table") return { suggestions: [] };
      const known = (schema: string | null, name: string) => (id === null ? null : catalog.tableOf(id, database, schema, name).data);
      // What points where is needed for joins alone.
      if (id !== null && (place.wants === "join" || place.wants === "table" || place.joined !== null)) await inTime(Promise.all(place.used.slice(0, 8).map((u) => (u.name === null || u.columns.length === 0 ? null : catalog.loadTable(id, database, u.schema, u.name)))), 1500);
      if (model.isDisposed()) return { suggestions: [] };
      const [from, to] = [model.getPositionAt(place.from), model.getPositionAt(place.to)];
      const range = monaco.Range.fromPositions(from, to);
      const inQuotes = /["`[]/.test(model.getValue()[place.from] ?? "") && place.to > place.from;
      return {
        suggestions: offers(place, kind, names, known).map((o, i) => ({
          label: o.detail ? { label: o.label, description: o.detail } : o.label,
          kind: KIND[o.kind],
          insertText: o.inside ? `${o.insert.slice(0, -1).replace(/[$}\\]/g, "\\$&")}$0)` : o.insert,
          ...(o.inside && { insertTextRules: Rule.InsertAsSnippet }),
          range,
          sortText: `${(o.rank * 10).toFixed(0).padStart(3, "0")}${String(i).padStart(6, "0")}`,
          ...(inQuotes ? { filterText: o.insert } : o.find !== undefined && { filterText: `${o.find} ${o.label}` }),
          // Now comes a table or a column: the list stays open.
          ...((o.insert.endsWith(".") || /\b(from|join|into|update|table|where|by|on|and|or|set|select)\s$/i.test(o.insert)) && { command: { id: "editor.action.triggerSuggest", title: "" } }),
        })),
      };
    },
  });
  monaco.languages.registerHoverProvider(language, {
    async provideHover(model, position) {
      const source = sources.get(model.uri.toString())?.();
      const word = model.getWordAtPosition(position);
      if (!source || source.id === null || !word) return null;
      const names = await source.catalog.loadNames(source.id, source.database);
      const table = names?.tables.find((t) => t.name.toLowerCase() === word.word.toLowerCase());
      if (!table) return null;
      const rows = table.columns.slice(0, 30).map((c) => `${c.name}  ${c.type}`);
      // As code: nothing in a name is taken for a link or a picture.
      return { contents: [{ value: `\`\`\`\n${[`${table.schema ? `${table.schema}.` : ""}${table.name}`, ...rows, ...(table.columns.length > 30 ? [`and ${table.columns.length - 30} more`] : [])].join("\n").replaceAll("```", "'''")}\n\`\`\`` }] };
    },
  });
}

export interface EditorHandle {
  text: () => string;
  /** The marked text, or the statement at the cursor. */
  now: () => { sql: string; at: number } | null;
  /** In place of the marked text or the statement at the cursor, or at the end. Can be undone. */
  put: (sql: string, how: "instead" | "below") => void;
  /** Lays out what is marked, else everything. False = there was nothing to change. */
  format: () => boolean;
  focus: (at?: number) => void;
}
/** What the button runs: the marked text, one of several statements, or all there is. */
export type Aim = "mark" | "one" | "all";

interface Props {
  tab: string;
  first: string;
  kind: DbKind;
  id: string | null;
  database: string | null;
  /** Connected already. */
  ready: boolean;
  catalog: Catalog;
  /** Mistakes the database found, by their place in the text. */
  mistakes: readonly { at: number; message: string }[];
  onChange: (text: string) => void;
  onRun: (all: boolean) => void;
  onSave: () => void;
  onAim: (aim: Aim) => void;
  onHandle: (handle: EditorHandle | null) => void;
}

export function SqlEditor({ tab, first, kind, id, database, ready, catalog, mistakes, onChange, onRun, onSave, onAim, onHandle }: Props) {
  const place = useRef<HTMLDivElement>(null);
  const now = useRef({ kind, id, database, catalog, onChange, onRun, onSave, onAim });
  now.current = { kind, id, database, catalog, onChange, onRun, onSave, onAim };
  const kept = useRef<monaco.editor.ITextModel | null>(null);

  useLayoutEffect(() => {
    let entry = models.get(tab);
    if (!entry) models.set(tab, (entry = { model: monaco.editor.createModel(first, LANGUAGE[now.current.kind], monaco.Uri.from({ scheme: "sql", path: `/${tab}` })), view: null }));
    const { model } = entry;
    plainBrackets(model);
    kept.current = model;
    const uri = model.uri.toString();
    const source = () => now.current;
    sources.set(uri, source);
    const editor = monaco.editor.create(place.current!, {
      ...LOOK, model, ariaLabel: "SQL", wordBasedSuggestions: "off", quickSuggestions: true, suggestSelection: "first", acceptSuggestionOnCommitCharacter: false, tabCompletion: "on", folding: false, lineNumbersMinChars: 3, lineDecorationsWidth: 12, glyphMargin: false,
      suggest: { showWords: false, showInlineDetails: true, filterGraceful: true, localityBonus: false }, wordWrap: "off", formatOnPaste: false,
    });
    if (entry.view) editor.restoreViewState(entry.view);
    const { CtrlCmd, Shift } = monaco.KeyMod;
    editor.addCommand(CtrlCmd | monaco.KeyCode.Enter, () => now.current.onRun(false));
    editor.addCommand(CtrlCmd | Shift | monaco.KeyCode.Enter, () => now.current.onRun(true));
    editor.addCommand(CtrlCmd | monaco.KeyCode.KeyS, () => now.current.onSave());

    const statement = () => {
      const spot = editor.getPosition();
      return spot && statementAt(model.getValue(), model.getOffsetAt(spot), now.current.kind);
    };
    // A bar beside the statement that would run, when there are several.
    const bar = editor.createDecorationsCollection();
    const mark = () => {
      const marked = !(editor.getSelection()?.isEmpty() ?? true);
      const s = !marked && statements(model.getValue(), now.current.kind).length > 1 ? statement() : null;
      now.current.onAim(marked ? "mark" : s ? "one" : "all");
      bar.set(s ? [{ range: monaco.Range.fromPositions(model.getPositionAt(s.from), model.getPositionAt(s.to)), options: { isWholeLine: true, linesDecorationsClassName: "ml-1 border-l-2 border-accent" } }] : []);
    };
    let later: number | undefined;
    const soon = () => {
      clearTimeout(later);
      later = window.setTimeout(mark, 60);
    };
    mark();
    const off = [
      model.onDidChangeContent(() => {
        monaco.editor.setModelMarkers(model, "database", []);
        now.current.onChange(model.getValue());
        soon();
      }),
      editor.onDidChangeCursorSelection(soon),
    ];
    const layOut = () => {
      const s = editor.getSelection();
      const range = s && !s.isEmpty() ? s : model.getFullModelRange();
      const old = model.getValueInRange(range);
      const text = format(old, now.current.kind);
      if (text === old) return false;
      const [spot, all] = [editor.getPosition(), s?.isEmpty() ?? true];
      editor.pushUndoStop();
      editor.executeEdits("format", [{ range, text }]);
      editor.pushUndoStop();
      if (all && spot) editor.setPosition(model.validatePosition(spot));
      return true;
    };
    editor.addCommand(Shift | monaco.KeyMod.Alt | monaco.KeyCode.KeyF, () => void layOut());
    onHandle({
      format: layOut,
      text: () => model.getValue(),
      now: () => {
        const s = editor.getSelection();
        if (s && !s.isEmpty()) return { sql: model.getValueInRange(s), at: model.getOffsetAt(s.getStartPosition()) };
        const one = statement();
        return one && { sql: one.text, at: one.from };
      },
      put: (sql, how) => {
        const s = editor.getSelection();
        const one = statement();
        const range = how === "below" || (!one && s?.isEmpty()) ? null : s && !s.isEmpty() ? s : monaco.Range.fromPositions(model.getPositionAt(one!.from), model.getPositionAt(one!.to));
        const end = model.getFullModelRange();
        const old = model.getValue();
        const text = range ? (sql.endsWith(";") && model.getValue()[model.getOffsetAt(range.getEndPosition())] === ";" ? sql.slice(0, -1) : sql) : `${old.trim() === "" ? "" : `${/;\s*$/.test(old) ? "" : ";"}\n\n`}${sql}\n`;
        const target = range ?? (old.trim() === "" ? end : monaco.Range.fromPositions(model.getPositionAt(old.trimEnd().length), end.getEndPosition()));
        editor.pushUndoStop();
        editor.executeEdits("claude", [{ range: target, text }]);
        editor.pushUndoStop();
        const start = target.getStartPosition();
        editor.setPosition(model.getPositionAt(model.getOffsetAt(start) + text.trimEnd().length));
        editor.revealPositionInCenterIfOutsideViewport(editor.getPosition()!);
        editor.focus();
      },
      focus: (at) => {
        if (at !== undefined) {
          const spot = model.getPositionAt(at);
          editor.setPosition(spot);
          editor.revealPositionInCenterIfOutsideViewport(spot);
        }
        editor.focus();
      },
    });
    // On a phone the keyboard would cover half of it at once.
    if (matchMedia("(pointer: fine)").matches && !document.activeElement?.closest("input, textarea, dialog")) editor.focus();
    return () => {
      const kept = models.get(tab);
      if (kept) kept.view = editor.saveViewState();
      clearTimeout(later);
      onHandle(null);
      for (const o of off) o.dispose();
      if (sources.get(uri) === source) sources.delete(uri);
      editor.dispose();
    };
  }, [tab]);

  useEffect(() => {
    if (kept.current && !kept.current.isDisposed()) monaco.editor.setModelLanguage(kept.current, LANGUAGE[kind]);
  }, [kind, tab]);
  // So the first word is not waited for. Not connected yet: with the first word.
  useEffect(() => void (id !== null && ready && catalog.loadNames(id, database)), [id, ready, database, catalog]);
  useEffect(() => {
    const model = kept.current;
    if (!model || model.isDisposed()) return;
    monaco.editor.setModelMarkers(model, "database", mistakes.filter((m) => m.at <= model.getValueLength()).map(({ at, message }) => {
      const spot = model.getPositionAt(at);
      const word = model.getWordAtPosition(spot);
      return { severity: monaco.MarkerSeverity.Error, message, startLineNumber: spot.lineNumber, startColumn: word?.startColumn ?? spot.column, endLineNumber: spot.lineNumber, endColumn: word?.endColumn ?? spot.column + 1 };
    }));
  }, [mistakes, tab]);

  return <div ref={place} className="absolute inset-0 [&_.iPadShowKeyboard]:hidden!" />;
}

/** SQL to read. */
export function SqlText({ text, kind, label }: { text: string; kind: DbKind; label: string }) {
  const place = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const model = monaco.editor.createModel(text, LANGUAGE[kind]);
    plainBrackets(model);
    const editor = monaco.editor.create(place.current!, { ...LOOK, model, readOnly: true, domReadOnly: true, ariaLabel: label, wordWrap: "on", renderLineHighlight: "none", folding: false });
    return () => (editor.dispose(), model.dispose());
  }, [text, kind, label]);
  return (
    <div className="relative min-h-0 flex-1">
      <div ref={place} className="absolute inset-0 [&_.iPadShowKeyboard]:hidden!" />
    </div>
  );
}
