import assert from "node:assert/strict";
import { test } from "node:test";
import { PROVIDER_IDS } from "../../../shared/providers.ts";
import { findProgram } from "../lib/onWindows.ts";
import { planInstall } from "../system/install.ts";
import { type System, systemFor } from "../system/index.ts";
import { installCommand, installStep, withInstalled } from "./install.ts";

/** A system of that kind, where `has` says which installers are here. */
function fake(platform: "darwin" | "linux" | "win32", has: (program: string) => boolean): System {
  const real = systemFor(platform);
  const kind = platform === "win32" ? "powershell" : "posix";
  return { ...real, shellKind: () => kind, installPlan: (what) => planInstall(what, real.id, kind, has) };
}
const all = () => true;
const none = () => false;
const only = (...programs: string[]) => (p: string) => programs.includes(p);

test("on a Mac and on Linux every program has its maker's line alone, as before, and Cursor's is only shown", () => {
  for (const platform of ["darwin", "linux"] as const) {
    for (const has of [all, none]) {
      for (const id of PROVIDER_IDS) {
        const step = installStep(id, fake(platform, has));
        assert.equal(step.shell, "terminal");
        assert.equal(step.says, undefined, id);
        assert.equal(step.runs, id !== "cursor", id);
        assert.deepEqual(step.tries, [step.command], id);
        assert.doesNotMatch(step.command, /\birm\b|iex|winget|scoop|choco|\|\|/, id);
      }
    }
  }
  assert.equal(installCommand("claude", fake("darwin", all)), "curl -fsSL https://claude.ai/install.sh | bash");
  assert.equal(installCommand("codex", fake("darwin", all)), "curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_NON_INTERACTIVE=1 sh");
  assert.equal(installCommand("gemini", fake("linux", none)), "npm install -g @google/gemini-cli");
});

