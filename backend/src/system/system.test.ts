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
  assert.deepEqual(plan.tries, ["irm https://chatgpt.com/codex/install.ps1 | iex", "winget install --id OpenAI.Codex --exact --source winget --accept-source-agreements --accept-package-agreements", "npm install -g @openai/codex"]);
  assert.match(plan.line!, /^\$done = \$false; foreach \(\$way in @\(\{ powershell -NoProfile -ExecutionPolicy Bypass -Command \{ irm .* \} \}, \{ winget .* \}, \{ npm .* \}\)\)/);
  assert.match(plan.line!, /Nothing here could install Codex/);
  assert.deepEqual(planInstall(GH, "windows", "powershell", (p) => p === "scoop").tries, ["scoop install gh"]);
});

test("a Mac and Linux take their own ways; with none here it says what to install first", () => {
  assert.deepEqual(planInstall(GH, "mac", "posix", (p) => p === "brew").tries, ["brew install gh"]);
  assert.equal(planInstall(GH, "mac", "posix", (p) => p === "brew").line, "brew install gh", "one way: as its maker wrote it");
  assert.equal(planInstall(GH, "linux", "posix", () => true).line, '(brew install gh) || (sudo apt install -y gh) || echo "Nothing here could install GitHub\'s program. Install it from https://cli.github.com, then press Check again."');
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

test("the lines of the old shellLine: a quoted program and variables, each shell its own way", () => {
  assert.equal(mac.commandLine(["/Applications/Z7 Code.app/claude", "auth", "login"], {}, "posix"), "'/Applications/Z7 Code.app/claude' auth login");
  assert.equal(windows.commandLine(["x y.exe", "a"], { K: "v" }, "cmd"), 'set "K=v" && "x y.exe" a');
  assert.equal(windows.commandLine(["echo", "it's"], {}, "powershell"), "& echo 'it''s'");
  assert.equal(mac.withVars("codex login", { CODEX_HOME: "/Users/a/codex home" }, "posix"), "env CODEX_HOME='/Users/a/codex home' codex login");
  assert.equal(windows.withVars("codex login", {}, "powershell"), "codex login");
  assert.equal(windows.shellKind("C:\\Program Files\\PowerShell\\7\\pwsh.exe"), "powershell");
  assert.equal(mac.shellKind("/bin/zsh"), "posix");
});

test("only the ways of this system, the same line once, and a way meant for one system stays there", () => {
  const app: Installable = { name: "X", page: "https://x", ways: [{ via: "script", posix: "sh x", powershell: "irm x | iex" }, { via: "npm", id: "x", on: ["windows"] }, { via: "npm", id: "x" }, { via: "xcode" }] };
  assert.deepEqual(planInstall(app, "mac", "posix", () => true).tries, ["sh x", "npm install -g x", "xcode-select --install"]);
  assert.deepEqual(planInstall(app, "linux", "posix", () => true).tries, ["sh x", "npm install -g x"]);
  assert.deepEqual(planInstall(app, "windows", "powershell", () => true).tries, ["irm x | iex", "npm install -g x"]);
});

test("setting up: terminals, sign-ins and names that differ", () => {
  assert.equal(mac.setup.keychain, true);
  assert.equal(windows.setup.keychain, false);
  assert.equal(mac.setup.keptIn, "the Keychain");
  assert.equal(windows.setup.signals, false);
  assert.equal(windows.setup.programFile("claude"), "claude.exe");
  assert.equal(mac.setup.programFile("claude"), "claude");
  assert.equal(mac.setup.managedMcpFile, "/Library/Application Support/ClaudeCode/managed-mcp.json");
  assert.equal(systemFor("linux").setup.managedMcpFile, "/etc/claude-code/managed-mcp.json");
  assert.equal(windows.setup.python.name, "python");
  assert.equal(windows.setup.python.standIn("C:\\Users\\a\\AppData\\Local\\Microsoft\\WindowsApps\\python.exe"), true);
  assert.deepEqual(mac.setup.python.standIn("/usr/bin/python3"), ["/usr/bin/xcode-select", ["-p"]]);
  assert.equal(mac.setup.python.standIn("/opt/homebrew/bin/python3"), false);
  assert.equal(mac.setup.clearLine("posix"), "\x05\x15");
  assert.equal(windows.setup.clearLine("powershell"), "\x1b");
  assert.equal(windows.setup.baseName("C:\\Windows\\System32\\cmd.exe"), "cmd.exe");
  assert.equal(mac.setup.venvPrograms, "bin");
  assert.equal(windows.setup.venvPrograms, "Scripts");
  assert.deepEqual(mac.setup.quietLineArgs("brew install gh", "posix"), ["-l", "-c", "brew install gh"]);
  assert.equal(mac.setup.appUpdate, "line");
  assert.equal(windows.setup.appUpdate, "installer");
  assert.match(mac.setup.target, /^darwin-/);
  assert.match(windows.setup.target, /^win32-/);
});
