import { watch, type FSWatcher } from "node:fs";

/** Folders of the pages that are open; the longest unused one goes first. */
const MAX_WATCHED = 16;
const QUIET_MS = 300;
const AT_LEAST_EVERY_MS = 2000;
export const NOISE = /(^|[/\\])(\.git|node_modules)([/\\]|$)/;

/** Tells when something changes in the folders somebody looks at. */
export class FolderWatch {
  private readonly tell: (folders: readonly string[], names: ReadonlyMap<string, ReadonlySet<string> | null>) => void;
  private readonly how: { most: number; quietMs: number; everyMs: number; counts: (name: string) => boolean };
  /** What changed in each; null = the system didn't say which file. */
  private readonly now = new Map<string, Set<string> | null>();
  private readonly watched = new Map<string, FSWatcher>();
  private timer: NodeJS.Timeout | undefined;
  private since: number | null = null;

  constructor(tell: FolderWatch["tell"], how: Partial<FolderWatch["how"]> = {}) {
    this.tell = tell;
    this.how = { most: MAX_WATCHED, quietMs: QUIET_MS, everyMs: AT_LEAST_EVERY_MS, counts: (name) => !NOISE.test(name), ...how };
  }

  /** Somebody asked about this folder. */
  look(folder: string): void {
    const known = this.watched.get(folder);
    if (known) {
      this.watched.delete(folder);
      this.watched.set(folder, known);
      return;
    }
    try {
      const watcher = watch(folder, { recursive: true, persistent: false }, (_, name) => {
        if (name === null || this.how.counts(name)) this.changed(folder, name);
      });
      // The folder was deleted, or there are too many watchers: the page still asks again on its own.
      watcher.on("error", () => this.drop(folder));
      this.watched.set(folder, watcher);
    } catch {
      return;
    }
    if (this.watched.size > this.how.most) this.drop(this.watched.keys().next().value!);
  }

  watches(folder: string): boolean {
    return this.watched.has(folder);
  }

  /** It is watched, and nothing happened that was not told yet. */
  isQuiet(folder: string): boolean {
    return this.watched.has(folder) && !this.now.has(folder);
  }

  stop(): void {
    clearTimeout(this.timer);
    for (const folder of [...this.watched.keys()]) this.drop(folder);
  }

  /** Once things are quiet, but not much later than they began. */
  private changed(folder: string, name: string | null): void {
    const names = this.now.has(folder) ? this.now.get(folder)! : new Set<string>();
    this.now.set(folder, name === null || names === null ? null : names.add(name.replaceAll("\\", "/")));
    this.since ??= Date.now();
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.since = null;
      const names = new Map(this.now);
      this.now.clear();
      this.tell([...names.keys()], names);
    }, Math.max(0, Math.min(this.how.quietMs, this.since + this.how.everyMs - Date.now())));
    this.timer.unref();
  }

  private drop(folder: string): void {
    this.watched.get(folder)?.close();
    this.watched.delete(folder);
  }
}
