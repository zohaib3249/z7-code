import assert from "node:assert/strict";
import { test } from "node:test";
import { systemFor } from "./index.ts";

const [mac, windows, linux] = [systemFor("darwin"), systemFor("win32"), systemFor("linux")];

test("ssh as each system has it", () => {
  assert.equal(mac.tools.ssh.program, "/usr/bin/ssh");
  assert.equal(linux.tools.ssh.keyscan, "/usr/bin/ssh-keyscan");
  assert.equal(windows.tools.ssh.program, "ssh");
  assert.equal(windows.tools.ssh.sharesSignIn, false);
  assert.equal(linux.tools.ssh.sharesSignIn, true);
  assert.equal(windows.tools.ssh.fileModes, false);
  assert.equal(windows.tools.ssh.nowhere, "NUL");
  assert.equal(mac.tools.ssh.nowhere, "/dev/null");
  assert.equal(windows.tools.ssh.settingsPath("C:\\Users\\a b\\k"), '"C:/Users/a b/k"');
  assert.equal(mac.tools.ssh.settingsPath("/a b/k"), "/a b/k");
});

test("Docker: through a shell or by itself, and its app where there is one", () => {
  assert.equal(windows.tools.docker.throughShell, false);
  assert.equal(linux.tools.docker.throughShell, true);
  assert.deepEqual(windows.tools.docker.folders("C:\\Users\\a", { ProgramFiles: "D:\\Programs" }), ["D:\\Programs\\Docker\\Docker\\resources\\bin"]);
  assert.ok(mac.tools.docker.folders("/Users/a").includes("/Applications/Docker.app/Contents/Resources/bin"));
  assert.ok(!linux.tools.docker.folders("/home/a").some((f) => f.startsWith("/Applications")));
  assert.deepEqual(mac.tools.docker.app({}, (p) => p === "/Applications/OrbStack.app"), { command: "/usr/bin/open", args: ["-g", "-a", "/Applications/OrbStack.app"], waits: true });
  assert.equal(mac.tools.docker.app({}, () => false), null);
  assert.deepEqual(windows.tools.docker.app({ ProgramFiles: "C:\\P" }, () => true), { command: "C:\\P\\Docker\\Docker\\Docker Desktop.exe", args: [], waits: false });
  assert.equal(linux.tools.docker.app({}, () => true), null);
  assert.match(linux.tools.docker.noApp, /Start it the way you usually do/);
});

test("the app's own programs and a bare environment for them", () => {
  assert.equal(windows.tools.fileName("z7-remote"), "z7-remote.exe");
  assert.equal(linux.tools.fileName("z7-remote"), "z7-remote");
  assert.equal(windows.tools.ownPath, true);
  assert.equal(mac.tools.ownPath, false);
  assert.deepEqual(linux.tools.bareEnv("/h", { TMPDIR: "/t", SECRET: "x" }), { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: "/h", TMPDIR: "/t" });
  assert.equal(windows.tools.bareEnv("C:\\h", { SYSTEMROOT: "D:\\Win" }).SystemRoot, "D:\\Win");
});
