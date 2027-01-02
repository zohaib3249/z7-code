// Where programs are on each system, how one stands in for another, and the shells scripts run in.
import { chmodSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join, posix, win32 } from "node:path";
import { envOf, windowsShell } from "../lib/onWindows.ts";
import { gitBash, psArgs, powershellPath, shellLine } from "../lib/powershell.ts";
import type { SystemId } from "./types.ts";

export type RuntimeKind = "node" | "python" | "java" | "go";
/** A program's path, or in each folder of `in` whose name fits `only`, the file `then` ("" = that folder itself). */
export type Place = string | { in: string; then: string; only?: RegExp };

/** In each folder of `folder` whose name fits `only`, the file `then`. */
const each = (folder: string, then: string, only?: RegExp): Place => ({ in: folder, then, ...(only ? { only } : {}) });

function macPlaces(kind: RuntimeKind, home: string, folders: readonly string[]): Place[] {
  const h = (p: string) => posix.join(home, p);
  switch (kind) {
    case "node":
      return [...["/opt/homebrew/opt", "/usr/local/opt"].map((d) => each(d, "bin/node", /^node/)), each(h(".nvm/versions/node"), "bin/node"), each(h(".local/share/fnm/node-versions"), "installation/bin/node"), each(h(".local/share/mise/installs/node"), "bin/node"), each(h(".asdf/installs/nodejs"), "bin/node"), each(h(".volta/tools/image/node"), "bin/node")];
    case "python":
      return [
        ...folders.map((d) => each(d, "", /^python3\.\d+$/)),
        ...["/opt/homebrew/opt", "/usr/local/opt"].map((d) => each(d, "libexec/bin/python3", /^python@/)),
        each("/Library/Frameworks/Python.framework/Versions", "bin/python3", /^3/),
        each(h(".pyenv/versions"), "bin/python3"),
        each(h(".local/share/uv/python"), "bin/python3", /^cpython/),
        each(h(".local/share/mise/installs/python"), "bin/python3"),
        each(h(".asdf/installs/python"), "bin/python3"),
      ];
    case "java":
      return [...["/opt/homebrew/opt", "/usr/local/opt"].map((d) => each(d, "libexec/openjdk.jdk/Contents/Home/bin/java", /^openjdk/)), each("/Library/Java/JavaVirtualMachines", "Contents/Home/bin/java"), each(h("Library/Java/JavaVirtualMachines"), "Contents/Home/bin/java")];
    case "go":
      return ["/opt/homebrew/opt", "/usr/local/opt"].map((d) => each(d, "bin/go", /^go(@|$)/));
  }
}

function linuxPlaces(kind: RuntimeKind, home: string, folders: readonly string[]): Place[] {
  const h = (p: string) => posix.join(home, p);
  switch (kind) {
    case "node":
      return [each(h(".nvm/versions/node"), "bin/node"), each(h(".local/share/fnm/node-versions"), "installation/bin/node"), each(h(".local/share/mise/installs/node"), "bin/node"), each(h(".asdf/installs/nodejs"), "bin/node"), each(h(".volta/tools/image/node"), "bin/node"), each("/home/linuxbrew/.linuxbrew/opt", "bin/node", /^node/)];
    case "python":
      return [...folders.map((d) => each(d, "", /^python3\.\d+$/)), each(h(".pyenv/versions"), "bin/python3"), each(h(".local/share/uv/python"), "bin/python3", /^cpython/), each(h(".local/share/mise/installs/python"), "bin/python3"), each(h(".asdf/installs/python"), "bin/python3")];
    case "java":
      return [each("/usr/lib/jvm", "bin/java"), each(h(".sdkman/candidates/java"), "bin/java"), each(h(".local/share/mise/installs/java"), "bin/java")];
    case "go":
      return ["/usr/local/go/bin/go", each("/usr/lib", "bin/go", /^go-/), each(h(".local/share/mise/installs/go"), "bin/go"), each(h("sdk"), "bin/go", /^go/)];
  }
}

