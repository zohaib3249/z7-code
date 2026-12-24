import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";

// Opened from Finder, a program gets a PATH with nothing of the user's in it. So the user's own shell is asked what a
// new terminal would have, as T3 Code does (MIT, © 2026 T3 Tools Inc., docs/licences/t3code.txt:
// apps/desktop/src/shell/DesktopShellEnvironment.ts).

const MARK = "__Z7_ENV__";
const WAIT_MS = 10_000;
/** Only true inside of that shell, or a matter of the app itself. */
const NOT_TAKEN = /^(_|PWD|OLDPWD|SHLVL|TERM.*|ELECTRON_.*|NODE_CHANNEL_.*|__CF.*|XPC_.*)$/;

export function readEnv(out: string): Record<string, string> | null {
  const [, inside] = out.split(MARK);
  if (inside === undefined || out.split(MARK).length < 3) return null;
  const pairs = inside.split("\0").flatMap((line) => {
    const at = line.indexOf("=");
    const name = line.slice(0, at);
    return at > 0 && !NOT_TAKEN.test(name) ? [[name, line.slice(at + 1)] as const] : [];
  });
  return Object.fromEntries(pairs);
}

/** `given` = what the app was opened with. Settings of Z7 Code in there win, all else is as in a new terminal. */
export function joinEnv(given: NodeJS.ProcessEnv, shell: Record<string, string> | null, there: (path: string) => boolean = existsSync): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...given, ...shell };
  for (const [name, value] of Object.entries(given)) if (name.startsWith("Z7_")) env[name] = value;
  const home = env.HOME ?? homedir();
  const usual = ["/opt/homebrew/bin", "/usr/local/bin", join(home, ".local/bin"), join(home, ".bun/bin"), join(home, ".cargo/bin"), "/usr/bin", "/bin", "/usr/sbin", "/sbin"].filter(there);
  env.PATH = [...new Set([...(env.PATH ?? "").split(":").filter(Boolean), ...usual])].join(":");
  // Without it programs in the terminal write other letters than a-z as question marks.
  if (!env.LANG && !env.LC_ALL && !env.LC_CTYPE) env.LC_CTYPE = "en_US.UTF-8";
  return env;
}

export async function shellEnv(given: NodeJS.ProcessEnv = process.env): Promise<NodeJS.ProcessEnv> {
  const shell = given.SHELL || userInfo().shell || "/bin/zsh";
  return joinEnv(given, readEnv(await ask(shell, given)));
}

const ask = (shell: string, env: NodeJS.ProcessEnv): Promise<string> =>
  new Promise((done) => {
    // Apart: a shell that thinks somebody sits in front of it would take the terminal the app was started from.
    const child = spawn(shell, ["-ilc", `printf %s ${MARK}; /usr/bin/env -0; printf %s ${MARK}`], { env, detached: true, stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    const end = () => {
      clearTimeout(timer);
      child.stdout.destroy();
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {
        // Already gone.
      }
      done(out);
    };
    const timer = setTimeout(end, WAIT_MS);
    child.stdout.setEncoding("utf8").on("data", (text: string) => {
      out += text;
      if (out.split(MARK).length > 2) end();
    });
    child.on("error", end);
    child.on("exit", () => setTimeout(end, 100));
  });
