// Parts of the editor it brings along without describing them. Checked with monaco-editor 0.58; look at `inside.ts` after an update.
declare module "monaco-editor/editor/standalone/browser/standaloneServices.js" {
  export const StandaloneServices: { get(service: unknown): unknown };
}
declare module "monaco-editor/editor/contrib/documentSymbols/browser/outlineModel.js" {
  export const IOutlineModelService: unknown;
}
declare module "monaco-editor/editor/common/services/editorWorker.js" {
  export const IEditorWorkerService: unknown;
}
