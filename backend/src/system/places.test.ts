import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { systemFor } from "./index.ts";
import { fromProc, listeningInodes } from "./ports.ts";

const [mac, windows, linux] = [systemFor("darwin"), systemFor("win32"), systemFor("linux")];
const WIN = { ProgramFiles: "C:\\Program Files", "ProgramFiles(x86)": "C:\\Program Files (x86)", LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local", APPDATA: "C:\\Users\\a\\AppData\\Roaming", SystemRoot: "C:\\Windows" };

test("a Python environment keeps its programs in bin, on Windows in Scripts with .exe", () => {
  assert.equal(mac.places.envBin("/r/.venv"), "/r/.venv/bin");
  assert.equal(linux.places.envProgram("/r/.venv", "pytest"), "/r/.venv/bin/pytest");
  assert.equal(windows.places.envProgram("C:\\r\\.venv", "python"), "C:\\r\\.venv\\Scripts\\python.exe");
  assert.equal(mac.places.pythonName, "python3");
  assert.equal(windows.places.pythonName, "python");
  assert.equal(windows.places.programFile("node"), "node.exe");
  assert.equal(windows.places.programFile("npm.cmd"), "npm.cmd");
  assert.deepEqual(windows.places.programFiles("npm", { PATHEXT: ".EXE;.CMD" }), ["npm.exe", "npm.cmd"]);
  assert.deepEqual(mac.places.programFiles("npm"), ["npm"]);
});

test("where Node, Python, Java and Go are looked for, as each system installs them", () => {
  const places = (s: typeof mac, kind: "node" | "python" | "java" | "go") => s.places.runtimePlaces(kind, s === windows ? "C:\\Users\\a" : "/home/a", ["/usr/bin"], WIN);
  assert.ok(places(windows, "node").includes("C:\\Program Files\\nodejs\\node.exe"));
  assert.ok(places(windows, "python").some((p) => typeof p !== "string" && p.in === "C:\\Users\\a\\AppData\\Local\\Programs\\Python" && p.then === "python.exe"));
  assert.ok(places(windows, "python").some((p) => typeof p !== "string" && p.in === "C:\\Users\\a\\AppData\\Roaming\\uv\\python"));
  assert.ok(places(linux, "java").some((p) => typeof p !== "string" && p.in === "/usr/lib/jvm"));
  assert.ok(places(linux, "go").includes("/usr/local/go/bin/go"));
  // A Mac keeps Homebrew's and the Library's.
  assert.ok(places(mac, "java").some((p) => typeof p !== "string" && p.in === "/Library/Java/JavaVirtualMachines"));
  assert.ok(!places(linux, "java").some((p) => typeof p !== "string" && p.in.startsWith("/Library")));
  assert.deepEqual(mac.places.usualFolders(), ["/opt/homebrew/bin", "/opt/homebrew/sbin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"]);
  assert.ok(windows.places.usualFolders(WIN).includes("C:\\Windows\\System32"));
});

test("browsers: Chrome for all or for this user first on Windows, then Edge, which is always there", () => {
  assert.deepEqual(windows.places.browserPlaces("C:\\Users\\a", WIN), [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Users\\a\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  ]);
  assert.deepEqual(windows.places.browserPlaces("C:\\Users\\a", {}), []);
  assert.equal(mac.places.browserPlaces("/Users/a")[0], "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
  assert.ok(linux.places.browserPlaces("/home/a").includes("/snap/bin/chromium"));
});

test("workflows: stand-ins only for what the system lacks, and the shells of GitHub's Windows runners", () => {
  assert.deepEqual(Object.keys(mac.places.standIns()).sort(), ["apt", "apt-get", "corepack", "nproc", "sha256sum", "sudo"]);
  assert.deepEqual(Object.keys(linux.places.standIns()).sort(), ["apt", "apt-get", "corepack", "sudo"]);
  assert.doesNotMatch(linux.places.standIns()["apt-get"]!, /not Linux|Homebrew/);
  assert.match(windows.places.standIns()["apt-get"]!, /winget/);
  assert.match(mac.places.standIns()["apt-get"]!, /Homebrew/);
  assert.equal(windows.places.stepShells().cmd, "cmd /D /E:ON /V:OFF /S /C CALL {0}");
  assert.equal(windows.places.stepShells().python, "python {0}");
  assert.equal(mac.places.stepShells().powershell, undefined);
  assert.equal(windows.places.runsShebang, false);
  assert.deepEqual(windows.places.bashFolders("C:\\Program Files\\Git\\bin\\bash.exe"), ["C:\\Program Files\\Git\\bin", "C:\\Program Files\\Git\\usr\\bin", "C:\\Program Files\\Git\\mingw64\\bin"]);
  assert.deepEqual(mac.places.bashFolders("/bin/bash"), []);
  assert.equal(windows.places.bashPath("C:\\Users\\a\\bin"), "/c/Users/a/bin");
  assert.equal(mac.places.bashPath("/Users/a"), "/Users/a");
});

test("a program stands in for another: a .cmd and a script for Git's bash on Windows", () => {
  const files = windows.places.linkFiles("C:\\Program Files\\Z7 Code\\node.exe", "pytest", ["C:\\data\\.finder.mjs", "pytest"]);
  assert.equal(files["pytest.cmd"], '@"C:\\Program Files\\Z7 Code\\node.exe" "C:\\data\\.finder.mjs" "pytest" %*\r\n');
  assert.equal(files.pytest, "#!/bin/sh\nexec 'C:/Program Files/Z7 Code/node.exe' C:/data/.finder.mjs pytest \"$@\"\n");
  assert.deepEqual(Object.keys(mac.places.linkFiles("/bin/x", "y")), ["y"]);
  const dir = mkdtempSync(join(tmpdir(), "z7-link-"));
  try {
    mac.places.programLink("/usr/bin/env", dir, "env2", ["FOO=1"]);
    assert.equal(readFileSync(join(dir, "env2"), "utf8"), '#!/bin/sh\nexec /usr/bin/env FOO=1 "$@"\n');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("shells for one line, and VS Code's name for the system", () => {
  assert.deepEqual(mac.places.lineWords("npm test", "/bin/zsh"), ["/bin/zsh", "-c", "npm test"]);
  assert.deepEqual(windows.places.lineWords("npm test", "C:\\x\\pwsh.exe"), ["C:\\x\\pwsh.exe", "-NoLogo", "-NoProfile", "-Command", "npm test"]);
  assert.deepEqual(windows.places.lineWords("npm test", "C:\\Windows\\System32\\cmd.exe"), ["C:\\Windows\\System32\\cmd.exe", "/d", "/s", "/c", "npm test"]);
  assert.equal(mac.places.scriptShell({ SHELL: "/usr/bin/fish" }, (p) => p === "/bin/bash"), "/bin/bash");
  assert.equal(mac.places.scriptShell({ SHELL: "/bin/zsh" }, () => true), "/bin/zsh");
  assert.deepEqual([mac.places.editorKey, windows.places.editorKey, linux.places.editorKey], ["osx", "windows", "linux"]);
});

test("words for this computer, and variables for a program's own home and temp", () => {
  assert.equal(`${mac.places.theComputer}'s own Python`, "The Mac's own Python");
  assert.equal(`${linux.places.theComputer}'s own Python`, "This computer's own Python");
  assert.equal(`${windows.places.theComputer}'s own Python`, "This PC's own Python");
  assert.match(mac.places.cantRead("/x"), /System Settings/);
  assert.doesNotMatch(windows.places.cantRead("C:\\x"), /System Settings/);
  assert.equal(mac.places.installExample("node"), ", for example with “brew install node”");
  assert.equal(windows.places.installExample("node"), "");
  assert.deepEqual(windows.places.tempVars("C:\\t"), { TMPDIR: "C:\\t", TEMP: "C:\\t", TMP: "C:\\t" });
  assert.deepEqual(mac.places.tempVars("/t"), { TMPDIR: "/t" });
  assert.deepEqual(windows.places.homeVars("C:\\h"), { HOME: "C:\\h", USERPROFILE: "C:\\h" });
  assert.equal(windows.places.basicPath, "");
  assert.equal(mac.places.basicPath, "/usr/bin:/bin");
  assert.equal(windows.places.hasProcessGroups, false);
});

test("on a Mac git is the real one behind Apple's stand-in, the one xcode-select picked", () => {
  const files = new Set(["/usr/bin/git", "/Applications/Xcode.app/Contents/Developer/usr/bin/git", "/opt/homebrew/bin/git"]);
  const exists = (p: string) => files.has(p);
  assert.equal(mac.places.gitProgram({ PATH: "/usr/bin:/bin" }, () => "/Applications/Xcode.app/Contents/Developer", exists), "/Applications/Xcode.app/Contents/Developer/usr/bin/git");
  assert.equal(mac.places.gitProgram({ PATH: "/opt/homebrew/bin:/usr/bin" }, () => "", exists), "/opt/homebrew/bin/git");
  assert.equal(mac.places.gitProgram({ PATH: "/usr/bin", DEVELOPER_DIR: "/d" }, () => "", exists), "/usr/bin/git");
  assert.equal(windows.places.gitProgram({ PATH: "C:\\Git\\cmd" }), "git");
});

test("Linux: the ports of some processes from /proc, with the name and folder of each", () => {
  const tcp = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n   0: 0100007F:1538 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 4242 1\n   1: 0100007F:9C40 0100007F:1538 01 00000000:00000000 00:00000000 00000000  1000        0 4343 1\n";
  assert.deepEqual([...listeningInodes([tcp])], [["4242", 5432]]);
  const proc = {
    read: (p: string) => (p === "/proc/net/tcp" ? tcp : p === "/proc/7/comm" ? "postgres\n" : ""),
    list: (p: string) => (p === "/proc/7/fd" ? ["0", "5"] : []),
    link: (p: string) => (p === "/proc/7/fd/5" ? "socket:[4242]" : p === "/proc/7/cwd" ? "/srv/db" : "/dev/null"),
  };
  assert.deepEqual(fromProc([7, 8], proc), [{ port: 5432, name: "postgres", cwd: "/srv/db" }]);
});
