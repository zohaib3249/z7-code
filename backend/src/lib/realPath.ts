import { realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** Where it really is, also when it is not there yet: macOS looks at that. */
export function realPath(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return dirname(path) === path ? path : join(realPath(dirname(path)), basename(path));
  }
}
