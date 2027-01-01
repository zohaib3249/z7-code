import assert from "node:assert/strict";
import { test } from "node:test";
import { readNetstat } from "./netstat.ts";

test("netstat of Windows: listeners and connections with their process, whatever language the states are in", () => {
  const said = [
    "",
    "Active Connections",
    "",
    "  Proto  Local Address          Foreign Address        State           PID",
    "  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1024",
    "  TCP    127.0.0.1:5400         127.0.0.1:52000        ESTABLISHED     40",
    "  TCP    127.0.0.1:52000        127.0.0.1:5400         HERGESTELLT     77",
    "  TCP    [::1]:5173             [::]:0                 LISTENING       90",
    "  UDP    0.0.0.0:123            *:*                                    999",
    "  TCP    0.0.0.0:0              0.0.0.0:0              LISTENING       0",
  ].join("\r\n");
  assert.deepEqual(readNetstat(said), [
    { pid: 1024, name: "0.0.0.0:135", listens: 135 },
    { pid: 40, name: "127.0.0.1:5400->127.0.0.1:52000", listens: null },
    { pid: 77, name: "127.0.0.1:52000->127.0.0.1:5400", listens: null },
    { pid: 90, name: "[::1]:5173", listens: 5173 },
  ]);
});
