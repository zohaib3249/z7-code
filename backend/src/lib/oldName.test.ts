import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dbFile, OLD_DB, OLD_NAME, usualDataDir } from "./oldName.ts";

test("chats from before the app got its name are found, and new ones get the new name", (t) => {
  const home = mkdtempSync(join(tmpdir(), "z7-old-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const [now, old] = [join(home, ".z7-code"), join(home, `.${OLD_NAME}`)];
  assert.equal(usualDataDir(home), now, "a new computer");
  assert.equal(dbFile(now), join(now, "z7.db"));
  mkdirSync(old);
  assert.equal(usualDataDir(home), now, "an old folder without chats says nothing");
  writeFileSync(join(old, OLD_DB), "");
  assert.equal(usualDataDir(home), old);
  assert.equal(dbFile(old), join(old, OLD_DB));
  mkdirSync(now);
  assert.equal(usualDataDir(home), old, "an empty new folder (Electron's own cache) does not win from the old one with the chats");
  writeFileSync(join(now, "z7.db"), "");
  assert.equal(usualDataDir(home), now, "the new folder with its own chats wins");
  writeFileSync(join(old, "z7.db"), "");
  assert.equal(dbFile(old), join(old, "z7.db"));
});
