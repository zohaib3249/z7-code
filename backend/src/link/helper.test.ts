import assert from "node:assert/strict";
import { test } from "node:test";
import { systemFor } from "../system/index.ts";
import { helperEnv, readSaid } from "./helper.ts";

test("the helper gets a home of its own, and on Windows what Windows needs for the network", () => {
  assert.deepEqual(helperEnv("/d/net", systemFor("darwin"), { TMPDIR: "/tmp/x", HOME: "/Users/a", TS_AUTHKEY: "secret" }), { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: "/d/net", TMPDIR: "/tmp/x", TS_NO_LOGS_NO_SUPPORT: "true" });
  const w = helperEnv("C:\\z7\\net", systemFor("win32"), { SystemRoot: "C:\\Windows", TEMP: "C:\\t", TMP: "C:\\t", USERPROFILE: "C:\\Users\\a", TS_AUTHKEY: "secret" });
  assert.deepEqual(w, { SystemRoot: "C:\\Windows", windir: "C:\\Windows", PATH: "C:\\Windows\\System32;C:\\Windows", USERPROFILE: "C:\\z7\\net", APPDATA: "C:\\z7\\net", LOCALAPPDATA: "C:\\z7\\net", TEMP: "C:\\t", TMP: "C:\\t", TS_NO_LOGS_NO_SUPPORT: "true" });
  assert.deepEqual(readSaid('{"is":"ready","name":"z7-code.tail1.ts.net"}'), { is: "ready", name: "z7-code.tail1.ts.net" });
});
