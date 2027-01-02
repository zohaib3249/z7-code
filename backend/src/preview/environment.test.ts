import assert from "node:assert/strict";
import { test } from "node:test";
import { systemFor } from "../system/index.ts";
import { envBin, envProgram, systemPython, upTo } from "./environment.ts";

test("the programs of a Python environment: bin elsewhere, Scripts with .exe on Windows", () => {
  assert.equal(envBin("/r/.venv", systemFor("darwin")), "/r/.venv/bin");
  assert.equal(envProgram("/r/.venv", "python", systemFor("linux")), "/r/.venv/bin/python");
  assert.match(envProgram("C:\\r\\.venv", "python", systemFor("win32")), /^C:\\r\\\.venv\\Scripts\\python\.exe$/);
  assert.equal(systemPython(systemFor("darwin")), "python3");
  assert.equal(systemPython(systemFor("win32")), "python");
});

test("up from a folder to the top one, and no further", () => {
  assert.deepEqual([...upTo("/r", "/r/a/b")], ["/r/a/b", "/r/a", "/r"]);
  assert.deepEqual([...upTo("/r", "/other")], ["/other"]);
});
