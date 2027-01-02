import assert from "node:assert/strict";
import { test } from "node:test";
import { envBin, envProgram, systemPython, upTo } from "./environment.ts";

test("the programs of a Python environment: bin elsewhere, Scripts with .exe on Windows", () => {
  assert.equal(envBin("/r/.venv", "darwin"), "/r/.venv/bin");
  assert.equal(envProgram("/r/.venv", "python", "linux"), "/r/.venv/bin/python");
  assert.match(envProgram("/r/.venv", "python", "win32"), /\.venv[\\/]Scripts[\\/]python\.exe$/);
  assert.equal(systemPython("darwin"), "python3");
  assert.equal(systemPython("win32"), "python");
});

test("up from a folder to the top one, and no further", () => {
  assert.deepEqual([...upTo("/r", "/r/a/b")], ["/r/a/b", "/r/a", "/r"]);
  assert.deepEqual([...upTo("/r", "/other")], ["/other"]);
});
