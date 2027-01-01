import assert from "node:assert/strict";
import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { bytesIn } from "./diskUse.ts";

test("bytesIn adds up the files, once each, and leaves out what it is told", async () => {
  const at = mkdtempSync(join(tmpdir(), "z7-disk-"));
  try {
    writeFileSync(join(at, "a"), "x".repeat(100));
    mkdirSync(join(at, "sub/deep"), { recursive: true });
    writeFileSync(join(at, "sub/deep/b"), "x".repeat(50));
    linkSync(join(at, "sub/deep/b"), join(at, "sub/b-again"));
    mkdirSync(join(at, "sub/node_modules"));
    writeFileSync(join(at, "sub/node_modules/c"), "x".repeat(1000));
    mkdirSync(join(at, "copies"));
    writeFileSync(join(at, "copies/d"), "x".repeat(2000));
    symlinkSync(join(at, "copies"), join(at, "link"));
    assert.equal(await bytesIn(at), 3150);
    assert.equal(await bytesIn(at, { skipNames: ["node_modules"], skipPaths: [join(at, "copies")] }), 150);
    assert.equal(await bytesIn(join(at, "nothing-here")), 0);
  } finally {
    rmSync(at, { recursive: true, force: true });
  }
});
