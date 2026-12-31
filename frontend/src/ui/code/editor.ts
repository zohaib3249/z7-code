import { editorLook } from "../../logic/editorLook.ts";
import { later } from "../later.tsx";

type Editor = typeof import("./monaco.ts") & { beforeSave: (threadId: string, path: string) => Promise<void> };

export const TextFile = later(() => import("./TextFile.tsx").then((m) => m.TextFile));

let loading: Promise<void> | undefined;
let editor: Editor | undefined;

/** The text editor is by far the biggest part of the app. It comes by itself, so the list of files and the terminal never wait for it. */
export function loadEditor(): Promise<void> {
  loading ??= Promise.all([import("./monaco.ts"), import("./language.ts"), TextFile.load(), import("./added.ts")]).then(([loaded, language]) => void (editor = { ...loaded, beforeSave: (threadId, path) => language.beforeSave(threadId, path, { fix: editorLook().saveFix, format: editorLook().saveFormat }) }));
  // Asked again the next time.
  loading.catch(() => (loading = undefined));
  return loading;
}

/** Only after `loadEditor`. */
export const editorNow = (): Editor => editor!;
