import assert from "node:assert/strict";
import { test } from "node:test";
import { heldOnWindows, hostPort, listenersOf, readNetstat, readTasklist } from "./netstat.ts";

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

test("tasklist of Windows: the program of each process", () => {
  const said = ['"System Idle Process","0","Services","0","8 K"', '"postgres.exe","4120","Console","1","21.340 K"', '"node.exe","77","Console","1","40,000 K"', "INFO: nothing"].join("\r\n");
  assert.deepEqual([...readTasklist(said)], [[0, "System Idle Process"], [4120, "postgres.exe"], [77, "node.exe"]]);
});

test("the host and port of an address as netstat writes it", () => {
  assert.deepEqual(hostPort("0.0.0.0:5432"), { host: "0.0.0.0", port: 5432 });
  assert.deepEqual(hostPort("[::1]:5173"), { host: "::1", port: 5173 });
});

test("the ports of some processes on Windows, each once, named by their program", async () => {
  const runs: string[] = [];
  const found = await heldOnWindows(async (program, args) => {
    runs.push(`${program} ${args.join(" ")}`);
    if (program.endsWith("netstat.exe")) return { code: 0, stdout: "  TCP    0.0.0.0:5173   0.0.0.0:0   LISTENING   90\r\n  TCP    [::]:5173   [::]:0   LISTENING   90\r\n  TCP    127.0.0.1:9229   0.0.0.0:0   LISTENING   91\r\n  TCP    127.0.0.1:5173   127.0.0.1:50000   ESTABLISHED   90\r\n  TCP    0.0.0.0:135   0.0.0.0:0   LISTENING   1024\r\n" };
    return { code: 0, stdout: '"node.exe","90","Console","1","1 K"\r\n"Node.EXE","91","Console","1","1 K"\r\n' };
  }, "D:\\Win");
  assert.deepEqual(runs.sort(), ["D:\\Win\\System32\\netstat.exe -ano", "D:\\Win\\System32\\tasklist.exe /FO CSV /NH"]);
  assert.deepEqual([...listenersOf(found.held, found.names, [90, 91])], [[5173, "node"], [9229, "Node"]]);
  // netstat that can't be asked: nothing is known.
  const none = await heldOnWindows(() => Promise.reject(new Error("gone")));
  assert.deepEqual(none.held, []);
});
