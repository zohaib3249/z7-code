import assert from "node:assert/strict";
import { test } from "node:test";
import { readNetstat, readTasklist } from "../../lib/netstat.ts";
import { listeningOnWindows, onePerPort } from "./around.ts";

test("Windows: what listens, from netstat and tasklist, as lsof tells it on a Mac", () => {
  const held = readNetstat(["  TCP    0.0.0.0:5432      0.0.0.0:0   LISTENING   40", "  TCP    [::]:5432         [::]:0      LISTENING   40", "  TCP    [::1]:3306        [::]:0      LISTENING   41", "  TCP    127.0.0.1:5432    127.0.0.1:50000   ESTABLISHED   40", "  TCP    0.0.0.0:1433      0.0.0.0:0   LISTENING   4"].join("\r\n"));
  const names = readTasklist('"postgres.exe","40","Services","0","1 K"\r\n"mysqld.EXE","41","Services","0","1 K"\r\n');
  assert.deepEqual(onePerPort(listeningOnWindows({ held, names })), [
    { host: "127.0.0.1", port: 1433, program: null },
    { host: "::1", port: 3306, program: "mysqld" },
    { host: "127.0.0.1", port: 5432, program: "postgres" },
  ]);
});