test("on Windows each program tries every way there is, the maker's script first", () => {
  for (const id of PROVIDER_IDS) {
    const step = installStep(id, fake("win32", all));
    assert.equal(step.shell, "powershell", id);
    assert.doesNotMatch(step.command, /\| *(ba)?sh\b|curl /, id);
    assert.equal(step.runs, id !== "cursor", id);
  }
  const W = "--exact --source winget --accept-source-agreements --accept-package-agreements";
  assert.deepEqual(installStep("claude", fake("win32", all)).tries, ["irm https://claude.ai/install.ps1 | iex", `winget install --id Anthropic.ClaudeCode ${W}`, "npm install -g @anthropic-ai/claude-code", "scoop install claude-code", "choco install claude-code -y"]);
  assert.deepEqual(installStep("codex", fake("win32", all)).tries, ["$env:CODEX_NON_INTERACTIVE='1'; irm https://chatgpt.com/codex/install.ps1 | iex", `winget install --id OpenAI.Codex ${W}`, "npm install -g @openai/codex", "scoop install codex", "choco install codex -y"]);
  assert.deepEqual(installStep("cursor", fake("win32", all)).tries, ["irm 'https://cursor.com/install?win32=true' | iex", "scoop install cursor-cli"]);
  assert.deepEqual(installStep("gemini", fake("win32", all)).tries, ["npm install -g @google/gemini-cli", "choco install gemini-cli -y"]);
  assert.deepEqual(installStep("antigravity", fake("win32", all)).tries, ["irm https://antigravity.google/cli/install.ps1 | iex", `winget install --id Google.AntigravityCLI ${W}`, "scoop install antigravity-cli", "choco install antigravity-cli -y"]);
  assert.deepEqual(installStep("grok", fake("win32", all)).tries, ["irm https://x.ai/cli/unified/install.ps1 | iex", `winget install --id xAI.GrokBuild ${W}`, "scoop install grok-cli"]);
  assert.deepEqual(installStep("opencode", fake("win32", all)).tries, [`winget install --id Anomaly.OpenCode ${W}`, "npm install -g @opencode/cli", "scoop install opencode", "choco install opencode -y"]);
  // The script runs in a PowerShell of its own: an `exit` in it would end the one that tries the next way.
  assert.match(installCommand("claude", fake("win32", all)), /^\$done = \$false; foreach \(\$way in @\(\{ powershell -NoProfile -ExecutionPolicy Bypass -Command \{ irm https:\/\/claude\.ai\/install\.ps1 \| iex \} \}, \{ winget install --id Anthropic\.ClaudeCode .* \}, \{ npm install -g @anthropic-ai\/claude-code \}/);
});

test("on Windows only the installers that are here are tried", () => {
  assert.deepEqual(installStep("codex", fake("win32", none)).tries, ["$env:CODEX_NON_INTERACTIVE='1'; irm https://chatgpt.com/codex/install.ps1 | iex"]);
  assert.equal(installCommand("codex", fake("win32", none)), "$env:CODEX_NON_INTERACTIVE='1'; irm https://chatgpt.com/codex/install.ps1 | iex", "one way: as its maker wrote it");
  assert.equal(installCommand("api", fake("win32", only("npm"))), "npm install -g @opencode/cli");
  assert.deepEqual(installStep("opencode", fake("win32", only("scoop", "choco"))).tries, ["scoop install opencode", "choco install opencode -y"]);
});

test("without npm, a program only npm installs gets Node.js installed first", () => {
  const step = installStep("gemini", fake("win32", only("winget")));
  assert.equal(step.command, "winget install --id OpenJS.NodeJS.LTS --exact --source winget --accept-source-agreements --accept-package-agreements");
  assert.equal(step.runs, true);
  assert.match(step.says ?? "", /Node\.js.*first.*Check again/);
  assert.deepEqual(installStep("gemini", fake("win32", only("scoop"))).tries, ["scoop install nodejs-lts"]);
  assert.deepEqual(installStep("gemini", fake("win32", only("choco"))).tries, ["choco install gemini-cli -y"], "Chocolatey has Gemini itself");
  const nothing = installStep("opencode", fake("win32", none));
  assert.equal(nothing.runs, false);
  assert.equal(nothing.command, "");
  assert.match(nothing.says ?? "", /first install App Installer.*opencode\.ai/);
});

test("Windows finds installed programs where each installer puts them", () => {
  const windows = systemFor("win32");
  const env = { Path: "C:\\Windows\\System32", LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local", APPDATA: "C:\\Users\\a\\AppData\\Roaming", ProgramFiles: "C:\\Program Files", PATHEXT: ".COM;.EXE;.BAT;.CMD" };
  const folders = windows.installedFolders("C:\\Users\\a", env);
  for (const f of ["C:\\Users\\a\\.local\\bin", "C:\\Users\\a\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin", "C:\\Users\\a\\AppData\\Local\\agy\\bin", "C:\\Users\\a\\AppData\\Roaming\\npm", "C:\\Users\\a\\scoop\\shims", "C:\\Program Files\\nodejs"]) assert.ok(folders.includes(f), f);
  const path = withInstalled(env, "C:\\Users\\a", windows);
  assert.ok(path.startsWith("C:\\Windows\\System32;"), "what was there stays first");
  assert.equal(path.split(";").length, folders.length + 1);
  const files = ["C:\\Users\\a\\AppData\\Roaming\\npm\\gemini.cmd", "C:\\Users\\a\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin\\codex.exe"];
  const exists = (p: string) => files.some((f) => f.toLowerCase() === p.toLowerCase());
  assert.equal(findProgram("gemini", { ...env, Path: path }, "win32", exists), files[0]);
  assert.equal(findProgram("codex", { ...env, Path: path }, "win32", exists), files[1]);
});

test("a folder already in PATH is not added twice, whatever its case on Windows", () => {
  const path = withInstalled({ Path: "c:\\users\\a\\.local\\bin" }, "C:\\Users\\a", systemFor("win32"));
  assert.equal(path.toLowerCase().split(";").filter((f) => f === "c:\\users\\a\\.local\\bin").length, 1);
  assert.equal(withInstalled({ PATH: "/usr/bin:/h/.local/bin" }, "/h", systemFor("darwin")), "/usr/bin:/h/.local/bin:/h/.opencode/bin:/h/.grok/bin");
});
