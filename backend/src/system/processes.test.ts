import assert from "node:assert/strict";
import { test } from "node:test";
import { systemFor } from "./index.ts";
import { listeningOfSs, readSs } from "./processes.ts";
import type { Run } from "./processes.ts";

const [mac, windows, linux] = [systemFor("darwin"), systemFor("win32"), systemFor("linux")];

const SS_LISTEN = [
  'LISTEN 0      244        127.0.0.1:5432       0.0.0.0:*    users:(("postgres",pid=812,fd=6))',
  "LISTEN 0      4096         0.0.0.0:22         0.0.0.0:*",
  'LISTEN 0      511            [::1]:5173          [::]:*    users:(("node",pid=900,fd=21))',
  "LISTEN 0      4096   127.0.0.53%lo:53         0.0.0.0:*",
  'LISTEN 0      511                *:3306             *:*    users:(("my sql",pid=7,fd=3))',
].join("\n");

test("Linux: what ss says waits for connections, with names only for the user's own", () => {
  assert.deepEqual(listeningOfSs(SS_LISTEN), [
    { host: "127.0.0.1", port: 5432, program: "postgres" },
    { host: "0.0.0.0", port: 22, program: null },
    { host: "::1", port: 5173, program: "node" },
    { host: "127.0.0.53", port: 53, program: null },
    { host: "*", port: 3306, program: "my sql" },
  ]);
  assert.deepEqual(readSs("ESTAB 0 0 127.0.0.1:52000 127.0.0.1:25432 users:((\"psql\",pid=9,fd=3))")[0], { state: "ESTAB", local: "127.0.0.1:52000", peer: "127.0.0.1:25432", program: "psql", pid: 9 });
});

const runs = (answers: Record<string, string | null>): { run: Run; asked: string[] } => {
  const asked: string[] = [];
  const run: Run = async (program, args) => {
    asked.push(program.split(/[\\/]/).at(-1)!);
    const out = answers[program.split(/[\\/]/).at(-1)!];
    return out === null || out === undefined ? { code: null, stdout: "", missing: true } : { code: 0, stdout: out };
  };
  return { run, asked };
};

test("each system asks its own programs for the ports in use", async () => {
  const l = runs({ ss: SS_LISTEN });
  assert.equal((await linux.processes.listening(l.run))?.length, 5);
  assert.deepEqual(l.asked, ["ss"]);
  assert.equal(await linux.processes.listening(runs({}).run), null);

  const m = runs({ lsof: "p1\ncpostgres\nn127.0.0.1:5432\n" });
  assert.deepEqual(await mac.processes.listening(m.run), [{ host: "127.0.0.1", port: 5432, program: "postgres" }]);

  const w = runs({ "netstat.exe": "  TCP    0.0.0.0:5432    0.0.0.0:0    LISTENING    22\r\n", "tasklist.exe": '"postgres.exe","22","Services","0","9 K"\r\n' });
  assert.deepEqual(await windows.processes.listening(w.run), [{ host: "0.0.0.0", port: 5432, program: "postgres" }]);
  // netstat could not be asked: nothing is known, not "nothing listens".
  assert.equal(await windows.processes.listening(runs({ "tasklist.exe": "" }).run), null);
});

test("who is at the other end of a connection to a port", async () => {
  const w = runs({ "netstat.exe": "  TCP    127.0.0.1:61000   127.0.0.1:25432    ESTABLISHED   22\r\n", "tasklist.exe": '"dbeaver.exe","22","Console","1","1 K"\r\n' });
  assert.equal(await windows.processes.programAt("127.0.0.1", 61000, 25432, w.run), "dbeaver.exe");
  assert.equal(await windows.processes.programAt("127.0.0.1", 61001, 25432, w.run), null);
  const l = runs({ ss: 'ESTAB 0 0 127.0.0.1:61000 127.0.0.1:25432 users:(("dbeaver",pid=999999999,fd=3))\nESTAB 0 0 127.0.0.1:25432 127.0.0.1:61000 users:(("node",pid=5,fd=9))' });
  // Its file can't be read (no such process here), so its name alone.
  assert.equal(await linux.processes.programAt("127.0.0.1", 61000, 25432, l.run), "dbeaver");
  assert.equal(await linux.processes.programAt("127.0.0.1", 25432, 61000, runs({ ss: "" }).run), null);
  const m = runs({ lsof: "p30\ncpsql\nn127.0.0.1:61000->127.0.0.1:25432\n", ps: "/opt/homebrew/bin/psql\n" });
  assert.equal(await mac.processes.programAt("127.0.0.1", 61000, 25432, m.run), "psql /opt/homebrew/bin/psql");
  assert.deepEqual(m.asked, ["lsof", "ps"]);
});

test("the look for ws/peer.ts: lsof and ps, or netstat and PowerShell", async () => {
  const w = runs({ "netstat.exe": "  TCP    127.0.0.1:52000   127.0.0.1:5400    ESTABLISHED   30\r\n", "powershell.exe": '[{"ProcessId":30,"ParentProcessId":10,"Name":"curl.exe","Created":3000}]' });
  const seen = await windows.processes.peerLook(52000, 5310, w.run);
  assert.deepEqual(seen.direct, [{ pid: 30, name: "127.0.0.1:52000->127.0.0.1:5400", listens: null }]);
  assert.deepEqual(seen.procs, [{ pid: 30, parent: 10, name: "curl.exe", created: 3000 }]);
  const m = runs({ lsof: "p30\nn127.0.0.1:52000->127.0.0.1:5400\n", ps: "  30    10 /usr/bin/curl\n" });
  const look = await mac.processes.peerLook(52000, 5310, m.run);
  assert.deepEqual(look.direct, [{ pid: 30, name: "127.0.0.1:52000->127.0.0.1:5400" }]);
  assert.deepEqual(look.procs, [{ pid: 30, parent: 10, name: "curl" }]);
  assert.equal(mac.processes.childHolds(52000, () => true, [1]), false);
  assert.equal(windows.processes.childHolds(52000, () => true, [1]), false);
});

test("only a Mac closes single ports to agents", () => {
  assert.equal(mac.closesPorts, true);
  assert.equal(windows.closesPorts, false);
  assert.equal(linux.closesPorts, false);
});
