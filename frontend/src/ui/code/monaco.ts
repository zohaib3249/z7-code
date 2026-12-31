import * as monaco from "monaco-editor";
import CssWorker from "monaco-editor/language/css/css.worker?worker";
import HtmlWorker from "monaco-editor/language/html/html.worker?worker";
import JsonWorker from "monaco-editor/language/json/json.worker?worker";
import TsWorker from "monaco-editor/language/typescript/ts.worker?worker";
import EditorWorker from "monaco-editor/editor/editor.worker?worker";
import type { TextChange } from "../../../../shared/language.ts";
import type { Buffer } from "../../logic/desk.ts";
import { colour, isDark, onTheme } from "../../logic/theme.ts";
import { extras, onExtras } from "../../logic/extensions.ts";
import { full, themeRules } from "../../logic/extensionLook.ts";
import type { EditorLook } from "../../logic/editorLook.ts";

export { monaco };

const WORKERS: Record<string, new () => Worker> = { css: CssWorker, scss: CssWorker, less: CssWorker, html: HtmlWorker, handlebars: HtmlWorker, razor: HtmlWorker, json: JsonWorker, typescript: TsWorker, javascript: TsWorker };
self.MonacoEnvironment = { getWorker: (_, label) => new (WORKERS[label] ?? EditorWorker)() };

/** Endings the editor doesn't know by itself, as the closest it knows. */
monaco.languages.register({ id: "ini", extensions: [".toml", ".env", ".editorconfig", ".npmrc"], filenames: [".env", ".gitconfig", ".gitmodules", ".npmrc", "Cargo.lock"] });
monaco.languages.register({ id: "html", extensions: [".vue", ".svelte", ".astro"] });
monaco.languages.register({ id: "json", extensions: [".jsonc", ".json5", ".webmanifest"] });
monaco.languages.register({ id: "shell", extensions: [".zsh", ".bash"], filenames: [".zshrc", ".bashrc", ".profile"] });

const { typescript: ts } = monaco;
/** Only open files are here, not the packages: what follows from that is no mistake of the user. */
const NOT_HERE = [2307, 2354, 2503, 2580, 2582, 2591, 2593, 2686, 2688, 2792, 2834, 2835, 2874, 2875, 5097, 6053, 7016, 7026];
/** Names that packages bring along in many repos. */
const KNOWN = `declare var expect: any, vi: any, vitest: any, jest: any, cy: any, beforeAll: any, afterAll: any, beforeEach: any, afterEach: any, before: any, after: any, chrome: any, browser: any, global: any, exports: any, __dirname: string, __filename: string;
interface ImportMeta { env: any; hot: any; glob: any; dirname: string; filename: string; resolve(path: string): string }
declare namespace JSX { interface Element {} interface IntrinsicElements { [name: string]: any } }
declare namespace NodeJS { type Timeout = any; type ProcessEnv = any; type ErrnoException = any }`;
for (const settings of [ts.typescriptDefaults, ts.javascriptDefaults]) {
  settings.setCompilerOptions({ target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.NodeJs, jsx: ts.JsxEmit.ReactJSX, allowJs: true, allowNonTsExtensions: true, esModuleInterop: true, experimentalDecorators: true, noEmit: true, strict: false });
  settings.setDiagnosticsOptions({ diagnosticCodesToIgnore: NOT_HERE });
  settings.setEagerModelSync(true);
  settings.addExtraLib(KNOWN, "file:///known.d.ts");
}
// Nothing is fetched from the internet, so no rules for package.json and its like.
monaco.json.jsonDefaults.setDiagnosticsOptions({ validate: true, allowComments: true, comments: "ignore", trailingCommas: "ignore", enableSchemaRequest: false });

// "Command Palette" in its menu opens our own list, in our own words.
monaco.editor.registerCommand("editor.action.quickCommand", () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "F1" })));

// ---------- the look ----------

