// One installer for every program the app installs: each system takes the ways it knows, in the given order, keeps
// those it has the tools for, and writes one line for the app's terminal that tries them until one works.
import type { InstallPlan, InstallWay, Installable, ShellKind, SystemId } from "./types.ts";

/** What has to be on this computer for a way, and the words for it. Null = it doesn't work on this system. */
function step(way: InstallWay, id: SystemId): { line: string; needs: string | null; shell: "posix" | "powershell"; script?: true } | null {
  const windows = id === "windows";
  if (way.on && !way.on.includes(id)) return null;
  switch (way.via) {
    case "script":
      if (windows) return way.powershell ? { line: way.powershell, needs: null, shell: "powershell", script: true } : null;
      return way.posix ? { line: way.posix, needs: null, shell: "posix" } : null;
    case "winget":
      // Agreed to beforehand: the user pressed Install, and winget would stop to ask.
      return windows ? { line: `winget install --id ${way.id} --exact --source winget --accept-source-agreements --accept-package-agreements`, needs: "winget", shell: "powershell" } : null;
    case "scoop":
      return windows ? { line: `${way.bucket ? `scoop bucket add ${way.bucket}; ` : ""}scoop install ${way.id}`, needs: "scoop", shell: "powershell" } : null;
    case "choco":
      return windows ? { line: `choco install ${way.id} -y`, needs: "choco", shell: "powershell" } : null;
    case "brew":
      return windows ? null : { line: `brew install ${way.cask ? "--cask " : ""}${way.id}`, needs: "brew", shell: "posix" };
    case "apt":
      return id === "linux" ? { line: `sudo apt install -y ${way.id}`, needs: "apt", shell: "posix" } : null;
    case "xcode":
      // Apple's developer tools, with Git in them: macOS opens its own window for it.
      return id === "mac" ? { line: "xcode-select --install", needs: null, shell: "posix" } : null;
    case "npm":
      return { line: `npm install -g ${way.id}`, needs: "npm", shell: windows ? "powershell" : "posix" };
  }
}

const NEEDS: Record<string, string> = { npm: "Node.js from nodejs.org", winget: "App Installer from the Microsoft Store", brew: "Homebrew from brew.sh", scoop: "Scoop from scoop.sh", choco: "Chocolatey from chocolatey.org", apt: "your system's package manager" };

/** The plan on system `id` with shell `kind`; `has` says if a program is here. */
export function planInstall(what: Installable, id: SystemId, kind: ShellKind, has: (program: string) => boolean): InstallPlan {
  const all = what.ways.map((w) => step(w, id)).filter((s) => s !== null);
  const here = all.filter((s) => s.needs === null || has(s.needs));
  if (here.length === 0) {
    const first = all.find((s) => s.needs !== null);
    return { line: null, tries: [], note: first?.needs ? `To install ${what.name} here, first install ${NEEDS[first.needs] ?? first.needs}, then try again. Or install it from ${what.page}.` : `Install ${what.name} from ${what.page}.` };
  }
  const tries = [...new Set(here.map((s) => s.line))];
  // One way: as its maker wrote it. It says itself what went wrong.
  if (tries.length === 1 && kind !== "cmd") return { line: tries[0]!, tries, note: null };
  const failed = `Nothing here could install ${what.name}. Install it from ${what.page}, then press Check again.`;
  if (kind === "posix") return { line: `${tries.map((t) => `(${t})`).join(" || ")} || echo ${JSON.stringify(failed)}`, tries, note: null };
  if (kind === "powershell") {
    // Each in a script block: one that fails, throws or sets an exit code other than 0 is followed by the next.
    // A maker's script may end with `exit`, which would end this PowerShell too: it runs in one of its own.
    const scripts = new Set(here.filter((s) => s.script).map((s) => s.line));
    const blocks = tries.map((t) => (scripts.has(t) ? `{ powershell -NoProfile -ExecutionPolicy Bypass -Command { ${t} } }` : `{ ${t} }`)).join(", ");
    return { line: `$done = $false; foreach ($way in @(${blocks})) { try { $global:LASTEXITCODE = 0; & $way; if ($? -and $LASTEXITCODE -eq 0) { $done = $true; break } } catch { Write-Host $_ } }; if (-not $done) { Write-Host '${failed.replaceAll("'", "''")}' }`, tries, note: null };
  }
  // cmd: the ways that run in it.
  const inCmd = here.filter((s) => s.needs !== null).map((s) => s.line);
  return inCmd.length === 0 ? { line: null, tries: [], note: `Install ${what.name} from ${what.page}.` } : { line: `${inCmd.join(" || ")} || echo ${failed}`, tries: inCmd, note: null };
}
