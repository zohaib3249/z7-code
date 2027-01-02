import assert from "node:assert/strict";
import { test } from "node:test";
import { planInstall } from "./install.ts";
import { systemFor } from "./index.ts";
import type { Installable } from "./types.ts";

const mac = systemFor("darwin");
const windows = systemFor("win32");

test("command lines are written for the shell that runs them", () => {
  const claude = "C:\\Program Files\\Z7 Code\\claude.exe";
  assert.equal(windows.commandLine([claude, "auth", "login"], {}, "powershell"), `& '${claude}' auth login`);
  assert.equal(windows.commandLine(["agy", "acp"], { A: "1" }, "powershell"), "$env:A=1; & agy acp");
  assert.equal(mac.commandLine(["agy", "acp"], { A: "1" }, "posix"), "env A=1 agy acp");
  assert.equal(windows.withVars("codex login", { CODEX_HOME: "C:\\a b" }, "powershell"), "$env:CODEX_HOME='C:\\a b'; codex login");
  assert.equal(windows.cdLine("C:\\it's", "powershell"), "Set-Location -LiteralPath 'C:\\it''s'; ");
  assert.equal(mac.cdLine("/a b", "posix"), "cd '/a b' && ");
  assert.deepEqual(windows.runLineArgs("x", "powershell.exe"), ["-NoLogo", "-ExecutionPolicy", "Bypass", "-Command", "x"]);
  assert.equal(windows.shellKind("C:\\Windows\\System32\\cmd.exe"), "cmd");
});

const GH: Installable = { name: "GitHub's program", page: "https://cli.github.com", ways: [{ via: "winget", id: "GitHub.cli" }, { via: "scoop", id: "gh" }, { via: "choco", id: "gh" }, { via: "brew", id: "gh" }, { via: "apt", id: "gh" }] };
const CODEX: Installable = { name: "Codex", page: "https://developers.openai.com/codex", ways: [{ via: "script", posix: "curl -fsSL https://chatgpt.com/codex/install.sh | sh", powershell: "irm https://chatgpt.com/codex/install.ps1 | iex" }, { via: "winget", id: "OpenAI.Codex" }, { via: "npm", id: "@openai/codex" }] };

test("Windows tries every way it has, in order, until one works", () => {
  const plan = planInstall(CODEX, "windows", "powershell", (p) => p === "winget" || p === "npm");
  assert.deepEqual(plan.tries, ["irm https://chatgpt.com/codex/install.ps1 | iex", "winget install --id OpenAI.Codex --exact --accept-source-agreements --accept-package-agreements", "npm install -g @openai/codex"]);
  assert.match(plan.line!, /^\$done = \$false; foreach \(\$way in @\(\{ irm .* \}, \{ winget .* \}, \{ npm .* \}\)\)/);
  assert.match(plan.line!, /Nothing here could install Codex/);
  assert.deepEqual(planInstall(GH, "windows", "powershell", (p) => p === "scoop").tries, ["scoop install gh"]);
});

test("a Mac and Linux take their own ways; with none here it says what to install first", () => {
  assert.deepEqual(planInstall(GH, "mac", "posix", (p) => p === "brew").tries, ["brew install gh"]);
  assert.equal(planInstall(GH, "mac", "posix", (p) => p === "brew").line, '(brew install gh) || echo "Nothing here could install GitHub\'s program. Install it from https://cli.github.com, then press Check again."');
  assert.deepEqual(planInstall(GH, "linux", "posix", (p) => p === "apt" || p === "brew").tries, ["brew install gh", "sudo apt install -y gh"]);
  const none = planInstall(GH, "windows", "powershell", () => false);
  assert.equal(none.line, null);
  assert.match(none.note!, /first install App Installer from the Microsoft Store/);
});

test("paths", () => {
  assert.equal(windows.isFullPath("C:\\x"), true);
  assert.equal(windows.isFullPath("\\\\server\\x"), true);
  assert.equal(windows.isFullPath("x\\y"), false);
  assert.equal(mac.isFullPath("/x"), true);
  assert.ok(windows.installedFolders("C:\\Users\\a", { LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local" }).includes("C:\\Users\\a\\AppData\\Local\\Microsoft\\WinGet\\Links"));
  assert.equal(windows.name, "Windows");
  assert.equal(mac.fileManager, "Finder");
  assert.equal(windows.hasFence, false);
});