function windowsPlaces(kind: RuntimeKind, home: string, env: NodeJS.ProcessEnv): Place[] {
  const w = win32.join;
  const local = envOf(env, "LOCALAPPDATA") ?? w(home, "AppData", "Local");
  const roaming = envOf(env, "APPDATA") ?? w(home, "AppData", "Roaming");
  const programs = [envOf(env, "ProgramFiles") ?? "C:\\Program Files", envOf(env, "ProgramFiles(x86)")].filter((p): p is string => !!p);
  const scoop = envOf(env, "SCOOP") ?? w(home, "scoop");
  switch (kind) {
    case "node":
      return [...programs.map((p) => w(p, "nodejs", "node.exe")), each(envOf(env, "NVM_HOME") ?? w(roaming, "nvm"), "node.exe", /^v\d/), each(w(roaming, "fnm", "node-versions"), "installation\\node.exe"), each(w(local, "Volta", "tools", "image", "node"), "node.exe"), each(w(scoop, "apps"), "current\\node.exe", /^nodejs/)];
    case "python":
      return [each(w(local, "Programs", "Python"), "python.exe", /^Python3/i), ...programs.map((p) => each(p, "python.exe", /^Python3/i)), each(w(roaming, "uv", "python"), "python.exe", /^cpython/), each(w(home, ".pyenv", "pyenv-win", "versions"), "python.exe"), each(w(scoop, "apps"), "current\\python.exe", /^python/)];
    case "java":
      return programs.flatMap((p) => [each(w(p, "Eclipse Adoptium"), "bin\\java.exe"), each(w(p, "Java"), "bin\\java.exe"), each(w(p, "Microsoft"), "bin\\java.exe", /^jdk/), each(w(p, "Zulu"), "bin\\java.exe")]);
    case "go":
      return [...programs.map((p) => w(p, "Go", "bin", "go.exe")), w(scoop, "apps", "go", "current", "bin", "go.exe")];
  }
}

/** Programs workflows expect of Linux, as small scripts. What is there already is left out. */
function standIns(id: SystemId): Record<string, string> {
  const skipped = (name: string, how: string) => `echo "::warning::Left out: ${name} $*. ${how}"`;
  const sudo = 'while :; do case "$1" in -u|-g|-h|-p) shift 2 ;; -*) shift ;; *) break ;; esac; done\n[ $# -eq 0 ] && exit 0\nexec env "$@"';
  if (id === "mac")
    return {
      sudo,
      "apt-get": 'echo "::warning::Left out, as this is not Linux: apt-get $*. If a later step misses a program, install it with Homebrew."',
      apt: 'echo "::warning::Left out, as this is not Linux: apt $*. If a later step misses a program, install it with Homebrew."',
      corepack: "exit 0",
      nproc: "exec getconf _NPROCESSORS_ONLN",
      sha256sum: 'exec shasum -a 256 "$@"',
    };
  // Git for Windows brings nproc and sha256sum; Linux has them anyway.
  const install = id === "windows" ? "Workflows here install nothing on Windows. If a later step misses a program, install it with winget, then run it again." : "Workflows here install nothing on this computer. If a later step misses a program, install it with your package manager, then run it again.";
  return { sudo, "apt-get": skipped("apt-get", install), apt: skipped("apt", install), corepack: "exit 0" };
}

const windows = (id: SystemId) => id === "windows";
const SH = "#!/bin/sh\n";

