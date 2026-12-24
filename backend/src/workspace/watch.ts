import { watch, type FSWatcher } from "node:fs";

/** Folders of the pages that are open; the longest unused one goes first. */
const MAX_WATCHED = 8;
const QUIET_MS = 300;
const AT_LEAST_EVERY_MS = 2000;
const NOISE = /(^|[/\\])(\.git|node_modules)([/\\]|$)/;

/** Tells when something changes in the folders somebody looks at. */
export class FolderWatch {
  private readonly tell: () => void;
  private readonly watched = new Map<string, FSWatcher>();
  private timer: NodeJS.Timeout | undefined;
  private since: number | null = null;

  constructor(tell: () => void) {
    this.tell = tell;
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
        if (name === null || !NOISE.test(name)) this.changed();
      });
      // The folder was deleted, or there are too many watchers: the page still asks again on its own.
      watcher.on("error", () => this.drop(folder));
      this.watched.set(folder, watcher);
    } catch {
      return;
    }
    if (this.watched.size > MAX_WATCHED) this.drop(this.watched.keys().next().value!);
  }

  stop(): void {
    clearTimeout(this.timer);
    for (const folder of [...this.watched.keys()]) this.drop(folder);
  }

  /** Once things are quiet, but not much later than they began. */
  private changed(): void {
    this.since ??= Date.now();
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.since = null;
      this.tell();
    }, Math.max(0, Math.min(QUIET_MS, this.since + AT_LEAST_EVERY_MS - Date.now())));
    this.timer.unref();
  }

  private drop(folder: string): void {
    this.watched.get(folder)?.close();
    this.watched.delete(folder);
  }
}
