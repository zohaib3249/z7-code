import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { NETWORK_FOLDER } from "../lib/lock.ts";

/** Built from `remote/`; the Mac app and the Windows app have it at the same place. */
export const HELPER = join(import.meta.dirname, "../../../remote/bin", process.platform === "win32" ? "z7-remote.exe" : "z7-remote");
const NAME = "z7-code";
const AGAIN_MS = [2_000, 5_000, 15_000, 60_000];

export interface Said {
  is: "starting" | "sign-in" | "approve" | "names-off" | "certificate" | "ready" | "problem";
  url?: string;
  name?: string;
  text?: string;
}

/** Said by the helper, so it is looked at like anything from outside. */
export function readSaid(line: string): Said | null {
  let m: Said;
  try {
    m = JSON.parse(line) as Said;
  } catch {
    return null;
  }
  switch (m?.is) {
    case "starting":
    case "approve":
    case "names-off":
    case "certificate":
      return { is: m.is };
    case "problem":
      return { is: "problem", text: String(m.text ?? "") };
    case "sign-in":
      return typeof m.url === "string" && /^https:\/\/[a-z0-9.-]+\/[\w\-./?=&%]*$/i.test(m.url) ? { is: "sign-in", url: m.url } : null;
    case "ready":
      return typeof m.name === "string" && /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(m.name) ? { is: "ready", name: m.name } : null;
    default:
      return null;
  }
}

/** Nothing of ours or the user's settings for Tailscale comes along: its home is its own folder. Windows needs its own folder for the network to work at all. */
export function helperEnv(dir: string, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  if (platform !== "win32") return { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: dir, TMPDIR: env.TMPDIR, TS_NO_LOGS_NO_SUPPORT: "true" };
  const root = env.SystemRoot ?? env.SYSTEMROOT ?? "C:\\Windows";
  return { SystemRoot: root, windir: root, PATH: `${root}\\System32;${root}`, USERPROFILE: dir, APPDATA: dir, LOCALAPPDATA: dir, TEMP: env.TEMP, TMP: env.TMP, TS_NO_LOGS_NO_SUPPORT: "true" };
}

/**
 * The helper that is in the private network for us. It ends when its input closes, so nothing stays behind, also when
 * this process is killed. The secret goes over its input too: a command line or environment can be read by others.
 */
export class Helper {
  private readonly program: string;
  private readonly dir: string;
  private readonly heard: (said: Said) => void;
  private child: ChildProcess | null = null;
  private order: { to: string; secret: string } | null = null;
  private failures = 0;
  private timer: NodeJS.Timeout | undefined;

  constructor(program: string, dataDir: string, heard: (said: Said) => void) {
    this.program = program;
    this.dir = join(dataDir, NETWORK_FOLDER);
    this.heard = heard;
  }

  /** It has its key from a sign-in, so the next start needs none. */
  hasPlace(): boolean {
    return existsSync(this.dir);
  }

  start(to: string, secret: string): void {
    this.order = { to, secret };
    this.failures = 0;
    this.run();
  }

  /** Out of the network for good; the next start signs in anew. */
  async leave(): Promise<void> {
    this.child?.stdin?.write('{"do":"leave"}\n');
    await this.stop(12_000);
    // Also when it could not say goodbye: without its key it never comes back in.
    rmSync(this.dir, { recursive: true, force: true });
  }

  async stop(waitMs = 4_000): Promise<void> {
    this.order = null;
    clearTimeout(this.timer);
    const child = this.child;
    this.child = null;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const gone = new Promise<void>((done) => child.once("exit", () => done()));
    if (waitMs <= 4_000) child.stdin?.end();
    const late = setTimeout(() => child.kill("SIGKILL"), waitMs);
    await gone;
    clearTimeout(late);
  }

  private run(): void {
    if (!this.order) return;
    if (!existsSync(this.program)) return this.heard({ is: "problem", text: "missing" });
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const child = spawn(this.program, [], { cwd: this.dir, env: helperEnv(this.dir), stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    this.child = child;
    child.stdin!.on("error", () => {});
    child.stdin!.write(`${JSON.stringify({ dir: this.dir, name: NAME, ...this.order })}\n`);
    createInterface({ input: child.stdout! }).on("line", (line) => {
      const said = readSaid(line);
      if (!said || this.child !== child) return;
      if (said.is === "ready") this.failures = 0;
      this.heard(said);
    });
    const ended = () => {
      if (this.child !== child) return;
      this.child = null;
      this.heard({ is: "problem", text: "ended" });
      this.timer = setTimeout(() => this.run(), AGAIN_MS[Math.min(this.failures++, AGAIN_MS.length - 1)]);
      this.timer.unref();
    };
    child.once("error", ended);
    child.once("exit", ended);
  }
}
