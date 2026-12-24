import { randomUUID } from "node:crypto";
import { Worker } from "node:worker_threads";
import type { ReplaceResult, TextQuery, TextSearch } from "../../../shared/work.ts";
import { AppError } from "../lib/errors.ts";
import { isSecretPath } from "../tools/guards.ts";
import type { Editing } from "./editing.ts";
import { type ChatFiles, filesOfAll } from "./files.ts";
import type { FinderJob, FinderResult } from "./finder.ts";

/** Longer than this no search takes that ends at all. */
const MAX_MS = 20_000;
/** Of how many replacements the old text is kept. */
const MAX_BACK = 10;

/** Search and replace in all files of a chat, for the user in the editor. Files that may hold secrets are never looked into. */
export class TextSearches {
  private readonly files: ChatFiles;
  private readonly editing: Editing;
  private readonly maxMs: number;
  /** By who asked: a new search of a page ends its last one. */
  private readonly running = new Map<string, () => void>();
  private readonly back = new Map<string, { threadId: string; files: { path: string; before: string; version: string }[] }>();

  constructor(files: ChatFiles, editing: Editing, maxMs = MAX_MS) {
    this.files = files;
    this.editing = editing;
    this.maxMs = maxMs;
  }

  async find(threadId: string, by: string, query: TextQuery, unsaved: Record<string, string>): Promise<TextSearch> {
    if (query.words === "") return { files: [], count: 0, more: false, big: 0 };
    const root = this.files.folderOf(threadId);
    const paths = (await filesOfAll(root)).filter((p) => !isSecretPath(p));
    paths.sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
    const r = await this.run(by, { root, paths, query, unsaved: Object.fromEntries(Object.entries(unsaved).filter(([p]) => !isSecretPath(p))), replace: null });
    if (r.kind !== "found") throw new Error("the search answered something else");
    return { files: r.files, count: r.count, more: r.more, big: r.big };
  }

  /** Only in files that still are as the user saw them. */
  async replace(threadId: string, by: string, query: TextQuery, text: string, wanted: { path: string; version: string; skip: number[] }[]): Promise<ReplaceResult> {
    const root = this.files.folderOf(threadId);
    const files: Record<string, { version: string; skip: number[] }> = {};
    for (const { path, version, skip } of wanted) {
      const at = this.files.locate(root, path);
      if (at !== null && at !== "outside" && !isSecretPath(path) && !isSecretPath(at.real)) files[path] = { version, skip };
    }
    const r = await this.run(by, { root, paths: [], query, unsaved: {}, replace: { text, files } });
    if (r.kind !== "replaced") throw new Error("the search answered something else");
    const left = r.changed.map((path) => ({ path, why: "It was changed since the search." }));
    const done: { path: string; before: string; version: string }[] = [];
    let count = 0;
    for (const f of r.files) {
      try {
        const saved = this.editing.save(threadId, f.path, f.after, f.version);
        if (saved.state === "saved") {
          done.push({ path: f.path, before: f.before, version: saved.version });
          count += f.count;
        } else left.push({ path: f.path, why: "It was changed since the search." });
      } catch (err) {
        if (!(err instanceof AppError)) throw err;
        left.push({ path: f.path, why: err.message });
      }
    }
    const id = randomUUID();
    if (done.length > 0) {
      this.back.set(id, { threadId, files: done });
      for (const old of this.back.keys()) if (this.back.size > MAX_BACK) this.back.delete(old);
    }
    return { count, files: done.length, left, back: done.length > 0 ? id : null };
  }

  /** The text from before, where nobody changed it since. */
  takeBack(threadId: string, id: string): { files: number; left: { path: string; why: string }[] } {
    const kept = this.back.get(id);
    if (!kept || kept.threadId !== threadId) throw new AppError("not_found", "This can no longer be taken back here. The Changes tab shows what is different, file by file.");
    this.back.delete(id);
    const left: { path: string; why: string }[] = [];
    for (const { path, before, version } of kept.files) {
      try {
        if (this.editing.save(threadId, path, before, version).state !== "saved") left.push({ path, why: "It was changed since." });
      } catch (err) {
        if (!(err instanceof AppError)) throw err;
        left.push({ path, why: err.message });
      }
    }
    return { files: kept.files.length - left.length, left };
  }

  stop(): void {
    for (const end of [...this.running.values()]) end();
  }

  private run(by: string, job: FinderJob): Promise<FinderResult> {
    this.running.get(by)?.();
    return new Promise((resolve, reject) => {
      const worker = new Worker(new URL("./finder.ts", import.meta.url), { workerData: job });
      const over = (then: () => void) => {
        clearTimeout(timer);
        if (this.running.get(by) === end) this.running.delete(by);
        void worker.terminate();
        then();
      };
      const end = () => over(() => reject(new AppError("conflict", "A newer search took the place of this one.")));
      const timer = setTimeout(() => over(() => reject(new AppError("busy", "The search took too long, so it was stopped. Search for something simpler, or only in some files."))), this.maxMs);
      this.running.set(by, end);
      worker.once("message", (r: FinderResult) => over(() => (r.kind === "wrong" ? reject(new AppError("bad_request", "This pattern has a mistake in it. Check its brackets, or switch “Pattern” off to search for the text as it is.")) : resolve(r))));
      worker.once("error", (err) => over(() => reject(err)));
    });
  }
}
