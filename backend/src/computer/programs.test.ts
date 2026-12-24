import { test } from "node:test";
import assert from "node:assert/strict";
import { appOf, type Mac, nameOf, Programs, readPorts } from "./programs.ts";

const DAY = "Wed Dec 23 10:13:11 2026";
const row = (pid: number, parent: number, path: string, { uid = 501, kb = 1000, day = DAY } = {}) => ({ pid, line: `${pid} ${parent} ${uid} 1.0 ${kb} ${day}     ${path}` });

/** A made-up Mac: what is ended is gone, unless it is in `stays`. */
function setup({ stays = [] as number[], quits = true, again = null as null | ReturnType<typeof row> } = {}) {
  const w = {
    did: [] as string[],
    rows: [
      row(1, 0, "/sbin/launchd", { uid: 0 }),
      row(10, 1, "/Applications/Notes Plus.app/Contents/MacOS/Notes Plus", { kb: 5000 }),
      row(11, 10, "/Applications/Notes Plus.app/Contents/Frameworks/Helper.app/Contents/MacOS/Helper"),
      row(12, 1, "/Applications/Notes Plus.app/Contents/Frameworks/crash_handler"),
      row(20, 1, "/opt/homebrew/opt/redis/bin/redis-server 127.0.0.1:6379"),
      row(30, 1, "/usr/libexec/secd"),
      row(31, 1, "/opt/other/daemon", { uid: 0 }),
      row(40, 1, "/Applications/Term.app/Contents/MacOS/Term"),
      row(41, 40, "-zsh"),
      row(42, 41, "node"),
      row(43, 42, "/x/claude"),
      row(49, 41, "npm run dev"),
      row(50, 49, "/usr/local/bin/node", { kb: 4000 }),
      row(60, 1, "/System/Applications/Weather.app/Contents/PlugIns/W.appex/Contents/MacOS/W", { kb: 9000 }),
      row(61, 41, "tiny"),
    ],
  };
  const drop = (pid: number) => {
    if (stays.includes(pid)) return;
    w.rows = w.rows.filter((r) => r.pid !== pid);
    if (again) w.rows.push(again);
  };
  const mac: Mac = {
    read: async (command, args) => {
      if (command.endsWith("/ps")) return args[0] === "-axo" ? w.rows.map((r) => r.line).join("\n") : "50 /usr/local/bin/node /home/me/shop/server.js --token=SECRET";
      if (command.endsWith("/lsof")) return "p20\nf6\nn127.0.0.1:6379\nf7\nn[::1]:6379\np50\nf1\nn*:3000\n";
      if (command.endsWith("/launchctl")) return "PID\tStatus\tLabel\n20\t0\thomebrew.mxcl.redis\n30\t0\tcom.apple.secd\n10\t0\tapplication.plus.notes.1\n";
      if (command.endsWith("/lsappinfo")) return ' 1) "Notes Plus" ASN:\n    bundle path="/Applications/Notes Plus.app"\n    pid = 10 type="Foreground" \n 2) "Term" ASN:\n    bundle path="/Applications/Term.app"\n    pid = 40 type="Foreground" \n';
      return "output volume:40, input volume:50, alert volume:100, output muted:false";
    },
    act: async (command, args) => {
      w.did.push([command.split("/").at(-1), ...args.filter((a) => !a.includes("ObjC"))].join(" "));
      if (command.endsWith("launchctl")) drop(20);
      if (command.endsWith("osascript") && args.includes("JavaScript")) {
        if (quits) drop(10);
        return true;
      }
      return true;
    },
    signal: (pid, signal) => (w.did.push(`${signal} ${pid}`), drop(pid), true),
    wait: async () => {},
  };
  return { w, p: new Programs(mac, { pid: 42, uid: 501 }) };
}

test("what runs: apps with their helpers, the user's services, nothing of macOS or of others, no secrets", async () => {
  const { programs, volume } = await setup().p.view();
  assert.deepEqual(programs.map((r) => [r.name, r.kind, r.ports, r.service, r.locked !== null]).sort(), [
    ["Notes Plus", "app", [], false, false],
    ["Term", "app", [], false, true],
    ["Z7 Code and its agents", "background", [], false, true],
    ["redis-server", "background", [6379], true, false],
    ["server.js (node)", "background", [3000], false, false],
  ]);
  assert.equal(programs[0]!.memory, 7000 * 1024, "with its helpers, the largest first");
  assert.doesNotMatch(JSON.stringify(programs), /SECRET/);
  assert.deepEqual(volume, { level: 40, muted: false });
});

