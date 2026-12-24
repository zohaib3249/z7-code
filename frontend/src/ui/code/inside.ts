import { StandaloneServices } from "monaco-editor/editor/standalone/browser/standaloneServices.js";
import { IOutlineModelService } from "monaco-editor/editor/contrib/documentSymbols/browser/outlineModel.js";
import { IEditorWorkerService } from "monaco-editor/editor/common/services/editorWorker.js";
import { monaco } from "./monaco.ts";

// The editor knows these things for itself; asking it saves a second copy of the work. Whatever breaks here is only not shown.

interface Outlines {
  getOrCreate(model: monaco.editor.ITextModel, token: monaco.CancellationToken): Promise<{ asListOfDocumentSymbols(): monaco.languages.DocumentSymbol[] }>;
}
interface Range {
  startLineNumber: number;
  endLineNumberExclusive: number;
}
interface Differ {
  computeDiff(original: monaco.Uri, modified: monaco.Uri, options: { ignoreTrimWhitespace: boolean; maxComputationTimeMs: number; computeMoves: boolean }, algorithm: "legacy" | "advanced"): Promise<{ changes: readonly { original: Range; modified: Range }[] } | null>;
}

/** The functions, classes and so on that are around a place, the outermost first. */
export async function symbolsAround(model: monaco.editor.ITextModel, at: monaco.IPosition): Promise<monaco.languages.DocumentSymbol[]> {
  try {
    const outline = await (StandaloneServices.get(IOutlineModelService) as Outlines).getOrCreate(model, new monaco.CancellationTokenSource().token);
    return outline.asListOfDocumentSymbols().filter((s) => monaco.Range.containsPosition(s.range, at));
  } catch {
    return [];
  }
}

export interface LineChange {
  kind: "new" | "changed" | "deleted";
  /** The lines as they are now; for `deleted` the one it stood below, 0 = at the top. */
  from: number;
  to: number;
}

/** Which lines are different, worked out beside the page. Null = it could not be told. */
export async function changedLines(before: monaco.editor.ITextModel, now: monaco.editor.ITextModel): Promise<LineChange[] | null> {
  try {
    const diff = await (StandaloneServices.get(IEditorWorkerService) as Differ).computeDiff(before.uri, now.uri, { ignoreTrimWhitespace: false, maxComputationTimeMs: 1000, computeMoves: false }, "legacy");
    return (
      diff?.changes.map(({ original: o, modified: m }) => {
        const [none, all] = [m.startLineNumber === m.endLineNumberExclusive, o.startLineNumber === o.endLineNumberExclusive];
        return { kind: none ? "deleted" : all ? "new" : "changed", from: none ? m.startLineNumber - 1 : m.startLineNumber, to: none ? m.startLineNumber - 1 : m.endLineNumberExclusive - 1 };
      }) ?? null
    );
  } catch {
    return null;
  }
}
