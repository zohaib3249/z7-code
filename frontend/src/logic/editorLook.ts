/** How the code editor looks, picked by the user and kept in this browser. */
export interface EditorLook {
  /** Of the letters, in px. */
  size: number;
  /** The whole file, small, beside the text. */
  minimap: boolean;
  /** Null = only where there is little room. */
  wrap: boolean | null;
  /** The heads of the blocks one is in stay at the top. */
  heads: boolean;
  /** Before the names of files: pictures in colour, or grey signs. */
  icons: "colour" | "plain";
  /** Done with a file each time it is saved. */
  saveFix: boolean;
  saveFormat: boolean;
}
export const USUAL: EditorLook = { size: 13, minimap: true, wrap: null, heads: true, icons: "colour", saveFix: false, saveFormat: false };
export const SIZES = { min: 9, max: 28 };
const KEY = "z7:editor";
const bounded = (n: number) => Math.max(SIZES.min, Math.min(SIZES.max, Math.round(n)));

/** Unreadable is the same as nothing picked. */
function parsed(saved: string | null): Partial<Record<keyof EditorLook, unknown>> | null {
  try {
    return JSON.parse(saved ?? "null");
  } catch {
    return null;
  }
}

export function readEditorLook(saved: string | null): EditorLook {
  const is = parsed(saved);
  const flag = (value: unknown, usual: boolean) => (typeof value === "boolean" ? value : usual);
  return { size: typeof is?.size === "number" && Number.isFinite(is.size) ? bounded(is.size) : USUAL.size, minimap: flag(is?.minimap, USUAL.minimap), wrap: typeof is?.wrap === "boolean" ? is.wrap : null, heads: flag(is?.heads, USUAL.heads), icons: is?.icons === "plain" ? "plain" : "colour", saveFix: flag(is?.saveFix, USUAL.saveFix), saveFormat: flag(is?.saveFormat, USUAL.saveFormat) };
}

let look: EditorLook | undefined;
const listeners = new Set<() => void>();
export const editorLook = (): EditorLook => (look ??= readEditorLook(localStorage.getItem(KEY)));
export function setEditorLook(patch: Partial<EditorLook>): void {
  const next = { ...editorLook(), ...patch };
  look = { ...next, size: bounded(next.size) };
  try {
    localStorage.setItem(KEY, JSON.stringify(look));
  } catch {
    // Only not kept.
  }
  for (const tell of [...listeners]) tell();
}
export function onEditorLook(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
