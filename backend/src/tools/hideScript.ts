import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const made = new Set<string>();
/** One program without words after it, as Claude Code wants it. It lies in the app's folder, where no agent can write. */
export function hideScript(dataDir: string): string {
  const at = join(dataDir, "hide-values.sh");
  if (!made.has(at)) {
    mkdirSync(dataDir, { recursive: true });
    const q = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;
    writeFileSync(at, `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ${q(process.execPath)} --no-warnings ${q(join(import.meta.dirname, "hideRun.ts"))} "$1"\n`, { mode: 0o700 });
    chmodSync(at, 0o700);
    made.add(at);
  }
  return at;
}
