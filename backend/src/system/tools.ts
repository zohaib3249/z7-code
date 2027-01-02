// Programs of the user the app drives itself, ssh and Docker, and the app's own helper programs: where they are, and
// what each system's version of them can do.
import { existsSync } from "node:fs";
import { posix, win32 } from "node:path";
import { envOf } from "../lib/onWindows.ts";
import type { SystemId } from "./types.ts";

export interface SshSide {
  /** ssh itself. A full path where the system has it at a fixed place: an app started from the Dock has no PATH of the user's. */
  readonly program: string;
  readonly keyscan: string;
  /** One sign-in carries many commands (ControlMaster). Windows' ssh has no sockets for that: there each command signs in by itself. */
  readonly sharesSignIn: boolean;
  /** Files have an owner and modes for others, and ssh refuses a key others can read. Windows' ssh looks at who may read it itself. */
  readonly fileModes: boolean;
  /** The file that is always empty: "/dev/null", "NUL". */
  readonly nowhere: string;
  /** A file as ssh's settings take it. */
  settingsPath(path: string): string;
}

export interface DockerSide {
  /** Commands go through /bin/sh. Windows has none: docker.exe is run with its arguments. */
  readonly throughShell: boolean;
  /** Folders its program may be in, which an app started from the Dock or the Start menu does not know. */
  folders(home: string, env?: NodeJS.ProcessEnv): string[];
  /** How its app is started, when it is here. Null = not here, or this system has no app for it. */
  app(env?: NodeJS.ProcessEnv, exists?: (path: string) => boolean): { command: string; args: string[]; waits: boolean } | null;
  /** Said when `app` is null. */
  readonly noApp: string;
}

export interface ToolsSide {
  /** The app has the user's own PATH from the start (Windows). Elsewhere one started from the Dock or a menu has a short one, and the user's login shell is asked. */
  readonly ownPath: boolean;
  /** The file name of one of the app's own programs: "z7-remote.exe" on Windows. */
  fileName(name: string): string;
  /** An environment with nothing of the user's in it, only what a program needs to start, and `home` for its home. */
  bareEnv(home: string, env?: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
  readonly ssh: SshSide;
  readonly docker: DockerSide;
}

/** Docker Desktop for Windows. */
const winDocker = (env: NodeJS.ProcessEnv) => win32.join(envOf(env, "ProgramFiles") ?? "C:\\Program Files", "Docker", "Docker");
const MAC_APPS = ["/Applications/Docker.app", "/Applications/OrbStack.app"];

export function makeTools(id: SystemId): ToolsSide {
  const windows = id === "windows";
  return {
    ownPath: windows,
    fileName: (name) => (windows ? `${name}.exe` : name),
    bareEnv(home, env = process.env) {
      if (!windows) return { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: home, TMPDIR: env.TMPDIR };
      // Windows needs its own folders for the network to work at all.
      const root = envOf(env, "SystemRoot") ?? "C:\\Windows";
      return { SystemRoot: root, windir: root, PATH: `${root}\\System32;${root}`, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TEMP: env.TEMP, TMP: env.TMP };
    },
    ssh: windows
      ? { program: "ssh", keyscan: "ssh-keyscan", sharesSignIn: false, fileModes: false, nowhere: "NUL", settingsPath: (path) => `"${path.replaceAll("\\", "/")}"` }
      : { program: "/usr/bin/ssh", keyscan: "/usr/bin/ssh-keyscan", sharesSignIn: true, fileModes: true, nowhere: "/dev/null", settingsPath: (path) => path },
    docker: {
      throughShell: !windows,
      folders(home, env = process.env) {
        if (windows) return [win32.join(winDocker(env), "resources", "bin")];
        // Its own app, Homebrew and the usual places.
        const all = ["/usr/local/bin", "/opt/homebrew/bin", posix.join(home, ".docker/bin"), "/Applications/Docker.app/Contents/Resources/bin", posix.join(home, ".orbstack/bin"), posix.join(home, ".rd/bin")];
        return id === "mac" ? all : all.filter((f) => !f.startsWith("/Applications") && !f.startsWith("/opt/homebrew"));
      },
      app(env = process.env, exists = existsSync) {
        if (windows) {
          const app = win32.join(winDocker(env), "Docker Desktop.exe");
          return exists(app) ? { command: app, args: [], waits: false } : null;
        }
        if (id !== "mac") return null;
        const app = MAC_APPS.find((a) => exists(a));
        return app === undefined ? null : { command: "/usr/bin/open", args: ["-g", "-a", app], waits: true };
      },
      noApp: {
        mac: "The app Docker was not found on this Mac. Start Docker the way you usually do, then refresh.",
        windows: "Docker Desktop was not found on this computer. Start Docker the way you usually do, then refresh.",
        linux: "Z7 Code can’t start Docker on Linux. Start it the way you usually do, with Docker Desktop or as a service of the system, then refresh.",
      }[id],
    },
  };
}
