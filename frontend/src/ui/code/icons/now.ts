import { useSyncExternalStore } from "react";
import { extras, onExtras } from "../../../logic/extensions.ts";
import { type IconSet } from "../../../logic/fileIcons.ts";
import { editorLook, onEditorLook } from "../../../logic/editorLook.ts";
import { isDark, onTheme } from "../../../logic/theme.ts";

let usual: IconSet | undefined;
let coming: Promise<void> | undefined;
let now: { set: IconSet | null; dark: boolean } | undefined;
const listeners = new Set<() => void>();
const tell = () => {
  now = undefined;
  for (const fn of [...listeners]) fn();
};

function load(): void {
  coming ??= import("./usual.ts").then(
    (m) => ((usual = m.usualIcons), tell()),
    // Asked again with the next list of files.
    () => void (coming = undefined),
  );
}
const read = () => (now ??= { set: editorLook().icons === "plain" ? null : (extras().icons ?? usual ?? null), dark: isDark() });
function listen(fn: () => void): () => void {
  listeners.add(fn);
  load();
  if (listeners.size === 1) offs = [onTheme(tell), onEditorLook(tell), onExtras(tell)];
  return () => {
    listeners.delete(fn);
    if (listeners.size === 0) for (const off of offs.splice(0)) off();
    // What changes while nobody looks is read anew.
    if (listeners.size === 0) now = undefined;
  };
}
let offs: (() => void)[] = [];

/** The pictures for files that are used now; `set` null = the plain ones, or they are still on their way. */
export const useIcons = (): { set: IconSet | null; dark: boolean } => useSyncExternalStore(listen, read);
