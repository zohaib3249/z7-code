import { useCallback, useEffect, useRef, useState } from "react";
import type { Play } from "../../../../shared/work.ts";
import { colour, onTheme } from "../../logic/theme.ts";
import type { LineChange } from "../../logic/lineChange.ts";
import { changedLines, symbolsAround } from "./inside.ts";
import { monaco } from "./monaco.ts";

type Editor = monaco.editor.IStandaloneCodeEditor | null;
type Text = monaco.editor.ITextModel | undefined;

/** On every mark in the margin, so a press on one is known. Drawn in index.css. */
export const CHANGE_MARK = "change-mark";
const TONE: Record<LineChange["kind"], string> = { new: "good", changed: "ask", deleted: "bad" };
const LATER_MS = 200;

const SAME: LineChange[] = [];
/** Shows beside the text what is different from the last commit, and gives it back. `before` null = there is nothing to compare with. */
export function useChangeMarks(editor: Editor, model: Text, before: string | null): readonly LineChange[] {
  const [found, setFound] = useState<{ model: Text; before: string | null; changes: LineChange[] }>({ model: undefined, before: null, changes: SAME });
  useEffect(() => {
    if (!editor || !model || before === null) return;
    const old = monaco.editor.createModel(before.replace(/\r\n?/g, "\n"), "plaintext");
    const marks = editor.createDecorationsCollection();
    let turn = 0;
    const draw = async () => {
      const mine = ++turn;
      const changes = await changedLines(old, model);
      if (mine !== turn || !changes || editor.getModel() !== model) return;
      setFound({ model, before, changes });
      marks.set(
        changes.map(({ kind, from, to }) => {
          const line = Math.max(1, from);
          return { range: new monaco.Range(line, 1, Math.max(1, to), 1), options: { linesDecorationsClassName: `${CHANGE_MARK} change-${kind}`, linesDecorationsTooltip: "Different from the last commit. Press to see what was there.", overviewRuler: { color: colour(TONE[kind], 0.7), position: monaco.editor.OverviewRulerLane.Left }, minimap: { color: colour(TONE[kind], 0.7), position: monaco.editor.MinimapPosition.Gutter } } };
        }),
      );
    };
    let timer: ReturnType<typeof setTimeout>;
    const later = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void draw(), LATER_MS);
    };
    void draw();
    const offs = [model.onDidChangeContent(later), { dispose: onTheme(later) }];
    return () => {
      turn = -1;
      clearTimeout(timer);
      for (const off of offs) off.dispose();
      marks.clear();
      // A comparison still on its way needs it.
      setTimeout(() => old.dispose(), 2000);
    };
  }, [editor, model, before]);
  return found.model === model && found.before === before ? found.changes : SAME;
}

export const PLAY_MARK = "play-mark";
/** A play button beside each line something can be run from. They move with the text. Gives back what the one in a line runs. */
export function usePlayMarks(editor: Editor, model: Text, plays: readonly Play[]): (line: number) => Play | null {
  const drawn = useRef<{ marks: monaco.editor.IEditorDecorationsCollection; plays: Play[] } | null>(null);
  useEffect(() => {
    const mine = plays.filter((p) => p.line !== null);
    if (!editor || !model || mine.length === 0) return;
    editor.updateOptions({ glyphMargin: true });
    const last = model.getLineCount();
    const marks = editor.createDecorationsCollection(mine.map((p) => {
      const line = Math.min(p.line!, last);
      return { range: new monaco.Range(line, 1, line, 1), options: { glyphMarginClassName: PLAY_MARK, glyphMarginHoverMessage: { value: p.text }, stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges } };
    }));
    drawn.current = { marks, plays: mine };
    return () => {
      drawn.current = null;
      marks.clear();
      editor.updateOptions({ glyphMargin: false });
    };
  }, [editor, model, plays]);
  return useCallback((line) => {
    const at = drawn.current?.marks.getRanges().findIndex((r) => r.startLineNumber === line) ?? -1;
    return at < 0 ? null : drawn.current!.plays[at]!;
  }, []);
}

const NONE: monaco.languages.DocumentSymbol[] = [];
/** What the cursor is in, the outermost first. */
export function useSymbols(editor: Editor, model: Text): monaco.languages.DocumentSymbol[] {
  const [found, setFound] = useState<{ model: Text; symbols: monaco.languages.DocumentSymbol[] }>({ model: undefined, symbols: NONE });
  useEffect(() => {
    if (!editor || !model) return;
    let turn = 0;
    const look = async () => {
      const mine = ++turn;
      const at = editor.getPosition();
      if (!at || editor.getModel() !== model) return;
      const symbols = await symbolsAround(model, at);
      if (mine === turn) setFound((old) => (old.model === model && old.symbols.length === symbols.length && old.symbols.every((s, i) => s.name === symbols[i]!.name && s.selectionRange.startLineNumber === symbols[i]!.selectionRange.startLineNumber) ? old : { model, symbols }));
    };
    let timer: ReturnType<typeof setTimeout>;
    const later = (ms: number) => () => {
      clearTimeout(timer);
      timer = setTimeout(() => void look(), ms);
    };
    later(0)();
    const offs = [editor.onDidChangeCursorPosition(later(120)), model.onDidChangeContent(later(400))];
    return () => {
      turn = -1;
      clearTimeout(timer);
      for (const off of offs) off.dispose();
    };
  }, [editor, model]);
  return found.model === model ? found.symbols : NONE;
}
