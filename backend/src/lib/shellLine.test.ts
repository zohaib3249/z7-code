import assert from "node:assert/strict";
import { test } from "node:test";
import { commandLine, shellKind, withVarsLine } from "./shellLine.ts";

test("each shell gets its own line: a quoted program runs in PowerShell, variables are set its way", () => {
  const claude = "C:\\Users\\a\\AppData\\Local\\Programs\\Z7 Code\\resources\\z7\\node_modules\\claude.exe";
  assert.equal(commandLine([claude, "auth", "login"], {}, "powershell"), `& '${claude}' auth login`);
  assert.equal(commandLine(["/Applications/Z7 Code.app/claude", "auth", "login"], {}, "posix"), "'/Applications/Z7 Code.app/claude' auth login");
  const vars = { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1", AGY_CLI_DISABLE_AUTO_UPDATE: "true" };
  assert.equal(commandLine(["agy", "acp", "--login"], vars, "powershell"), "$env:AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1; $env:AGY_CLI_DISABLE_AUTO_UPDATE=true; & agy acp --login");
  assert.equal(commandLine(["agy", "acp", "--login"], vars, "posix"), "env AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1 AGY_CLI_DISABLE_AUTO_UPDATE=true agy acp --login");
  assert.equal(commandLine(["x y.exe", "a"], { K: "v" }, "cmd"), 'set "K=v" && "x y.exe" a');
  assert.equal(commandLine(["echo", "it's"], {}, "powershell"), "& echo 'it''s'");
});

test("a maker's own line gets the variables before it", () => {
  assert.equal(withVarsLine("codex login", { CODEX_HOME: "C:\\Users\\a\\codex home" }, "powershell"), "$env:CODEX_HOME='C:\\Users\\a\\codex home'; codex login");
  assert.equal(withVarsLine("codex login", { CODEX_HOME: "/Users/a/codex home" }, "posix"), "env CODEX_HOME='/Users/a/codex home' codex login");
  assert.equal(withVarsLine("codex login", {}, "powershell"), "codex login");
});

test("which shell a terminal runs", () => {
  assert.equal(shellKind("darwin"), "posix");
  assert.equal(shellKind("win32", "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"), "powershell");
  assert.equal(shellKind("win32", "C:\\Program Files\\PowerShell\\7\\pwsh.exe"), "powershell");
  assert.equal(shellKind("win32", "C:\\Windows\\system32\\cmd.exe"), "cmd");
});