export function placeParts(id: SystemId) {
  const onWindows = windows(id);
  const slashes = (p: string) => p.replaceAll("\\", "/");
  return {
    /** A script with "#!/bin/sh" in PATH runs as a program. Not on Windows, where bash and sh come with Git. */
    runsShebang: !onWindows,
    /** A program started apart leads a group that one signal ends with all it started. Windows has no groups: its tree is ended. */
    hasProcessGroups: !onWindows,
    /** The x bit and the rest of a file's mode mean something here. */
    hasFileModes: !onWindows,
    /** What VS Code calls this system in launch.json and tasks.json. */
    editorKey: (onWindows ? "windows" : id === "mac" ? "osx" : "linux") as "windows" | "osx" | "linux",
    /** Inside a sentence: "this Mac", "this PC", "this computer". */
    thisComputer: onWindows ? "this PC" : id === "mac" ? "this Mac" : "this computer",
    /** At the start of one: "The Mac", "This PC", "This computer". */
    theComputer: onWindows ? "This PC" : id === "mac" ? "The Mac" : "This computer",
    /** How a whole path begins here, for what the user reads. */
    pathStart: onWindows ? 'starting with a drive like "C:\\" or with "~"' : 'starting with "/" or "~"',
    /** A folder that can't be listed: what the user does about it. */
    cantRead: (path: string): string => (id === "mac" ? `${path} can't be opened. Allow your terminal to read it in System Settings, or pick another folder.` : `${path} can't be opened: your user may not read it. Pick another folder.`),
    /** ", for example with “brew install node”" where the computer has one way everybody uses; else nothing. */
    installExample: (brew: string): string => (id === "mac" ? `, for example with “brew install ${brew}”` : ""),
    /** The PATH a helper of the app starts with, before anything is added: /usr/bin:/bin, nothing on Windows. */
    basicPath: onWindows ? "" : "/usr/bin:/bin",
    /** The variables that name the temp folder: TMPDIR, and on Windows TEMP and TMP, which its programs read. */
    tempVars: (folder: string): Record<string, string> => (onWindows ? { TMPDIR: folder, TEMP: folder, TMP: folder } : { TMPDIR: folder }),
    /** The variables that name the home folder: HOME, and on Windows USERPROFILE, where its programs look. */
    homeVars: (folder: string): Record<string, string> => (onWindows ? { HOME: folder, USERPROFILE: folder } : { HOME: folder }),
    runtimePlaces: (kind: RuntimeKind, home: string, folders: readonly string[], env: NodeJS.ProcessEnv = process.env): Place[] => (onWindows ? windowsPlaces(kind, home, env) : id === "mac" ? macPlaces(kind, home, folders) : linuxPlaces(kind, home, folders)),
    usualFolders(env: NodeJS.ProcessEnv = process.env): string[] {
      if (id === "mac") return ["/opt/homebrew/bin", "/opt/homebrew/sbin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"];
      if (id === "linux") return ["/home/linuxbrew/.linuxbrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin", "/snap/bin"];
      const root = envOf(env, "SystemRoot") ?? "C:\\Windows";
      return [win32.join(root, "System32"), root, win32.join(root, "System32", "Wbem"), win32.join(root, "System32", "WindowsPowerShell", "v1.0")];
    },
    programFile: (name: string): string => (onWindows && win32.extname(name) === "" ? `${name}.exe` : name),
    programFiles(name: string, env: NodeJS.ProcessEnv = process.env): string[] {
      if (!onWindows) return [name];
      const endings = (envOf(env, "PATHEXT") ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean);
      return endings.some((e) => e.toLowerCase() === win32.extname(name).toLowerCase()) ? [name] : endings.map((e) => name + e.toLowerCase());
    },
    envBin: (home: string): string => (onWindows ? win32.join(home, "Scripts") : posix.join(home, "bin")),
    envProgram: (home: string, name: string): string => (onWindows ? win32.join(home, "Scripts", `${name}.exe`) : posix.join(home, "bin", name)),
    pythonName: onWindows ? "python" : "python3",
    browserPlaces(home: string, env: NodeJS.ProcessEnv = process.env): string[] {
      if (onWindows) {
        // Chrome where its installer puts it, for all or for this user, else Edge, which every Windows has.
        const chrome = "Google\\Chrome\\Application\\chrome.exe";
        return [
          ...[envOf(env, "ProgramFiles"), envOf(env, "ProgramFiles(x86)"), envOf(env, "LOCALAPPDATA")].filter((at): at is string => !!at).map((at) => win32.join(at, chrome)),
          ...[envOf(env, "ProgramFiles(x86)"), envOf(env, "ProgramFiles")].filter((at): at is string => !!at).map((at) => win32.join(at, "Microsoft\\Edge\\Application\\msedge.exe")),
        ];
      }
      const linux = ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/microsoft-edge"];
      if (id === "linux") return [...linux, "/usr/bin/google-chrome-stable", "/usr/bin/brave-browser", "/snap/bin/chromium"];
      const apps = ["Google Chrome.app/Contents/MacOS/Google Chrome", "Chromium.app/Contents/MacOS/Chromium", "Microsoft Edge.app/Contents/MacOS/Microsoft Edge", "Brave Browser.app/Contents/MacOS/Brave Browser"];
      return [...["/Applications", posix.join(home, "Applications")].flatMap((at) => apps.map((b) => posix.join(at, b))), ...linux];
    },

    bash: (env: NodeJS.ProcessEnv = process.env): string | null => (onWindows ? gitBash(env) : "/bin/bash"),
    bashFolders(bash: string | null): string[] {
      if (!onWindows || bash === null) return [];
      // Git for Windows: its bash, and `cp`, `tar`, `sha256sum` and the rest beside it.
      const git = win32.dirname(win32.dirname(bash));
      return [win32.dirname(bash), win32.join(git, "usr", "bin"), win32.join(git, "mingw64", "bin")];
    },
    bashPath: (path: string): string => (onWindows ? slashes(path).replace(/^([a-z]):(?=\/|$)/i, (_, d: string) => `/${d.toLowerCase()}`) : path),
    agentShell: (name: "zsh" | "bash", env: NodeJS.ProcessEnv = process.env): string => (onWindows ? (gitBash(env) ?? "bash.exe") : `/bin/${name}`),
    scriptLine: (line: string, unix = "/bin/sh", env: NodeJS.ProcessEnv = process.env): [string, string[]] => shellLine(line, unix, onWindows ? "win32" : "linux", env),
    scriptShell(env: NodeJS.ProcessEnv = process.env, exists: (p: string) => boolean = isFile): string {
      if (onWindows) return windowsShell(env);
      const own = env.SHELL ?? "";
      return /\/(zsh|bash)$/.test(own) && exists(own) ? own : (["/bin/zsh", "/bin/bash", "/bin/sh"].find(exists) ?? "/bin/sh");
    },
    lineWords(line: string, shell: string): string[] {
      if (!onWindows) return [shell, "-c", line];
      if (/^(pwsh|powershell)(\.exe)?$/i.test(win32.basename(shell))) return [shell, "-NoLogo", "-NoProfile", "-Command", line];
      return [shell, "/d", "/s", "/c", line];
    },
    stepShells(): Record<string, string> {
      const all: Record<string, string> = { "": "bash -e {0}", bash: "bash --noprofile --norc -eo pipefail {0}", sh: "sh -e {0}", python: "python3 {0}", pwsh: "pwsh -command . '{0}'" };
      // As GitHub's own Windows runners start them.
      return onWindows ? { ...all, python: "python {0}", powershell: "powershell -command . '{0}'", cmd: "cmd /D /E:ON /V:OFF /S /C CALL {0}" } : all;
    },
    standIns: (): Record<string, string> => standIns(id),
    /**
     * The files that make `name` run `program` with `args` before its own, by their names. A script elsewhere; on Windows,
     * where a script with "#!" runs only in Git's bash, a .cmd for PowerShell and cmd beside it.
     */
    linkFiles(program: string, name: string, args: readonly string[] = []): Record<string, string> {
      if (!onWindows) return { [name]: `${SH}exec ${[program, ...args].map(shWord).join(" ")} "$@"\n` };
      return { [`${name}.cmd`]: `@${[program, ...args].map((w) => `"${w}"`).join(" ")} %*\r\n`, [name]: `${SH}exec ${[program, ...args].map((w) => shWord(slashes(w))).join(" ")} "$@"\n` };
    },
    /** `name` in `folder` runs `program` with `args` before its own: a link where that works, else what `linkFiles` says. */
    programLink(program: string, folder: string, name: string, args: readonly string[] = []): void {
      const to = join(folder, name);
      rmSync(to, { force: true });
      if (!onWindows && args.length === 0) return void symlinkSync(program, to);
      for (const [file, text] of Object.entries(this.linkFiles(program, name, args))) {
        writeFileSync(join(folder, file), text);
        chmodSync(join(folder, file), 0o755);
      }
    },
    /** On a Mac `git` is a small program that first looks for the real one, each time: the real one, when it is found. */
    gitProgram(env: NodeJS.ProcessEnv = process.env, link: (p: string) => string = readlinkSync, exists: (p: string) => boolean = isFile): string {
      if (id !== "mac") return "git";
      const first = (env.PATH ?? "").split(":").find((d) => d !== "" && exists(posix.join(d, "git")));
      if (first === undefined) return "git";
      if (first !== "/usr/bin" || env.DEVELOPER_DIR !== undefined) return posix.join(first, "git");
      let tools = "/Library/Developer/CommandLineTools";
      try {
        tools = link("/var/db/xcode_select_link");
      } catch {
        // Nobody picked another one.
      }
      const at = posix.join(tools, "usr/bin/git");
      return exists(at) ? at : posix.join(first, "git");
    },
    /** PowerShell with this script, for what only PowerShell does on Windows. */
    powershell: (script: string, env: NodeJS.ProcessEnv = process.env): [string, string[]] => [powershellPath(env), psArgs(script)],
  };
}

const shWord = (w: string) => (/^[\w@%+=:,./-]+$/.test(w) ? w : `'${w.replaceAll("'", `'\\''`)}'`);
const isFile = (path: string): boolean => statSync(path, { throwIfNoEntry: false })?.isFile() === true;

export type PlacesSide = ReturnType<typeof placeParts>;