function paint() {
  const { theme, names } = extras();
  // An added theme gives the app's own names other colours, so what it does not speak of fits too.
  const c = (name: string, strength = 1): string => {
    const own = names?.[name];
    return own === undefined ? colour(name, strength) : own.slice(0, 7) + Math.round((own.length > 7 ? parseInt(own.slice(7), 16) : 255) * strength).toString(16).padStart(2, "0");
  };
  const plain = (name: string) => c(name).slice(1, 7);
  monaco.editor.defineTheme("z7", {
    base: (theme?.dark ?? isDark()) ? "vs-dark" : "vs",
    inherit: true,
    rules: [
      { token: "", foreground: plain("ink") },
      { token: "comment", foreground: plain("code-note"), fontStyle: "italic" },
      { token: "keyword", foreground: plain("code-word") },
      { token: "string", foreground: plain("code-text") },
      { token: "number", foreground: plain("code-number") },
      { token: "regexp", foreground: plain("code-tag") },
      { token: "type", foreground: plain("code-type") },
      { token: "tag", foreground: plain("code-tag") },
      { token: "attribute.name", foreground: plain("code-name") },
      { token: "attribute.value", foreground: plain("code-text") },
      { token: "delimiter", foreground: plain("quiet") },
      { token: "string.key.json", foreground: plain("code-name") },
      { token: "string.value.json", foreground: plain("code-text") },
      { token: "variable", foreground: plain("code-name") },
      { token: "annotation", foreground: plain("code-function") },
      // The editor has colours of its own for these.
      { token: "string.sql", foreground: plain("code-text") },
      { token: "predefined.sql", foreground: plain("code-function") },
      { token: "operator.sql", foreground: plain("quiet") },
      { token: "delimiter.parenthesis", foreground: plain("quiet") },
      { token: "tag.python", foreground: plain("code-function") },
      // Names, as the project's own tools or `guess.ts` tell them.
      { token: "namespace", foreground: plain("code-type") },
      { token: "class", foreground: plain("code-type") },
      { token: "enum", foreground: plain("code-type") },
      { token: "interface", foreground: plain("code-type") },
      { token: "typeParameter", foreground: plain("code-type") },
      { token: "parameter", foreground: plain("code-name") },
      { token: "property", foreground: plain("code-name") },
      { token: "enumMember", foreground: plain("code-fixed") },
      { token: "constant", foreground: plain("code-fixed") },
      { token: "function", foreground: plain("code-function") },
      { token: "method", foreground: plain("code-function") },
      { token: "decorator", foreground: plain("code-function") },
      ...(theme ? themeRules(theme) : []),
    ],
    colors: {
      "editor.background": c("page"),
      "editor.foreground": c("ink"),
      "editorGutter.background": c("page"),
      "editorLineNumber.foreground": c("quiet", 0.7),
      "editorLineNumber.activeForeground": c("ink"),
      "editorCursor.foreground": c("accent"),
      "editor.selectionBackground": c("accent", 0.28),
      "editor.inactiveSelectionBackground": c("accent", 0.16),
      "editor.lineHighlightBackground": c("raised", 0.6),
      "editor.lineHighlightBorder": c("raised", 0),
      "editor.findMatchBackground": c("ask", 0.45),
      "editor.findMatchHighlightBackground": c("ask", 0.22),
      "editor.selectionHighlightBackground": c("accent", 0.12),
      "editor.wordHighlightBackground": c("accent", 0.1),
      "editor.wordHighlightStrongBackground": c("accent", 0.16),
      "editor.wordHighlightTextBackground": c("accent", 0.1),
      "editorBracketMatch.background": c("accent", 0.14),
      "editorBracketMatch.border": c("accent", 0),
      ...Object.fromEntries(["quiet", "accent", "violet", "teal", "quiet", "accent"].flatMap((name, i) => [[`editorBracketHighlight.foreground${i + 1}`, c(name)], [`editorBracketPairGuide.activeBackground${i + 1}`, c(name, 0.5)], [`editorBracketPairGuide.background${i + 1}`, c(name, 0)]])),
      "editorBracketHighlight.unexpectedBracket.foreground": c("bad"),
      "editorStickyScroll.background": c("page"),
      "editorStickyScrollHover.background": c("raised"),
      "editorStickyScroll.border": c("line"),
      "editorStickyScroll.shadow": c("shade", 0.5),
      "minimap.background": c("page"),
      "minimapSlider.background": c("edge", 0.25),
      "minimapSlider.hoverBackground": c("edge", 0.4),
      "minimapSlider.activeBackground": c("edge", 0.5),
      "minimap.selectionHighlight": c("accent", 0.6),
      "minimap.findMatchHighlight": c("ask", 0.7),
      "editorIndentGuide.background1": c("line"),
      "editorIndentGuide.activeBackground1": c("edge"),
      "editorWidget.background": c("float"),
      "editorWidget.foreground": c("ink"),
      "editorWidget.border": c("line"),
      "editorSuggestWidget.background": c("float"),
      "editorSuggestWidget.border": c("line"),
      "editorSuggestWidget.selectedBackground": c("picked"),
      "editorSuggestWidget.selectedForeground": c("ink"),
      "editorSuggestWidget.highlightForeground": c("accent"),
      "editorSuggestWidget.focusHighlightForeground": c("accent"),
      "editorHoverWidget.background": c("float"),
      "editorHoverWidget.border": c("line"),
      "input.background": c("card"),
      "input.foreground": c("ink"),
      "input.border": c("line"),
      "inputOption.activeBackground": c("picked"),
      "inputOption.activeForeground": c("ink"),
      "list.hoverBackground": c("hover"),
      "list.focusBackground": c("picked"),
      "list.focusForeground": c("ink"),
      "list.highlightForeground": c("accent"),
      "quickInput.background": c("float"),
      "quickInput.foreground": c("ink"),
      "quickInputList.focusBackground": c("picked"),
      "quickInputList.focusForeground": c("ink"),
      "menu.background": c("float"),
      "menu.foreground": c("ink"),
      "menu.selectionBackground": c("picked"),
      "menu.selectionForeground": c("ink"),
      "menu.separatorBackground": c("line"),
      "menu.border": c("line"),
      "widget.shadow": c("shade"),
      "focusBorder": c("accent"),
      "scrollbarSlider.background": c("edge", 0.5),
      "scrollbarSlider.hoverBackground": c("edge", 0.8),
      "scrollbarSlider.activeBackground": c("edge"),
      "scrollbar.shadow": c("shade", 0),
      "editorOverviewRuler.border": c("line", 0),
      "editorError.foreground": c("bad"),
      "editorWarning.foreground": c("ask"),
      "editorInfo.foreground": c("accent"),
      "diffEditor.insertedLineBackground": c("added", 0.7),
      "diffEditor.insertedTextBackground": c("added-ink", 0.18),
      "diffEditor.removedLineBackground": c("removed", 0.7),
      "diffEditor.removedTextBackground": c("removed-ink", 0.18),
      "diffEditor.border": c("line"),
      "diffEditor.diagonalFill": c("line"),
      "diffEditor.unchangedRegionBackground": c("raised"),
      "diffEditor.unchangedRegionForeground": c("quiet"),
      "diffEditorGutter.insertedLineBackground": c("added"),
      "diffEditorGutter.removedLineBackground": c("removed"),
      ...Object.fromEntries(Object.entries(theme?.colors ?? {}).map(([name, value]) => [name, full(value)])),
    },
  });
  monaco.editor.setTheme("z7");
}
paint();
onTheme(paint);
onExtras(paint);
// The letters may come after the first drawing; the editor measures them once.
void document.fonts.load('13px "Geist Mono Variable"').then(() => monaco.editor.remeasureFonts());

