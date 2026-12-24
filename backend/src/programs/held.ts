import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { join } from "node:path";

// What the app starts never opens a window: no Terminal, no editor, no browser. The lock (lib/lock.ts) forbids it; these
// stand in for the programs scripts use for it, so it is also known that one wanted to, and that it holds without the lock.

const OPENERS = ["open", "osascript", "code", "code-insiders", "cursor", "windsurf", "subl", "xdg-open", "gnome-terminal", "x-terminal-emulator", "konsole", "xterm", "iterm", "wezterm", "kitty", "alacritty", "ghostty"];
const EDITORS: Record<string, string> = { code: "VS Code", "code-insiders": "VS Code", cursor: "Cursor", windsurf: "Windsurf", subl: "Sublime Text" };
const STAND_IN = `#!/bin/sh
# Put here by Z7 Code: what it starts opens no windows.
said="$*"
if [ "\${0##*/}" = osascript ] && [ ! -t 0 ]; then
  case " $said" in *" -e"*) ;; *) said="$said $(head -c 4000)" ;; esac
fi
[ -n "$Z7_HELD" ] && printf '%s\\t%s\\n' "\${0##*/}" "$(printf '%s' "$said" | tr '\\n\\t' '  ' | head -c 4000)" >> "$Z7_HELD"
echo "Opening another window is switched off here. The output stays in Z7 Code." >&2
exit 1
`;

/** The folder that goes first in PATH. */
export function standIns(dataDir: string): string {
  const at = join(dataDir, "bin", "no-windows");
  for (const name of OPENERS) {
    const file = join(at, name);
    if (existsSync(file) && readFileSync(file, "utf8") === STAND_IN) continue;
    mkdirSync(at, { recursive: true });
    writeFileSync(file, STAND_IN);
    chmodSync(file, 0o755);
  }
  return at;
}

/** What one start wanted to open. */
export class Held {
  private readonly file = join(tmpdir(), `z7-held-${randomUUID()}`);
  private readonly names = new Set<string>();
  readonly env = { Z7_HELD: this.file };

  /** What it says when macOS stopped it, as it called the real program by its full path. */
  heard(line: string): void {
    const m = /LSOpenURLs\w*\(\) failed (?:for the application (\S.*?\.app)\b)?/.exec(line) ?? /execution error: (?:(.+?) got an error: .*|.*)\(-(?:54|600|1743)\)/.exec(line);
    if (m) this.names.add(nameOf(m[1]));
  }

  /** In words: "Terminal", "a page in the browser". */
  list(): string[] {
    try {
      if (existsSync(this.file)) for (const line of readFileSync(this.file, "utf8").split("\n")) if (line !== "") this.names.add(wanted(line));
    } catch {
      // still being written
    }
    // With a name for one of them, "another app" says nothing more.
    return [...this.names].filter((n) => n !== OTHER || this.names.size === 1);
  }

  end(): void {
    rmSync(this.file, { force: true });
  }
}

const OTHER = "another app";
const nameOf = (app: string | undefined) => (app === undefined ? OTHER : app.split("/").at(-1)!.replace(/\.app$/, "").slice(0, 60));

/** Only the name: the rest of the line can hold anything. */
function wanted(line: string): string {
  const [program = "", said = ""] = line.split("\t");
  if (EDITORS[program]) return EDITORS[program];
  if (program === "osascript") return [...said.matchAll(/application\s+(?:id\s+)?"([^"]{1,60})"/g)].map((m) => m[1]!).find((n) => n !== "System Events") ?? OTHER;
  const app = /(?:^|\s)-\w*a\s+("?)([^"-][^"]*?)\1(?:\s+(?:-|https?:|\/|\.)|$)/.exec(said)?.[2];
  if (app) return nameOf(app);
  if (/\bhttps?:|localhost/.test(said)) return "a page in the browser";
  return program === "open" || program === "xdg-open" ? "a file or folder" : "Terminal";
}
