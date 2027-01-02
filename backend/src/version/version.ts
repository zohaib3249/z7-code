import { spawn } from "node:child_process";
import { createWriteStream, mkdirSync, openSync, readFileSync, readSync, closeSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { VersionView } from "../../../shared/version.ts";
import type { GitHub } from "../github/github.ts";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import { system, type System } from "../system/index.ts";
import { powershellPath, psArgs, psText } from "../lib/powershell.ts";
import type { MethodRegistry } from "../ws/methods.ts";

const OWNER = "zohaib3249";
const REPO = `${OWNER}/z7-code`;
export const RELEASES = `https://api.github.com/repos/${REPO}/releases/latest`;
const PAGE = `https://github.com/${REPO}/releases/`;

/** Not with a browser: it marks what it gets, and macOS then refuses to open an app that nobody signed. See desktop/README.md. */
const INSTALL = `gh api -H "Accept: application/vnd.github.raw" repos/${REPO}/contents/desktop/install-mac.sh | bash`;

/** What the Windows workflow puts into each release (.github/workflows/windows.yml). */
const WINDOWS_SETUP = "z7-code-windows.exe";
const DOWNLOAD_MS = 20 * 60_000;

const FIRST_MS = 30_000;
const LOOK_MS = 60 * 60_000;
const EVERY_MS = 12 * 60 * 60_000;
const TIMEOUT_MS = 15_000;

const numbers = (v: string): number[] | null => (/^v?\d+(\.\d+){1,3}$/.test(v) ? v.replace("v", "").split(".").map(Number) : null);
/** Anything that is not a plain version is never newer. */
export function isNewer(a: string, b: string): boolean {
  const [x, y] = [numbers(a), numbers(b)];
  if (!x || !y) return false;
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}

/** The Mac app says its own; elsewhere it stands in the folder the app runs from. */
export function versionHere(given = process.env.Z7_VERSION): string | null {
  if (given && numbers(given)) return given;
  try {
    const { version } = JSON.parse(readFileSync(join(import.meta.dirname, "../../../desktop/package.json"), "utf8")) as { version?: unknown };
    return typeof version === "string" && numbers(version) ? version : null;
  } catch {
    return null;
  }
}

export interface VersionDeps {
  now: string | null;
  runs: "app" | "folder";
  system?: Pick<System, "setup">;
  changes: Changes;
  github: Pick<GitHub, "accounts" | "as">;
  offline: () => boolean;
  /** Null = never asks, for trying things out. */
  from: string | null;
}

/** Is there a newer Z7 Code? It only says so; the user gets it. */
export class Version {
  private readonly deps: VersionDeps;
  private newest: { version: string; url: string; /** Where the installer for Windows is. */ windows: string | null } | null = null;
  private updating = false;
  private checkedAt: string | null = null;
  private asked = 0;
  private timers: NodeJS.Timeout[] = [];

  constructor(deps: VersionDeps) {
    this.deps = deps;
  }

  start(): void {
    const look = () => {
      if (Date.now() - this.asked >= EVERY_MS && !this.deps.offline()) void this.look();
    };
    this.timers = [setTimeout(look, FIRST_MS).unref(), setInterval(look, LOOK_MS).unref()];
  }
  stop(): void {
    for (const t of this.timers) clearTimeout(t);
  }

  register(registry: MethodRegistry): void {
    registry.register("version.get", () => this.view());
    registry.register("version.look", async () => {
      if (!(await this.look())) throw new AppError("conflict", "GitHub did not say which version is the newest. Look at your internet connection and try again later.");
      return this.view();
    });
    registry.register("version.update", () => this.update(), { pageOnly: true });
  }

  view(): VersionView {
    const { now, runs } = this.deps;
    const update = (this.deps.system ?? system).setup.appUpdate;
    const newer = now !== null && this.newest !== null && isNewer(this.newest.version, now) ? this.newest : null;
    return { now, runs, install: runs === "app" && update === "line" ? INSTALL : null, newer: newer && { version: newer.version, url: newer.url }, checkedAt: this.checkedAt, ...(runs === "app" && update === "installer" && newer?.windows ? { update: true as const } : {}) };
  }

  /** False = nobody answered. That is no reason to bother the user. */
  async look(): Promise<boolean> {
    if (this.deps.from === null) return false;
    this.asked = Date.now();
    let said: { tag_name?: unknown; html_url?: unknown; assets?: unknown } | null = null;
    try {
      said = JSON.parse((await this.ask(this.deps.from)) ?? "null") as typeof said;
    } catch {
      return false;
    }
    const { tag_name: tag, html_url: url, assets } = said ?? ({} as { tag_name?: unknown; html_url?: unknown; assets?: unknown });
    if (typeof tag !== "string" || !numbers(tag) || typeof url !== "string" || !url.startsWith(PAGE)) return false;
    this.newest = { version: tag.replace("v", ""), url, windows: windowsSetup(assets) };
    this.checkedAt = new Date().toISOString();
    this.deps.changes.tell("version");
    return true;
  }

  /**
   * Windows: gets the installer, then a PowerShell apart from the app closes the app, runs the installer without questions
   * and opens the new version. Closing the window ends the backend cleanly (desktop.ts).
   */
  async update(): Promise<Record<string, never>> {
    const newer = this.view().update ? this.newest : null;
    if (!newer?.windows) throw new AppError("conflict", "There is no new version to put in place here. Look for a newer one first.");
    if (this.updating) throw new AppError("busy", "The new version is already on its way. Z7 Code closes and opens again by itself.");
    this.updating = true;
    try {
      const folder = join(tmpdir(), `z7-code-update-${newer.version}`);
      rmSync(folder, { recursive: true, force: true });
      mkdirSync(folder, { recursive: true });
      const setup = join(folder, WINDOWS_SETUP);
      await this.download(newer.version, newer.windows, folder, setup);
      if (!isProgram(setup)) throw new AppError("conflict", "The new version did not download completely. Check the internet connection, then try again.");
      const child = spawn(powershellPath(), psArgs(updateScript(setup, process.pid, process.ppid)), { detached: true, stdio: "ignore", windowsHide: true });
      child.on("error", () => {});
      child.unref();
      return {};
    } catch (err) {
      this.updating = false;
      if (err instanceof AppError) throw err;
      throw new AppError("conflict", "The new version could not be downloaded. Check the internet connection, then try again.");
    }
  }

  /** As the owner with gh, as the repo may be theirs alone; anyone else from the open link. */
  private async download(version: string, link: string, folder: string, setup: string): Promise<void> {
    const owner = this.deps.github.accounts().find((a) => a.host === "github.com" && a.login.toLowerCase() === OWNER && a.state !== "signed-out");
    if (owner) {
      const r = await this.deps.github.as(owner, ["release", "download", `v${version}`, "-R", REPO, "-p", WINDOWS_SETUP, "-D", folder, "--clobber"], { timeoutMs: DOWNLOAD_MS });
      if (r?.code === 0) return;
    }
    const res = await fetch(link, { headers: { "user-agent": "z7-code" }, signal: AbortSignal.timeout(DOWNLOAD_MS) });
    if (!res.ok || !res.body) throw new AppError("conflict", "GitHub did not give the new version. Try again later, or download it from the page of the release.");
    await pipeline(Readable.fromWeb(res.body as import("node:stream/web").ReadableStream), createWriteStream(setup));
  }

  /** As the owner when they are signed in, as long as the repo is only theirs. Everyone else asks without a name. */
  private async ask(from: string): Promise<string | null> {
    const owner = this.deps.github.accounts().find((a) => a.host === "github.com" && a.login.toLowerCase() === OWNER && a.state !== "signed-out");
    if (owner && from === RELEASES) {
      const r = await this.deps.github.as(owner, ["api", `repos/${REPO}/releases/latest`], { timeoutMs: TIMEOUT_MS });
      if (r?.code === 0) return r.stdout;
    }
    const r = await fetch(from, { headers: { accept: "application/vnd.github+json", "user-agent": "z7-code" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    return r.ok ? await r.text() : null;
  }
}

/** The installer for Windows in the release, by its open link. Null = this release has none. */
export function windowsSetup(assets: unknown): string | null {
  if (!Array.isArray(assets)) return null;
  const one = assets.find((a: { name?: unknown }) => a?.name === WINDOWS_SETUP) as { browser_download_url?: unknown } | undefined;
  const link = one?.browser_download_url;
  return typeof link === "string" && link.startsWith(`https://github.com/${REPO}/releases/download/`) ? link : null;
}

/** A Windows program starts with "MZ"; a page with an error does not. */
function isProgram(file: string): boolean {
  try {
    if (statSync(file).size < 1_000_000) return false;
    const fd = openSync(file, "r");
    const head = Buffer.alloc(2);
    readSync(fd, head, 0, 2, 0);
    closeSync(fd);
    return head.toString("latin1") === "MZ";
  } catch {
    return false;
  }
}

/**
 * Runs apart from the app. It ends the window (the backend then closes by itself), waits until nothing of the app runs, as
 * the installer can't replace a file in use, installs without questions, and opens what it installed. Also when that failed:
 * then the old version opens again.
 */
export function updateScript(setup: string, backend: number, window: number): string {
  return `$ErrorActionPreference = 'SilentlyContinue'
$setup = ${psText(setup)}
Start-Sleep -Seconds 1
Stop-Process -Id ${window} -Force
Wait-Process -Id ${backend} -Timeout 60
Stop-Process -Id ${backend} -Force
$until = (Get-Date).AddSeconds(30)
while ((Get-Process -Name 'Z7 Code') -and (Get-Date) -lt $until) { Start-Sleep -Milliseconds 500 }
Get-Process -Name 'Z7 Code' | Stop-Process -Force
Start-Sleep -Seconds 1
Start-Process -FilePath $setup -ArgumentList '/S' -Wait
$app = (Get-ItemProperty -LiteralPath 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Z7Code').DisplayIcon
if ($app) { Start-Process -FilePath $app }
Remove-Item -LiteralPath $setup`;
}
