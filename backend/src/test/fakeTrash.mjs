#!/usr/bin/env node
// Stands in for the Mac's Trash: puts files in $FAKE_TRASH, or throws them away.
import { mkdirSync, renameSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
const to = process.env.FAKE_TRASH;
for (const path of process.argv.slice(2)) {
  if (!to) rmSync(path, { recursive: true });
  else {
    mkdirSync(to, { recursive: true });
    renameSync(path, join(to, `${Date.now()}-${basename(path)}`));
  }
}
