import assert from "node:assert/strict";
import { test } from "node:test";
import { findProgram, joinPath, pathOf, quoteForCmd, splitPath, startOf, windowsShell, withPath } from "./onWindows.ts";

const files = (...paths: string[]) => (p: string) => paths.map((x) => x.toLowerCase()).includes(p.toLowerCase());
const env = { Path: "C:\\Windows\\System32;C:\\Users\\a\\AppData\\Roaming\\npm;\"C:\\Program Files\\nodejs\"", PATHEXT: ".COM;.EXE;.BAT;.CMD", ComSpec: "C:\\Windows\\system32\\cmd.exe" };

test("PATH is split on ';' on Windows and on ':' elsewhere, whatever its spelling", () => {
  assert.deepEqual(splitPath("/a:/b::/c", "darwin"), ["/a", "/b", "/c"]);
  assert.deepEqual(splitPath("C:\\a;C:\\b", "win32"), ["C:\\a", "C:\\b"]);
  assert.equal(joinPath(["C:\\a", "C:\\b"], "win32"), "C:\\a;C:\\b");
  assert.equal(pathOf({ Path: "C:\\a" }, "win32"), "C:\\a");
  assert.equal(pathOf({ Path: "C:\\a" }, "darwin"), "");
  assert.deepEqual(withPath({ Path: "old", X: "1" }, "new", "win32"), { X: "1", Path: "new" });
  assert.deepEqual(withPath({ PATH: "old" }, "new", "darwin"), { PATH: "new" });
});

test("a command is found with the endings Windows tries, a .cmd before a file without one", () => {
  const exists = files("C:\\Users\\a\\AppData\\Roaming\\npm\\codex", "C:\\Users\\a\\AppData\\Roaming\\npm\\codex.cmd", "C:\\Windows\\System32\\where.exe", "C:\\Program Files\\nodejs\\npm.cmd");
  assert.equal(findProgram("codex", env, "win32", exists), "C:\\Users\\a\\AppData\\Roaming\\npm\\codex.cmd");
  assert.equal(findProgram("where", env, "win32", exists), "C:\\Windows\\System32\\where.exe");
  assert.equal(findProgram("where.exe", env, "win32", exists), "C:\\Windows\\System32\\where.exe");
  assert.equal(findProgram("npm", env, "win32", exists), "C:\\Program Files\\nodejs\\npm.cmd");
  assert.equal(findProgram("gemini", env, "win32", exists), null);
  assert.equal(findProgram("/usr/bin/git", { PATH: "/usr/bin" }, "darwin", files("/usr/bin/git")), "/usr/bin/git");
  assert.equal(findProgram("git", { PATH: "/bin:/usr/bin" }, "darwin", files("/usr/bin/git")), "/usr/bin/git");
});

test("a .cmd runs through cmd.exe, an .exe by its path, and nothing changes elsewhere", () => {
  const exists = files("C:\\Users\\a\\AppData\\Roaming\\npm\\codex.cmd", "C:\\Windows\\System32\\git.exe");
  assert.deepEqual(startOf("codex", ["exec", "--json"], { PATH: "/x" }, "darwin", exists), { command: "codex", args: ["exec", "--json"], verbatim: false });
  assert.deepEqual(startOf("git", ["status"], env, "win32", exists), { command: "C:\\Windows\\System32\\git.exe", args: ["status"], verbatim: false });
  assert.deepEqual(startOf("nothere", ["a"], env, "win32", exists), { command: "nothere", args: ["a"], verbatim: false });
  const s = startOf("codex", ["exec", "a b"], env, "win32", exists);
  assert.equal(s.command, "C:\\Windows\\system32\\cmd.exe");
  assert.equal(s.verbatim, true);
  assert.deepEqual(s.args.slice(0, 3), ["/d", "/s", "/c"]);
  assert.equal(s.args[3], '"C:\\Users\\a\\AppData\\Roaming\\npm\\codex.cmd ^^^"exec^^^" ^^^"a^^^ b^^^""');
});

test("nothing in an argument can start another command in cmd.exe", () => {
  assert.equal(quoteForCmd("a&b"), '^"a^&b^"');
  assert.equal(quoteForCmd('say "hi"'), '^"say^ \\^"hi\\^"^"');
  assert.equal(quoteForCmd("C:\\dir\\"), '^"C:\\dir\\\\^"');
  assert.equal(quoteForCmd("%PATH%"), '^"^%PATH^%^"');
  // Every special character has a ^ before it, once more for a .cmd that reads it again.
  for (const arg of ["a|b", "a>b", "(x)", "!x!", "a^b", "a;b"]) {
    const once = quoteForCmd(arg);
    assert.ok(!/(^|[^^])[|>()!;&]/.test(once), once);
    assert.equal(quoteForCmd(arg, true), once.replace(/([()\][%!^"`<>&|;, *?])/g, "^$1"));
  }
});

test("the terminal shell on Windows: PowerShell 7, else Windows PowerShell, else cmd.exe", () => {
  const e = { Path: "C:\\Program Files\\PowerShell\\7;C:\\Windows\\System32\\WindowsPowerShell\\v1.0", ComSpec: "C:\\Windows\\system32\\cmd.exe" };
  assert.equal(windowsShell(e, files("C:\\Program Files\\PowerShell\\7\\pwsh.exe", "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe")), "C:\\Program Files\\PowerShell\\7\\pwsh.exe");
  assert.equal(windowsShell(e, files("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe")), "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
  assert.equal(windowsShell(e, files()), "C:\\Windows\\system32\\cmd.exe");
});
