import assert from "node:assert/strict";
import { test } from "node:test";
import { PROVIDER_IDS } from "../../../shared/providers.ts";
import { findProgram } from "../lib/onWindows.ts";
import { installCommand, installedFolders, installStep, withInstalled } from "./install.ts";

const all = () => true;
const none = () => false;
const only = (...programs: string[]) => (p: string) => programs.includes(p);

test("on a Mac and on Linux every program has a shell line, and Cursor's is only shown", () => {
  for (const platform of ["darwin", "linux"] as const) {
    for (const id of PROVIDER_IDS) {
      const step = installStep(id, platform, none);
      assert.equal(step.shell, "terminal");
      assert.equal(step.says, undefined, id);
      assert.equal(step.runs, id !== "cursor", id);
      assert.doesNotMatch(step.command, /\birm\b|iex|winget/, id);
    }
  }
  assert.equal(installCommand("claude", "darwin"), "curl -fsSL https://claude.ai/install.sh | bash");
  assert.equal(installCommand("gemini", "linux"), "npm install -g @google/gemini-cli");
});

test("on Windows every program has a PowerShell line, never one for bash", () => {
  for (const id of PROVIDER_IDS) {
    const step = installStep(id, "win32", all);
    assert.equal(step.shell, "powershell", id);
    assert.doesNotMatch(step.command, /\| *(ba)?sh\b|curl /, id);
    assert.equal(step.runs, id !== "cursor", id);
  }
  assert.equal(installCommand("claude", "win32", all), "irm https://claude.ai/install.ps1 | iex");
  assert.equal(installCommand("codex", "win32", all), "irm https://chatgpt.com/codex/install.ps1 | iex");
  assert.equal(installCommand("grok", "win32", all), "irm https://x.ai/cli/unified/install.ps1 | iex");
  assert.equal(installCommand("antigravity", "win32", all), "irm https://antigravity.google/cli/install.ps1 | iex");
});

test("OpenCode on Windows: WinGet, else npm, else it says what to install first", () => {
  assert.match(installCommand("opencode", "win32", all), /^winget install --id Anomaly\.OpenCode --exact/);
  assert.equal(installCommand("api", "win32", only("npm")), "npm install -g @opencode/cli");
  const neither = installStep("opencode", "win32", none);
  assert.equal(neither.runs, false);
  assert.match(neither.says ?? "", /WinGet or with npm.*Node\.js.*Check again/);
});

test("Gemini on Windows without npm is not run, and says to install Node.js", () => {
  assert.equal(installStep("gemini", "win32", only("npm")).runs, true);
  const step = installStep("gemini", "win32", none);
  assert.equal(step.runs, false);
  assert.match(step.says ?? "", /Node\.js.*Check again/);
});

test("Windows looks for installed programs where each installer puts them", () => {
  const env = { Path: "C:\\Windows\\System32", LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local", APPDATA: "C:\\Users\\a\\AppData\\Roaming", ProgramFiles: "C:\\Program Files", PATHEXT: ".COM;.EXE;.BAT;.CMD" };
  const folders = installedFolders(env, "C:\\Users\\a", "win32");
  for (const f of [
    "C:\\Users\\a\\.local\\bin",
    "C:\\Users\\a\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin",
    "C:\\Users\\a\\AppData\\Local\\cursor-agent",
    "C:\\Users\\a\\AppData\\Local\\agy\\bin",
    "C:\\Users\\a\\.grok\\bin",
    "C:\\Users\\a\\AppData\\Roaming\\npm",
    "C:\\Users\\a\\AppData\\Local\\Microsoft\\WinGet\\Links",
    "C:\\Users\\a\\scoop\\shims",
    "C:\\Program Files\\nodejs",
  ])
    assert.ok(folders.includes(f), f);
  const path = withInstalled(env, "C:\\Users\\a", "win32");
  assert.ok(path.startsWith("C:\\Windows\\System32;"), "what was there stays first");
  assert.ok(!path.includes(":/") && path.split(";").length === folders.length + 1);
  // What npm put there is found as a .cmd, Codex as an .exe.
  const files = ["C:\\Users\\a\\AppData\\Roaming\\npm\\gemini.cmd", "C:\\Users\\a\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin\\codex.exe"];
  const exists = (p: string) => files.some((f) => f.toLowerCase() === p.toLowerCase());
  assert.equal(findProgram("gemini", { ...env, Path: path }, "win32", exists), files[0]);
  assert.equal(findProgram("codex", { ...env, Path: path }, "win32", exists), files[1]);
});

test("without LOCALAPPDATA and APPDATA Windows takes the usual folders of the user", () => {
  const folders = installedFolders({}, "C:\\Users\\b", "win32");
  assert.ok(folders.includes("C:\\Users\\b\\AppData\\Roaming\\npm"));
  assert.ok(folders.includes("C:\\Users\\b\\AppData\\Local\\agy\\bin"));
});

test("a folder already in PATH is not added twice, whatever its case on Windows", () => {
  const path = withInstalled({ Path: "c:\\users\\a\\.local\\bin" }, "C:\\Users\\a", "win32");
  assert.equal(path.toLowerCase().split(";").filter((f) => f === "c:\\users\\a\\.local\\bin").length, 1);
  assert.equal(withInstalled({ PATH: "/usr/bin:/h/.local/bin" }, "/h", "darwin"), "/usr/bin:/h/.local/bin:/h/.opencode/bin:/h/.grok/bin");
});