const idOf = async (p: Programs, name: string) => (await p.view()).programs.find((r) => r.name === name)!.id;

test("an app is asked to quit, and nothing of it is killed", async () => {
  const { w, p } = setup();
  assert.deepEqual(await p.end(await idOf(p, "Notes Plus"), false), { said: "Notes Plus is closed.", gone: true });
  assert.deepEqual(w.did, ["osascript -l JavaScript -e /Applications/Notes Plus.app"]);
});

test("one that asks whether to save still runs, and force ends all of it", async () => {
  const { w, p } = setup({ quits: false });
  const id = await idOf(p, "Notes Plus");
  const asked = await p.end(id, false);
  assert.ok(!asked.gone && /still runs/.test(asked.said));
  assert.equal((await p.end(id, true)).gone, true);
  assert.deepEqual(w.did.slice(1), ["SIGKILL 10", "SIGKILL 12", "SIGKILL 11"]);
});

test("a program ends with all it started", async () => {
  const { w, p } = setup();
  assert.equal((await p.end(await idOf(p, "server.js (node)"), false)).gone, true);
  assert.deepEqual(w.did, ["SIGTERM 49", "SIGTERM 50"]);
});

test("a service is stopped as one, so it doesn't come back at once", async () => {
  const { w, p } = setup();
  const { said, gone } = await p.end(await idOf(p, "redis-server"), false);
  assert.ok(gone && /next sign in/.test(said));
  assert.deepEqual(w.did, ["launchctl bootout gui/501/homebrew.mxcl.redis"]);
});

test("one that comes back is said, one that can't be ended too", async () => {
  const back = setup({ again: row(77, 1, "/usr/local/bin/node") });
  back.w.rows = back.w.rows.filter((r) => r.pid !== 20);
  const id = await idOf(back.p, "server.js (node)");
  // The new one has no script on its command line here, so it is another program.
  assert.equal((await back.p.end(id, true)).gone, true);
  const redis = setup({ again: row(78, 1, "/opt/homebrew/opt/redis/bin/redis-server 127.0.0.1:6379") });
  assert.match((await redis.p.end(await idOf(redis.p, "redis-server"), true)).said, /started it again/);
  const stuck = setup({ stays: [50] });
  await assert.rejects(stuck.p.end(await idOf(stuck.p, "server.js (node)"), true), /could not be ended/);
});

test("Z7 Code itself, what it runs in, and what is gone or got another start time are never ended", async () => {
  const { w, p } = setup();
  await assert.rejects(p.end("z7", true), /cut you off/);
  await assert.rejects(p.end(await idOf(p, "Term"), true), /runs inside/);
  const id = await idOf(p, "server.js (node)");
  w.rows = w.rows.map((r) => (r.pid === 49 ? row(49, 41, "npm run dev", { day: "Thu Dec 24 11:00:00 2026" }) : r));
  assert.deepEqual(await p.end(id, true), { said: "It is not running any more.", gone: true });
  assert.deepEqual(w.did, []);
});

test("the volume takes only a number in range; only apps that are there are opened", async () => {
  const { w, p } = setup();
  await assert.rejects(p.setVolume(101, false));
  await assert.rejects(p.setVolume("5 & do shell script" as never, false));
  await assert.rejects(p.open("/tmp/bad.app"), /not on the computer/);
  assert.deepEqual(w.did, []);
  await p.setVolume(30, true);
  assert.deepEqual(w.did, ["osascript -e set volume output volume 30 output muted true"]);
});

test("names and places", () => {
  assert.equal(appOf("/Library/Frameworks/Python.framework/Versions/3.12/Resources/Python.app/Contents/MacOS/Python"), null);
  assert.equal(appOf("/Applications/A.app/Contents/Frameworks/B Helper.app/Contents/MacOS/B"), "/Applications/A.app");
  assert.equal(nameOf("/usr/bin/python3", "/usr/bin/python3 -m uvicorn app:x --key abc"), "uvicorn (python3)");
  assert.equal(nameOf("node", "node /r/node_modules/.bin/vite --port 1"), "vite (node)");
  assert.equal(nameOf("node", "node -e secret()"), "node");
  assert.equal(nameOf("/Library/Application Support/Some/some-daemon", ""), "some-daemon");
  assert.deepEqual(readPorts("p1\nn*:80\nn[::]:80\np2\nn*:*\n"), new Map([[1, [80]]]));
});
