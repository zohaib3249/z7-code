// A command an agent runs can say it is the page. Where it was started from gives it away.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { startTestServer, TestClient } from "../test/wsHarness.ts";

test("the page may, a program without an address may not, and one that Z7 Code started may not even with the page's address", async (t) => {
  const s = await startTestServer();
  t.after(async () => {
    await s.server.close();
    await s.runs.shutdown();
    await s.work.stop();
  });
  const origin = `http://127.0.0.1:${s.server.port}`;
  const params = { threadId: "nope", path: "a", kind: "file" as const };
  const ask = async (headers?: Record<string, string>) => {
    const c = await TestClient.open(s.url(), headers);
    c.send({ t: "req", id: "1", method: "code.create", params });
    const r = await c.waitFor((m) => m.t === "res");
    c.close();
    return JSON.stringify(r);
  };
  assert.match(await ask(), /Only the page of Z7 Code/);
  assert.doesNotMatch(await ask({ origin }), /Only the page/);
  const script = `
    import { TestClient } from ${JSON.stringify(new URL("../test/wsHarness.ts", import.meta.url).href)};
    const c = await TestClient.open(${JSON.stringify(s.url())}, { origin: ${JSON.stringify(origin)} });
    c.send({ t: "req", id: "1", method: "code.create", params: ${JSON.stringify(params)} });
    console.log(JSON.stringify(await c.waitFor((m) => m.t === "res")));
    process.exit(0);`;
  const { stdout } = await promisify(execFile)("sh", ["-c", `"$0" --experimental-strip-types --input-type=module -e "$1"; exit 0`, process.execPath, script]);
  // On Linux it does not even get as far as asking.
  if (process.platform === "linux") assert.equal(stdout, "");
  else assert.match(stdout, /Only the page of Z7 Code/);
});

test("Windows: a program below the app is caught, one whose parent number was given again is not", async () => {
  const { decide, readWindowsTree } = await import("./peer.ts");
  const { readNetstat } = await import("../lib/netstat.ts");
  const held = readNetstat("  TCP    127.0.0.1:52000        127.0.0.1:5400         ESTABLISHED     30\r\n  TCP    127.0.0.1:52001        127.0.0.1:5400         ESTABLISHED     31\r\n");
  const procs = readWindowsTree(JSON.stringify([
    { ProcessId: 10, ParentProcessId: 4, Name: "node.exe", Created: 1000 },
    { ProcessId: 20, ParentProcessId: 10, Name: "bash.exe", Created: 2000 },
    { ProcessId: 30, ParentProcessId: 20, Name: "curl.exe", Created: 3000 },
    // Its parent ended before the app started, and the app got its number.
    { ProcessId: 31, ParentProcessId: 10, Name: "chrome.exe", Created: 500 },
  ]));
  assert.equal(decide(52000, held, held, procs, 10), true);
  assert.equal(decide(52001, held, held, procs, 10), false);
  assert.equal(decide(52002, held, held, procs, 10), false);
  assert.deepEqual(readWindowsTree('{"ProcessId":4,"ParentProcessId":0,"Name":"System","Created":null}'), [{ pid: 4, parent: 0, name: "System" }]);
});
