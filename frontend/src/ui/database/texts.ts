import type { monaco } from "../code/monaco.ts";

/** The texts of the open tabs: undo belongs to them. Apart from the editor, which is big and comes later. */
export const models = new Map<string, { model: monaco.editor.ITextModel; view: monaco.editor.ICodeEditorViewState | null }>();
export function forgetText(tab: string): void {
  models.get(tab)?.model.dispose();
  models.delete(tab);
}
