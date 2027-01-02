import assert from "node:assert/strict";
import { test } from "node:test";
import { readNetstat, readTasklist } from "../../lib/netstat.ts";
import { programOnWindows } from "./localPort.ts";

test("Windows: who is at the other end of a connection to the port, by the name of its program", () => {
  const held = readNetstat(["  TCP    127.0.0.1:5432    127.0.0.1:61000   ESTABLISHED   10", "  TCP    127.0.0.1:61000   127.0.0.1:5432    ESTABLISHED   22", "  TCP    127.0.0.1:61001   127.0.0.1:5432    ESTABLISHED   23"].join("\r\n"));
  const names = readTasklist('"z7.exe","10","Console","1","1 K"\r\n"dbeaver.exe","22","Console","1","1 K"\r\n');
  assert.equal(programOnWindows({ held, names }, 61000, 5432), "dbeaver.exe");
  // Its process is gone from the list meanwhile, or nobody is there.
  assert.equal(programOnWindows({ held, names }, 61001, 5432), null);
  assert.equal(programOnWindows({ held, names }, 62000, 5432), null);
});
