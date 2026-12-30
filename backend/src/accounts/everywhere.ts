// One Claude account can be signed in at several places of this computer: as the computer's own, in this app, in a
// second copy of the app, and in what the script `claude-account` keeps. Claude gives a new sign-in each time one runs
// out and stops taking the one before. So the place that was not told is refused, and Claude Code empties it. Here all
// places of an account get the newest one.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { sharedOf } from "../lib/lock.ts";
import { readJson, writeJson } from "./homes.ts";
import type { SignIn, SignIns } from "./signIns.ts";

/** Signing in writes the sign-in first and who it is a moment later: in between nothing may be copied. */
const SETTLES_MS = 1_500;
const LOCK_OLD_MS = 90_000;
const LOCK_WAIT_MS = 45_000;
/** Put back this often while its short part still works, and once after that. */
const TRIES = 5;

/** `folder` null = the computer's own. */
type Place = { folder: string | null } | { script: string };

export interface EverywhereDeps {
  signIns: SignIns;
  env: NodeJS.ProcessEnv;
  /** Where this app has its accounts. */
  root: string;
  settlesMs?: number;
}

export class Everywhere {
  private readonly deps: EverywhereDeps;
  private readonly home: string;
  /** How often a sign-in was put back after it was refused. By a mark of it, never itself. */
  private readonly tries = new Map<string, number>();

  constructor(deps: EverywhereDeps) {
    this.deps = deps;
    this.home = deps.env.HOME || homedir();
  }

  /** So that a second copy of the app finds the accounts of this one. */
  register(): void {
    const roots = this.roots();
    if (!roots.includes(this.deps.root)) writeJson(join(sharedOf(this.home), "places.json"), { roots: [...roots, this.deps.root] });
  }

  /** Which account of Claude is signed in there; the same person can have one alone and one in a company. Null = not known. */
  whoAt(folder: string | null): string | null {
    const at = folder ?? this.deps.env.CLAUDE_CONFIG_DIR;
    return accountIn(readJson(at ? join(at, ".claude.json") : join(this.home, ".claude.json")));
  }

  /**
   * All places of this account get the newest sign-in. An empty place counts only when Claude emptied it: one the user
   * signed out stays signed out. `copy` = kept by the app, when it is of this account. True = this place has another one now.
   */
  async level(folder: string | null, copy: SignIn | null = null): Promise<boolean> {
    const who = this.whoAt(folder);
    if (who === null) return false;
    const look = async () => {
      const places: { place: Place; now: SignIn }[] = [];
      for (const place of this.placesOf(who, folder)) {
        // One that can't be read doesn't stop the others.
        const now = await this.read(place).catch(() => null);
        if (now !== null) places.push({ place, now });
      }
      const good = [...places.map((p) => p.now), ...(copy === null ? [] : [copy])].filter((s) => s.usable && !this.isDead(s));
      const best = good.reduce<SignIn | null>((a, b) => (a === null || b.stamp > a.stamp ? b : a), null);
      const old = best === null ? [] : places.filter(({ now }) => now.ended || (now.usable && now.stamp < best.stamp && now.text !== best.text));
      return { best, old };
    };
    const first = await look();
    if (first.old.length === 0) return false;
    await new Promise((r) => setTimeout(r, this.deps.settlesMs ?? SETTLES_MS));
    const { best, old } = await look();
    if (best === null || best.text !== first.best!.text || this.whoAt(folder) !== who) return false;
    let mine = false;
    for (const { place, now } of old) {
      try {
        await this.write(place, best.text);
        if (now.ended && "folder" in place && place.folder === folder) this.tries.set(markOf(best), (this.tries.get(markOf(best)) ?? 0) + 1);
        mine ||= "folder" in place && place.folder === folder;
      } catch (err) {
        console.error("a place of a Claude account did not get the new sign-in", err instanceof Error ? err.message : "unknown");
      }
    }
    return mine;
  }

  /** One at a time for each account, also between two copies of the app: two that ask at once get one of them refused. */
  async alone<T>(folder: string | null, work: () => Promise<T>): Promise<T> {
    const who = this.whoAt(folder);
    if (who === null) return work();
    const lock = join(sharedOf(this.home), `${createHash("sha256").update(who).digest("hex").slice(0, 16)}.lock`);
    mkdirSync(sharedOf(this.home), { recursive: true, mode: 0o700 });
    let has = false;
    for (const end = Date.now() + LOCK_WAIT_MS; !has && Date.now() < end; ) {
      try {
        mkdirSync(lock);
        has = true;
      } catch {
        // The app that made it was ended in the middle.
        if (Date.now() - (statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now()) > LOCK_OLD_MS) rmSync(lock, { recursive: true, force: true });
        else await new Promise((r) => setTimeout(r, 200));
      }
    }
    try {
      return await work();
    } finally {
      if (has) rmSync(lock, { recursive: true, force: true });
    }
  }

  private isDead(s: SignIn): boolean {
    return (this.tries.get(markOf(s)) ?? 0) >= (s.stamp > Date.now() ? TRIES : 1);
  }
  private roots(): string[] {
    const list = readJson(join(sharedOf(this.home), "places.json"))?.roots;
    return Array.isArray(list) ? list.filter((r): r is string => typeof r === "string" && r.startsWith("/")) : [];
  }
  private placesOf(who: string, own: string | null): Place[] {
    const folders = [...new Set([this.deps.root, ...this.roots()])].flatMap((root) => namesIn(join(root, "claude")).map((n) => join(root, "claude", n)));
    const scripts = namesIn(join(this.home, ".claude-accounts")).filter((n) => /^[\w.-]+\.json$/.test(n) && accountIn(readJson(join(this.home, ".claude-accounts", n))) === who);
    return [...[...new Set([own, null, ...folders])].filter((f) => this.whoAt(f) === who).map((folder) => ({ folder })), ...scripts.map((n) => ({ script: n.slice(0, -5) }))];
  }
  private read(place: Place): Promise<SignIn | null> {
    return "script" in place ? this.deps.signIns.ofScript(place.script) : this.deps.signIns.read("claude", place.folder);
  }
  private write(place: Place, text: string): Promise<void> {
    return "script" in place ? this.deps.signIns.writeScript(place.script, text) : this.deps.signIns.write("claude", place.folder, text);
  }
}

const namesIn = (folder: string): string[] => {
  try {
    return existsSync(folder) ? readdirSync(folder) : [];
  } catch {
    return [];
  }
};
const accountIn = (settings: Record<string, unknown> | null): string | null => {
  const a = settings?.oauthAccount as { accountUuid?: unknown; organizationUuid?: unknown } | undefined;
  return typeof a?.accountUuid === "string" && typeof a.organizationUuid === "string" ? `${a.accountUuid}/${a.organizationUuid}` : null;
};
const markOf = (s: SignIn): string => createHash("sha256").update(s.text).digest("hex");
