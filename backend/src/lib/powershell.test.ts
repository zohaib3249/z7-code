import assert from "node:assert/strict";
import { test } from "node:test";
import { gitBash, openScript, powershellPath, psArgs, psList, psText, shellLine, system32 } from "./powershell.ts";

const files = (...paths: string[]) => (p: string) => paths.map((x) => x.toLowerCase()).includes(p.toLowerCase());
const decoded = (args: string[]) => Buffer.from(args.at(-1)!, "base64").toString("utf16le");

test("PowerShell gets its script encoded, and what comes from outside only as a quoted text", () => {
  const args = psArgs("Get-Date");
  assert.deepEqual(args.slice(0, -1), ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand"]);
  assert.match(decoded(args), /UTF8; Get-Date$/);
  assert.equal(psText("C:\\a b\\it's ‘x’.txt"), "'C:\\a b\\it''s ‘‘x’’.txt'");
  assert.equal(psText("$(rm -r C:\\) & `x`"), "'$(rm -r C:\\) & `x`'");
  assert.match(openScript("C:\\r\\a'b.ts"), /FileName = 'C:\\r\\a''b\.ts'; \$i\.UseShellExecute = \$true/);
});

test("what ConvertTo-Json wrote: one, several or nothing", () => {
  assert.deepEqual(psList('{"a":1}'), [{ a: 1 }]);
  assert.deepEqual(psList('[{"a":1},{"a":2}]'), [{ a: 1 }, { a: 2 }]);
  for (const none of ["", "  ", null, "null", "not json"]) assert.deepEqual(psList(none), []);
});

test("Windows' own programs by their whole path", () => {
  assert.equal(system32("tar.exe", { SystemRoot: "D:\\Win" }), "D:\\Win\\System32\\tar.exe");
  assert.equal(powershellPath({}), "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
});

test("Git's bash is found where Git is, never the one of WSL", () => {
  const env = { ProgramFiles: "C:\\Program Files", Path: "C:\\Windows\\System32;D:\\Tools\\Git\\cmd" };
  assert.equal(gitBash(env, files("C:\\Program Files\\Git\\bin\\bash.exe")), "C:\\Program Files\\Git\\bin\\bash.exe");
  assert.equal(gitBash(env, files("D:\\Tools\\Git\\cmd\\git.exe", "D:\\Tools\\Git\\bin\\bash.exe")), "D:\\Tools\\Git\\bin\\bash.exe");
  assert.equal(gitBash({ Path: "E:\\G\\mingw64\\bin" }, files("E:\\G\\mingw64\\bin\\git.exe", "E:\\G\\bin\\bash.exe")), "E:\\G\\bin\\bash.exe");
  assert.equal(gitBash(env, files("C:\\Windows\\System32\\bash.exe")), null);
  assert.equal(gitBash({ CLAUDE_CODE_GIT_BASH_PATH: "F:\\bash.exe" }, files("F:\\bash.exe")), "F:\\bash.exe");
});

test("a line of shell: sh elsewhere, Git's bash on Windows, else PowerShell", () => {
  assert.deepEqual(shellLine("echo hi", "/bin/sh", "darwin"), ["/bin/sh", ["-c", "echo hi"]]);
  assert.deepEqual(shellLine("echo hi", "/bin/sh", "win32", { ProgramFiles: "C:\\PF" }, files("C:\\PF\\Git\\bin\\bash.exe")), ["C:\\PF\\Git\\bin\\bash.exe", ["-c", "echo hi"]]);
  const [program, args] = shellLine("echo hi", "/bin/sh", "win32", { SystemRoot: "C:\\W" }, files());
  assert.equal(program, "C:\\W\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
  assert.match(decoded(args), /echo hi$/);
});

test("OpenCode's commands never get the key: a script on a Mac, BASH_ENV with Git's bash on Windows", async () => {
  const { keyless } = await import("../providers/others/programs.ts");
  const { systemFor } = await import("../system/index.ts");
  const mac = keyless("/own", systemFor("darwin"));
  assert.equal(mac.shell, "/own/shell/zsh");
  assert.match(mac.files["/own/shell/zsh"]!, /^#!\/bin\/sh\nunset \w+\nexec \/bin\/zsh "\$@"\n$/);
  const win = keyless("/own", systemFor("win32"), () => "C:\\Git\\bin\\bash.exe");
  assert.equal(win.shell, "C:\\Git\\bin\\bash.exe");
  assert.equal(win.env.BASH_ENV, "/own/shell/first.sh");
  assert.match(Object.values(win.files)[0]!, /^unset \w+\n$/);
  assert.deepEqual(keyless("/own", systemFor("win32"), () => null), { env: {}, files: {} });
});
