import { existsSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import type { OutsideApp } from "../../../shared/work.ts";
import { AppError } from "../lib/errors.ts";
import { exec, type ExecResult } from "../lib/exec.ts";
import { system as here, type System } from "../system/index.ts";

export type OutsideHow = "show" | { app: string };
type Run = (command: string, args: readonly string[]) => Promise<Pick<ExecResult, "code" | "stdout">>;
/** Where there is no list of programs for a file, the one to name is the one the computer uses for it. */
const USUAL = "usual";

/** Asks the Mac which programs open a file, the usual one first. The path is only ever a value, never part of the program. */
const ASK = `ObjC.import("AppKit");
function run(a) {
  const w = $.NSWorkspace.sharedWorkspace, u = $.NSURL.fileURLWithPath(a[0]);
  const usual = w.URLForApplicationToOpenURL(u), all = w.URLsForApplicationsToOpenURL(u), out = [];
  for (let i = 0; i < all.count; i++) out.push(ObjC.unwrap(all.objectAtIndex(i).path));
  return JSON.stringify({ usual: usual.isNil() ? null : ObjC.unwrap(usual.path), all: out });
}`;
const MOST = 25;
/** Opening one of these runs it. */
const RUNS = /^\.(app|command|tool|terminal|workflow|scpt|scptd|applescript|pkg|mpkg|dmg|jar|webloc|inetloc|fileloc|exe|bat|cmd|msi|ps1|vbs|lnk)$/i;

/** The files of a chat in the file manager and in the other programs of this computer. Only the user asks for this. */
export class Outside {
  private readonly rootOf: (threadId: string) => string | null;
  private readonly run: Run;
  private readonly system: System;
  private readonly env: NodeJS.ProcessEnv;
  /** Linux with no desktop: nothing to show files in. */
  private readonly desktop: boolean;

  constructor(rootOf: (threadId: string) => string | null, run: Run = (c, a) => exec(c, a, { timeoutMs: 15_000 }), system: System = here, env: NodeJS.ProcessEnv = process.env) {
    this.rootOf = rootOf;
    this.run = run;
    this.system = system;
    this.env = env;
    this.desktop = system.id !== "linux" || Boolean(env.DISPLAY || env.WAYLAND_DISPLAY || env.WSL_DISTRO_NAME);
  }

  where(threadId: string): { root: string | null; show: string | null } {
    return { root: this.rootOf(threadId), show: !this.desktop ? null : this.env.WSL_DISTRO_NAME ? "Show in File Explorer" : `Show in ${this.system.fileManager}` };
  }

  async apps(threadId: string, path: string): Promise<{ apps: OutsideApp[] }> {
    const full = this.there(threadId, path);
    if (!this.desktop || (RUNS.test(extname(full)) && !statSync(full).isDirectory())) return { apps: [] };
    if (!this.system.files.listsOpeners) return { apps: statSync(full).isDirectory() ? [] : [{ app: USUAL, name: "The usual program", usual: false }] };
    const r = await this.run("osascript", ["-l", "JavaScript", "-e", ASK, full]);
    if (r.code !== 0) throw new AppError("conflict", `The programs on ${this.system.places.thisComputer} could not be looked up. Use “Show in ${this.system.fileManager}” and open it from there.`);
    const { usual, all } = JSON.parse(r.stdout) as { usual: string | null; all: string[] };
    const apps = [...new Set([...(usual === null ? [] : [usual]), ...all])].slice(0, MOST);
    return { apps: apps.map((app) => ({ app, name: basename(app, ".app"), usual: app === usual })) };
  }

  async open(threadId: string, paths: readonly string[], how: OutsideHow): Promise<void> {
    const all = paths.map((p) => this.there(threadId, p));
    if (how === "show") {
      if (!this.desktop) throw new AppError("conflict", "Files can't be shown in a file manager from here. Copy the path and open it yourself.");
      // A Mac shows them all at once; the others the first one.
      const tries = this.system.files.listsOpeners ? [{ program: "open", args: ["-R", ...all] }] : this.system.files.revealCommands(all[0]!, this.env);
      for (const t of tries) {
        const r = await this.run(t.program, t.args);
        if (r.code === 0 || t.sure === false) return;
      }
      throw new AppError("conflict", `It could not be shown. Open ${this.system.fileManager} yourself and go to ${all[0]!}.`);
    }
    // Only one the computer itself named for this file.
    const { apps } = await this.apps(threadId, paths[0]!);
    if (!apps.some((a) => a.app === how.app)) throw new AppError("conflict", "This program can't open it any more. Pick another one.");
    for (const c of this.system.files.openCommands(all, how.app === USUAL ? undefined : how.app, this.env)) {
      const r = await this.run(c.program, c.args);
      if (r.code !== 0) throw new AppError("conflict", "It could not be opened. Check that the file and the program are still there, then try again.");
    }
  }

  private there(threadId: string, path: string): string {
    const root = this.rootOf(threadId);
    const parts = path === "" ? [] : path.split("/");
    if (root === null || parts.some((p) => p === ".." || p === "" || p.toLowerCase() === ".git" || p.includes("\0")) || !existsSync(join(root, ...parts))) throw new AppError("not_found", "This is no longer there.");
    return join(root, ...parts);
  }
}