/** The line is as much higher than its letters at every size. */
function letters(size: number) {
  return { fontSize: size, lineHeight: Math.round(size * 1.54) };
}
const calm = () => document.documentElement.dataset.motion === "off" || matchMedia("(prefers-reduced-motion: reduce)").matches;

export const LOOK: monaco.editor.IEditorOptions & monaco.editor.IGlobalEditorOptions = {
  theme: "z7",
  automaticLayout: true,
  fontFamily: '"Geist Mono Variable", ui-monospace, monospace',
  ...letters(13),
  fontLigatures: false,
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
  smoothScrolling: false,
  padding: { top: 8, bottom: 8 },
  renderLineHighlight: "line",
  overviewRulerBorder: false,
  hideCursorInOverviewRuler: true,
  fixedOverflowWidgets: true,
  "semanticHighlighting.enabled": true,
  suggest: { showStatusBar: true, preview: false, localityBonus: true },
  lightbulb: { enabled: monaco.editor.ShowLightbulbIconMode.OnCode },
  stickyScroll: { enabled: false },
  guides: { bracketPairs: "active", bracketPairsHorizontal: false, indentation: true },
  occurrencesHighlight: "singleFile",
  scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10, alwaysConsumeMouseWheel: false },
};

/** A place for an editor. Its menu hangs beside the editor and not in it, so the colours have to be here already. */
export function placeIn(box: HTMLElement): HTMLElement {
  const place = box.appendChild(document.createElement("div"));
  place.className = "monaco-component absolute inset-0";
  for (const [name, round] of [["small", "sm"], ["medium", "sm"], ["large", "md"], ["xLarge", "md"]]) place.style.setProperty(`--vscode-cornerRadius-${name}`, `var(--radius-${round})`);
  return place;
}

