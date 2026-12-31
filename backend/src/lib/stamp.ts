import { statSync, type Stats } from "node:fs";

/** A clock that ticks slowly gives two changes the same time. */
const JUST_NOW_MS = 100;

export interface Stamp {
  /** Another one = it was changed. Of a folder: something in it came, went or was renamed. "" = it is not there. */
  text: string;
  /** Changed a moment ago: another change could go unseen, so what is read now is not to be kept. */
  fresh: boolean;
}

/** Tells without reading whether a file or folder is still the same. Taken before it is read. */
export function stampOf(path: string): Stamp {
  let s: Stats | undefined;
  try {
    s = statSync(path, { throwIfNoEntry: false });
  } catch {
    // may not be looked at
  }
  if (s && !s.isFile() && !s.isDirectory()) return { text: `${s.ino}`, fresh: false };
  return s ? { text: `${s.ino} ${s.size} ${s.mtimeMs} ${s.ctimeMs}`, fresh: Date.now() - Math.max(s.mtimeMs, s.ctimeMs) < JUST_NOW_MS } : { text: "", fresh: false };
}
