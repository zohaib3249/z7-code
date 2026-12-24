import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A throwaway data folder for one test file. Never the real ~/.z7-code. */
export function tempHome(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "z7-test-"));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true, /* Something may still be writing its last file. */ maxRetries: 5 }) };
}