/** What the user picked, on top of `LOOK`. `width` = of the editor: what takes room beside the text is not there when there is little. */
export function pickedLook(look: EditorLook, width: number): monaco.editor.IEditorOptions {
  const moves = !calm();
  return {
    ...letters(look.size),
    minimap: { enabled: look.minimap && width >= 640, renderCharacters: false, maxColumn: 90, showSlider: "mouseover" },
    wordWrap: (look.wrap ?? width < 500) ? "on" : "off",
    stickyScroll: { enabled: look.heads, maxLineCount: 4 },
    lineNumbersMinChars: width < 500 ? 3 : 4,
    lineDecorationsWidth: width < 500 ? 8 : 14,
    smoothScrolling: moves,
    cursorBlinking: moves ? "smooth" : "blink",
    cursorSmoothCaretAnimation: moves ? "on" : "off",
  };
}

// ---------- texts ----------

export const uriOf = (threadId: string, path: string): monaco.Uri => monaco.Uri.from({ scheme: "file", path: `/${threadId}/${path}` });
export const languageName = (id: string): string => (id === "plaintext" ? "Plain text" : (monaco.languages.getLanguages().find((l) => l.id === id && l.aliases?.length)?.aliases?.[0] ?? id));

/** The text of an open file: undo and marks belong to it, not to the place it is shown in. */
export class ModelBuffer implements Buffer {
  readonly model: monaco.editor.ITextModel;
  private readonly off: monaco.IDisposable;
  constructor(threadId: string, path: string, text: string, onEdit: () => void) {
    const uri = uriOf(threadId, path);
    monaco.editor.getModel(uri)?.dispose();
    this.model = monaco.editor.createModel(text, undefined, uri);
    // How the lines end in the file is the server's thing; here it is always the same.
    this.model.setEOL(monaco.editor.EndOfLineSequence.LF);
    this.off = this.model.onDidChangeContent(onEdit);
  }
  get = (): string => this.model.getValue();
  set(text: string): void {
    const old = this.model.getValue();
    const now = text.replace(/\r\n?/g, "\n");
    if (old === now) return;
    const most = Math.min(old.length, now.length);
    let start = 0;
    while (start < most && old.charCodeAt(start) === now.charCodeAt(start)) start++;
    let end = 0;
    while (end < most - start && old.charCodeAt(old.length - 1 - end) === now.charCodeAt(now.length - 1 - end)) end++;
    const at = (n: number) => this.model.getPositionAt(n);
    this.model.pushStackElement();
    this.model.pushEditOperations([], [{ range: monaco.Range.fromPositions(at(start), at(old.length - end)), text: now.slice(start, now.length - end) }], () => null);
    this.model.pushStackElement();
  }
  change(changes: readonly TextChange[]): void {
    this.model.pushStackElement();
    this.model.pushEditOperations([], changes.map((c) => ({ range: new monaco.Range(...c.at), text: c.text, forceMoveMarkers: false })), () => null);
    this.model.pushStackElement();
  }
  /** It may still be on the screen until the next file is there, so nothing blinks. */
  close(): void {
    this.off.dispose();
    setTimeout(() => this.model.isDisposed() || this.model.dispose(), 1000);
  }
}
