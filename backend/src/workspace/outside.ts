import { existsSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import type { OutsideApp } from "../../../shared/work.ts";
import { AppError } from "../lib/errors.ts";
import { exec, type ExecResult } from "../lib/exec.ts";
import { inWindows } from "../lib/lockLinux.ts";
import { openScript, powershellPath, psArgs, system32 } from "../lib/powershell.ts";

export type OutsideHow = "show" | { app: string };
type Run = (command: string, args: readonly string[]) => Promise<Pick<ExecResult, "code" | "stdout">>;
/** `windows` = the app runs on Windows itself, `wsl` = inside of Windows' Linux. */
type System = "mac" | "windows" | "wsl" | null;
/** On Windows the one program to name is the one Windows uses for the file. */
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

/** The files of a chat in Finder and in the other programs of this computer. Only the user asks for this. */
export class Outside {
  private readonly rootOf: (threadId: string) => string | null;
  private readonly run: Run;
  private readonly system: System;

  constructor(rootOf: (threadId: string) => string | null, run: Run = (c, a) => exec(c, a, { timeoutMs: 15_000 }), system: System = process.platform === "darwin" ? "mac" : process.platform === "win32" ? "windows" : inWindows() ? "wsl" : null) {
    this.rootOf = rootOf;
    this.run = run;
    this.system = system;
  }

  where(threadId: string): { root: string | null; show: string | null } {
    return { root: this.rootOf(threadId), show: this.system === "mac" ? "Show in Finder" : this.system === "windows" || this.system === "wsl" ? "Show in Explorer" : null };
  }

  async apps(threadId: string, path: string): Promise<{ apps: OutsideApp[] }> {
    const full = this.there(threadId, path);
    if ((this.system !== "mac" && this.system !== "windows") || (RUNS.test(extname(full)) && !statSync(full).isDirectory())) return { apps: [] };
    if (this.system === "windows") return { apps: statSync(full).isDirectory() ? [] : [{ app: USUAL, name: "The usual program", usual: false }] };
    const r = await this.run("osascript", ["-l", "JavaScript", "-e", ASK, full]);
    if (r.code !== 0) throw new AppError("conflict", "The programs on this Mac could not be looked up. Use “Show in Finder” and open it from there.");
    const { usual, all } = JSON.parse(r.stdout) as { usual: string | null; all: string[] };
    const apps = [...new Set([...(usual === null ? [] : [usual]), ...all])].slice(0, MOST);
    return { apps: apps.map((app) => ({ app, name: basename(app, ".app"), usual: app === usual })) };
  }

  async open(threadId: string, paths: readonly string[], how: OutsideHow): Promise<void> {
    const all = paths.map((p) => this.there(threadId, p));
    let r: Pick<ExecResult, "code">;
    if (how === "show") {
      if (this.system === "windows") {
        await this.run(system32("explorer.exe"), [`/select,${all[0]!}`]);
        return; // It says 1 even when it worked.
      }
      if (this.system === "wsl") {
        const at = (await this.run("wslpath", ["-w", all[0]!])).stdout.trim();
        await this.run("explorer.exe", [`/select,${at}`]);
        return; // It says 1 even when it worked.
      }
      if (this.system === null) throw new AppError("conflict", "Files can't be shown in a file manager from here. Copy the path and open it yourself.");
      r = await this.run("open", ["-R", ...all]);
    } else {
      // Only one the Mac itself named for this file.
      const { apps } = await this.apps(threadId, paths[0]!);
      if (!apps.some((a) => a.app === how.app)) throw new AppError("conflict", "This program can't open it any more. Pick another one.");
      r = this.system === "windows" ? await this.run(powershellPath(), psArgs(all.map(openScript).join("; "))) : await this.run("open", ["-a", how.app, ...all]);
    }
    if (r.code !== 0) throw new AppError("conflict", "It could not be opened. Check that the file and the program are still there, then try again.");
  }

  private there(threadId: string, path: string): string {
    const root = this.rootOf(threadId);
    const parts = path === "" ? [] : path.split("/");
    if (root === null || parts.some((p) => p === ".." || p === "" || p.toLowerCase() === ".git" || p.includes("\0")) || !existsSync(join(root, ...parts))) throw new AppError("not_found", "This is no longer there.");
    return join(root, ...parts);
  }
}
