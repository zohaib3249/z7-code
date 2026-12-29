import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { VersionView } from "../../../shared/version.ts";
import type { GitHub } from "../github/github.ts";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import type { MethodRegistry } from "../ws/methods.ts";

const OWNER = "zohaib3249";
const REPO = `${OWNER}/z7-code`;
export const RELEASES = `https://api.github.com/repos/${REPO}/releases/latest`;
const PAGE = `https://github.com/${REPO}/releases/`;

/** Not with a browser: it marks what it gets, and macOS then refuses to open an app that nobody signed. See desktop/README.md. */
const INSTALL = `gh api -H "Accept: application/vnd.github.raw" repos/${REPO}/contents/desktop/install-mac.sh | bash`;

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
  platform?: NodeJS.Platform;
  changes: Changes;
  github: Pick<GitHub, "accounts" | "as">;
  offline: () => boolean;
  /** Null = never asks, for trying things out. */
  from: string | null;
}

/** Is there a newer Z7 Code? It only says so; the user gets it. */
export class Version {
  private readonly deps: VersionDeps;
  private newest: { version: string; url: string } | null = null;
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
  }

  view(): VersionView {
    const { now, runs } = this.deps;
    return { now, runs, install: runs === "app" && (this.deps.platform ?? process.platform) === "darwin" ? INSTALL : null, newer: now !== null && this.newest !== null && isNewer(this.newest.version, now) ? this.newest : null, checkedAt: this.checkedAt };
  }

  /** False = nobody answered. That is no reason to bother the user. */
  async look(): Promise<boolean> {
    if (this.deps.from === null) return false;
    this.asked = Date.now();
    let said: { tag_name?: unknown; html_url?: unknown } | null = null;
    try {
      said = JSON.parse((await this.ask(this.deps.from)) ?? "null") as typeof said;
    } catch {
      return false;
    }
    const { tag_name: tag, html_url: url } = said ?? ({} as { tag_name?: unknown; html_url?: unknown });
    if (typeof tag !== "string" || !numbers(tag) || typeof url !== "string" || !url.startsWith(PAGE)) return false;
    this.newest = { version: tag.replace("v", ""), url };
    this.checkedAt = new Date().toISOString();
    this.deps.changes.tell("version");
    return true;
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
