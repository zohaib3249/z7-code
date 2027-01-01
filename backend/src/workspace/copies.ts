import { existsSync, readdirSync, statSync } from "node:fs";
import { rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { CopiesView, CopyRow, CopyStay } from "../../../shared/work.ts";
import type { ChatStore } from "../chats/store.ts";
import type { Project, Thread } from "../chats/types.ts";
import type { Branches } from "../git/branches.ts";
import { PACKAGES } from "../git/inside.ts";
import { bytesIn } from "../lib/diskUse.ts";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import { cloneAt, worktreesOf } from "../lib/clone.ts";
import { exec } from "../lib/exec.ts";
import { realPath } from "../lib/realPath.ts";
import type { Previews } from "../preview/previews.ts";
import type { RunManager } from "../runs/RunManager.ts";
import type { SettingsStore } from "../settings/store.ts";
import { isHalfClone, sharedFrom } from "./packages.ts";
import type { Terminals } from "./terminals.ts";

const DAY = 24 * 60 * 60_000;
const FIRST_LOOK_MS = 60_000;
const LOOK_EVERY_MS = 60 * 60_000;
const MEASURED_FOR_MS = 10 * 60_000;
/** Copies looked at side by side. */
const AT_ONCE = 4;

type Place = Awaited<ReturnType<Branches["placesOf"]>>[number] & { project: Project };
interface Looked {
  row: CopyRow;
  /** The app made it, so it may go without being asked. */
  ours: boolean;
  /** Folders with packages in it. */
  packages: string[];
}

export interface CopiesDeps {
  db: DatabaseSync;
  store: ChatStore;
  branches: Branches;
  changes: Changes;
  settings: SettingsStore;
  terminals: Pick<Terminals, "countIn">;
  previews: Pick<Previews, "isIn">;
  runs: () => Pick<RunManager, "alone">;
}

/** The copies of repos that chats work in: what they take up, what is in them and nowhere else, and putting them away. */
export class Copies {
  /** Work of this chat goes on by itself: Auto, or an automation. */
  goesOn: (threadId: string) => boolean = () => false;
  private readonly deps: CopiesDeps;
  private readonly sizes = new Map<string, { bytes: number; at: number }>();
  private measured: Promise<void> | null = null;
  private tidying: Promise<unknown> | null = null;
  private timers: NodeJS.Timeout[] = [];
  private readonly over = new AbortController();

  constructor(deps: CopiesDeps) {
    this.deps = deps;
  }

  start(): void {
    void this.sweep().catch((err: unknown) => console.error("half made packages could not be removed", err));
    const look = () => void this.tidy().catch((err: unknown) => console.error("could not look for copies nobody uses", err));
    this.timers = [setTimeout(look, FIRST_LOOK_MS).unref(), setInterval(look, LOOK_EVERY_MS).unref()];
  }

  async stop(): Promise<void> {
    for (const t of this.timers) clearInterval(t);
    this.over.abort();
    await Promise.all([this.measured, this.tidying]).catch(() => {});
  }

  async list(): Promise<CopiesView> {
    const all = await this.look(await this.places());
    const old = all.filter(({ row }) => !row.gone && !this.isFresh(row));
    if (old.length > 0) this.measure(old);
    for (const { row } of all) row.bytes = row.gone ? 0 : (this.sizes.get(row.path)?.bytes ?? null);
    return { copies: all.map((l) => l.row), measuring: this.measured !== null };
  }

  /** What all of them take up, as far as it is measured. */
  async room(): Promise<{ bytes: number; measuring: boolean }> {
    const { copies, measuring } = await this.list();
    return { bytes: copies.reduce((n, c) => n + (c.bytes ?? 0), 0), measuring };
  }

  /** Each is looked at again right before. */
  async remove(copies: readonly { path: string; seen: string }[]): Promise<{ removed: number; stayed: { path: string; why: string }[] }> {
    const places = await this.places();
    const stayed: { path: string; why: string }[] = [];
    for (const { path, seen } of copies) {
      const place = places.find((p) => p.path === path);
      try {
        if (!place) throw new AppError("not_found", "This copy is not there any more.");
        await this.removeOne(place, (row) => {
          if (row.busy) throw new AppError("busy", row.stays.some((s) => s.what === "question") ? "An agent waits for your answer in it. Answer in the chat or press Stop there, then try again." : "An agent is at work in it. Wait until it is done or press Stop in the chat, then try again.");
          if (row.seen !== seen) throw new AppError("conflict", "Something in it changed meanwhile. Look at what would be lost, then try again.");
          return true;
        });
      } catch (err) {
        if (!(err instanceof AppError)) console.error(`the copy ${path} could not be removed`, err);
        stayed.push({ path, why: err instanceof AppError ? err.message : "It could not be removed. Close programs that use its folder, then try again." });
      }
    }
    return { removed: copies.length - stayed.length, stayed };
  }

  /** Removes what nobody used for as long as the user said, if nothing gets lost and nobody waits for it. */
  tidy(now = Date.now()): Promise<number> {
    const work = (this.tidying ??= this.tidyNow(now).finally(() => (this.tidying = null)));
    return work as Promise<number>;
  }
  private async tidyNow(now: number): Promise<number> {
    const days = this.deps.settings.get().copiesDays;
    if (days === 0) return 0;
    const isOld = (row: Pick<CopyRow, "lastUsed">) => row.lastUsed !== null && now - Date.parse(row.lastUsed) > days * DAY;
    let removed = 0;
    for (const place of await this.places()) {
      if (this.over.signal.aborted) break;
      if (place.copy === null || !isOld({ lastUsed: this.lastUsed(place.path, this.chatsOf(place)) })) continue;
      try {
        if (await this.removeOne(place, (row) => row.stays.length === 0 && isOld(row))) removed += 1;
      } catch (err) {
        // Just taken up again.
        if (!(err instanceof AppError)) throw err;
      }
    }
    if (removed > 0) console.log(`${removed} copies of repos were removed, unused for ${days} days`);
    return removed;
  }

  private removeOne(place: Place, may: (row: CopyRow) => boolean): Promise<boolean> {
    return this.deps.runs().alone(place.path, async () => {
      const [now] = await this.look([place]);
      if (!now) throw new AppError("not_found", "This copy is not there any more.");
      if (!may(now.row)) return false;
      await this.deps.branches.takeAway(place.project.id, place.path);
      this.sizes.delete(place.path);
      this.deps.changes.tell("copies");
      this.deps.changes.tell("files");
      return true;
    });
  }

  used(threadId: string): void {
    const path = this.deps.store.getThread(threadId)?.worktreePath;
    if (path) this.deps.branches.used(path);
  }

  /** These folders came from the user's own one and take no room, as long as they are the same folders. */
  keepPackages(folder: string, given: readonly string[]): void {
    // For a repo inside a copy it is written down with the copy.
    const { path: copy, rel } = this.deps.branches.copyOver(folder);
    const paths = given.map((p) => join(rel, p));
    const before = this.keptPackages(copy);
    const after = { ...before };
    for (const p of paths) after[p] = inode(join(copy, p));
    if (JSON.stringify(after) !== JSON.stringify(before)) this.deps.db.prepare("UPDATE copies SET packages_json = ? WHERE path = ?").run(JSON.stringify(after), copy);
  }
  private keptPackages(copy: string): Record<string, number> {
    const row = this.deps.db.prepare("SELECT packages_json FROM copies WHERE path = ?").get(copy) as { packages_json: string | null } | undefined;
    return row?.packages_json ? (JSON.parse(row.packages_json) as Record<string, number>) : {};
  }

  // ---------- looking ----------

  private async places(): Promise<Place[]> {
    const projects = this.deps.store.listProjects();
    const own = new Set(projects.map((p) => realPath(p.rootPath)));
    const copied = new Set((this.deps.db.prepare("SELECT DISTINCT project_id AS id FROM copies").all() as { id: string }[]).map((c) => c.id));
    /** Most repos have no copy, and git need not be started to see that. */
    const has = ({ id, rootPath }: Project) => {
      if (!existsSync(join(rootPath, ".git"))) return false;
      const data = copied.has(id) ? null : cloneAt(rootPath)?.data;
      return data == null || worktreesOf(data).length > 0;
    };
    const all = await Promise.all(projects.filter(has).map(async (project) => (await this.deps.branches.placesOf(project.id)).map((p) => ({ ...p, project }))));
    return all.flat().filter((p) => !own.has(realPath(p.path)));
  }

  private async look(places: readonly Place[]): Promise<Looked[]> {
    const out: (Looked | null)[] = [];
    let next = 0;
    const one = async () => {
      for (let i = next++; i < places.length; i = next++) out[i] = await this.lookAt(places[i]!);
    };
    await Promise.all(Array.from({ length: AT_ONCE }, one));
    return out.filter((l) => l !== null);
  }

  private chatsOf({ path, project }: Place): Thread[] {
    return this.deps.store.listThreads({ projectId: project.id, includeArchived: true }).filter((t) => t.worktreePath === path);
  }

  /** Null = nothing to show or to do. */
  private async lookAt(place: Place): Promise<Looked | null> {
    const { path, branch, copy, known, project } = place;
    const chats = this.chatsOf(place);
    const gone = !existsSync(join(path, ".git"));
    // Something else is there now, its disk is not connected, or it was put away and its chats wait for it.
    if (gone && (existsSync(path) || !existsSync(dirname(dirname(path))) || (!known && chats.length > 0))) return null;
    const row: CopyRow = { path, projectId: project.id, repo: project.title, branch, chats: chats.map((t) => ({ id: t.id, title: t.title, archived: t.archivedAt !== null })), lastUsed: this.lastUsed(path, chats), bytes: null, shares: false, gone, stays: this.inUse(path, chats), busy: false, seen: "" };
    row.busy = row.stays.some((s) => s.what === "working" || s.what === "question" || s.what === "auto");
    if (gone) return { row, ours: copy !== null, packages: [] };
    const { stays, seen, packages } = await this.deps.branches.inside(project.id, path);
    const kept = this.keptPackages(path);
    const isTheirs = (p: string) => sharedFrom(join(path, p)) !== null || (kept[p] !== undefined && kept[p] === inode(join(path, p)));
    return { row: { ...row, stays: [...row.stays, ...stays], seen, shares: packages.some(isTheirs) }, ours: copy !== null, packages: packages.filter((p) => !isTheirs(p)) };
  }

  /** Who needs the folder now. */
  private inUse(path: string, chats: readonly Thread[]): CopyStay[] {
    const { db, terminals, previews } = this.deps;
    const out = new Set<"working" | "question" | "plan" | "auto" | "preview" | "terminal">();
    for (const t of chats) {
      const runs = db.prepare("SELECT DISTINCT status FROM runs WHERE thread_id = ? AND status IN ('queued', 'starting', 'running', 'waiting')").all(t.id) as { status: string }[];
      for (const { status } of runs) out.add(status === "waiting" ? "question" : "working");
      if (this.goesOn(t.id)) out.add("auto");
      if (t.archivedAt !== null) continue;
      if (t.badge === "plan") out.add("plan");
      if (t.badge === "question" || db.prepare("SELECT 1 FROM decisions WHERE thread_id = ? AND kind <> 'plan' AND status IN ('open', 'answering') LIMIT 1").get(t.id)) out.add("question");
    }
    if (previews.isIn(path)) out.add("preview");
    if (terminals.countIn(path) > 0) out.add("terminal");
    return [...out].map((what) => ({ what }));
  }

  private lastUsed(path: string, chats: readonly Thread[]): string | null {
    const { db } = this.deps;
    const row = db.prepare("SELECT used_at, created_at FROM copies WHERE path = ?").get(path) as { used_at: string | null; created_at: string } | undefined;
    const last = db.prepare("SELECT max(requested_at) AS asked, max(completed_at) AS done FROM runs WHERE thread_id = ?");
    const times = chats.flatMap((t) => {
      const { asked, done } = last.get(t.id) as { asked: string | null; done: string | null };
      return [t.createdAt, asked, done];
    });
    return [row?.used_at, row?.created_at, ...times].filter((x) => typeof x === "string").sort().at(-1) ?? null;
  }

  // ---------- size ----------

  private isFresh(row: CopyRow): boolean {
    const known = this.sizes.get(row.path);
    return known !== undefined && Date.now() - known.at < MEASURED_FOR_MS && (row.lastUsed === null || Date.parse(row.lastUsed) < known.at);
  }

  /** One after the other, while the page is shown already. */
  private measure(copies: readonly Looked[]): void {
    this.measured ??= (async () => {
      for (const { row, packages } of copies) {
        if (this.over.signal.aborted) return;
        // Those of the user's folder take no room here, so all packages are left out and the copy's own are added.
        const without = PACKAGES.flatMap((p) => (process.platform === "darwin" ? ["-I", p] : [`--exclude=${p}`]));
        // No `du` on Windows: the files are added up here.
        const { signal } = this.over;
        const win = process.platform === "win32";
        const rest = win ? await bytesIn(row.path, { skipNames: PACKAGES, signal }) : await sizeOf([...without, row.path], signal);
        const own = await Promise.all(packages.map((p) => (win ? bytesIn(join(row.path, p), { signal }) : sizeOf([join(row.path, p)], signal))));
        this.sizes.set(row.path, { bytes: [rest, ...own].reduce((a, b) => a + b, 0), at: Date.now() });
      }
    })()
      .catch((err: unknown) => console.error("the copies could not be measured", err))
      .finally(() => {
        this.measured = null;
        if (!this.over.signal.aborted) this.deps.changes.tell("copies");
      });
  }

  /** Packages that were being brought when the app was cut off. */
  private async sweep(): Promise<void> {
    const paths = (this.deps.db.prepare("SELECT path FROM copies").all() as { path: string }[]).map((c) => dirname(c.path));
    for (const folder of new Set(paths)) {
      if (!existsSync(folder)) continue;
      for (const name of readdirSync(folder)) if (isHalfClone(name)) await rm(join(folder, name), { recursive: true, force: true, maxRetries: 3 });
    }
  }
}

const inode = (path: string) => statSync(path, { throwIfNoEntry: false })?.ino ?? 0;

async function sizeOf(args: string[], signal: AbortSignal): Promise<number> {
  const r = await exec("du", ["-sk", ...args], { timeoutMs: 10 * 60_000, signal });
  return (Number(/^\d+/.exec(r.stdout)?.[0]) || 0) * 1024;
}
