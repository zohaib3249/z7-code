import { later } from "../later.tsx";

type Editor = typeof import("./monaco.ts");

export const TextFile = later(() => import("./TextFile.tsx").then((m) => m.TextFile));

let loading: Promise<void> | undefined;
let editor: Editor | undefined;

/** The text editor is by far the biggest part of the app. It comes by itself, so the list of files and the terminal never wait for it. */
export function loadEditor(): Promise<void> {
  loading ??= Promise.all([import("./monaco.ts"), TextFile.load()]).then(([loaded]) => void (editor = loaded));
  // Asked again the next time.
  loading.catch(() => (loading = undefined));
  return loading;
}

/** Only after `loadEditor`. */
export const editorNow = (): Editor => editor!;
