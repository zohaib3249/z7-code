import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { helpersIn, unpackArgs } from "./helpers.ts";

const dir = mkdtempSync(join(tmpdir(), "z7-helpers-"));
after(() => rmSync(dir, { recursive: true, force: true }));

test("Windows gets Ruff as a .zip with ruff.exe, and Oxlint's part for Windows, each with its sum", () => {
  const h = helpersIn(dir, "win32-x64") as unknown as Record<"ruff" | "oxlint", { program: string; parts: { from: string; sum: string; zip?: boolean; to: string }[] }>;
  assert.equal(h.ruff.program, "ruff.exe");
  assert.deepEqual(h.ruff.parts, [{ from: "https://github.com/astral-sh/ruff/releases/download/0.17.8/ruff-x86_64-pc-windows-msvc.zip", sum: "sha256:ed862f3aa59beac013c20006dc283b2b8db9ffe2eae04d2fbe36e2ada9c2bed0", to: ".", zip: true }]);
  assert.match(h.oxlint.parts[1]!.from, /binding-win32-x64-msvc-1\.100\.0\.tgz$/);
  assert.match(h.oxlint.parts[1]!.sum, /^sha512-SZuxZp/);
  assert.equal((helpersIn(dir, "darwin-arm64") as unknown as { ruff: { program: string } }).ruff.program, "ruff");
});

test("a .zip is unpacked as it is, a .tgz without its outer folder", { skip: process.platform === "win32" }, () => {
  const src = join(dir, "src");
  mkdirSync(src);
  writeFileSync(join(src, "ruff.exe"), "x");
  execFileSync("zip", ["-q", join(dir, "0.zip"), "ruff.exe"], { cwd: src });
  const into = join(dir, "into");
  mkdirSync(into);
  execFileSync("tar", unpackArgs(join(dir, "0.zip"), true), { cwd: into });
  assert.ok(existsSync(join(into, "ruff.exe")));
  assert.deepEqual(unpackArgs("a.tgz", false), ["-xzf", "a.tgz", "--strip-components", "1"]);
});
