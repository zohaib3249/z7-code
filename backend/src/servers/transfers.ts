import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, renameSync, rmSync } from "node:fs";
import { mkdir, open } from "node:fs/promises";
import { join } from "node:path";
import type { Transfer } from "../../../shared/servers.ts";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import { checkFileName, checkPath, folderOf, joined, nameOf } from "./names.ts";
import { type Entry, isFile, isFolder, type Sftp, SftpError } from "./sftp.ts";

const KEEP = 30;
const PART = ".z7-part";

interface Job {
  t: Transfer;
  stop: AbortController;
  sftp: Promise<Sftp>;
  /** Of an upload. */
  to: string;
  replace: boolean;
}

/** Files on their way, both ways. In memory only. */
export class Transfers {
  private readonly jobs = new Map<string, Job>();
  private readonly deps: { changes: Changes; downloads: string; /** A file channel of its own, so looking around stays quick. */ open(serverId: string): Promise<Sftp> };

  constructor(deps: Transfers["deps"]) {
    this.deps = deps;
  }

  list(): Transfer[] {
    return [...this.jobs.values()].map((j) => ({ ...j.t })).reverse();
  }
  clear(): void {
    for (const [id, j] of this.jobs) if (j.t.state !== "running") this.jobs.delete(id);
    this.deps.changes.tell("servers");
  }
  stop(id: string): void {
    const j = this.jobs.get(id);
    if (j?.t.state === "running") this.over(j, "stopped");
  }
  stopAll(serverId?: string): void {
    for (const j of this.jobs.values()) if (j.t.state === "running" && (serverId === undefined || j.t.serverId === serverId)) this.over(j, "stopped");
  }

  private begin(serverId: string, way: Transfer["way"], name: string, files: number, bytes: number | null, to = "", replace = false): Job {
    const j: Job = { t: { id: randomUUID(), serverId, way, name, bytes, done: 0, files, state: "running", problem: null, path: null }, stop: new AbortController(), sftp: this.deps.open(serverId), to, replace };
    j.sftp.catch(() => {});
    this.jobs.set(j.t.id, j);
    for (const [id, old] of this.jobs) if (this.jobs.size > KEEP && old.t.state !== "running") this.jobs.delete(id);
    this.deps.changes.tell("servers");
    return j;
  }
  private over(j: Job, state: Transfer["state"], problem: string | null = null): void {
    if (j.t.state !== "running") return;
    Object.assign(j.t, { state, problem });
    j.stop.abort();
    // What runs still tidies up over it.
    setTimeout(() => void j.sftp.then((s) => s.end(), () => {}), state === "done" ? 0 : 2_000).unref();
    this.deps.changes.tell("servers");
  }
  private failed(j: Job, err: unknown): void {
    if (j.t.state !== "running") return;
    const code = (err as NodeJS.ErrnoException).code;
    if (!(err instanceof AppError) && !["ENOSPC", "EACCES", "EPERM"].includes(code ?? "")) console.error("a transfer failed", err);
    this.over(j, "failed", err instanceof AppError ? err.message : code === "ENOSPC" ? "The disk of this computer is full. Make room, then try again." : code === "EACCES" || code === "EPERM" ? "The file can't be written into your Downloads folder. Check that macOS lets the app use it (System Settings, Privacy, Files and Folders), then try again." : "This did not work. Try again.");
  }

  // ---------- down ----------

  download(serverId: string, given: readonly string[]): string {
    const paths = given.map(checkPath);
    if (paths.length === 0 || paths.includes("/")) throw new AppError("bad_request", "Choose files or folders to download.");
    const j = this.begin(serverId, "down", paths.length === 1 ? nameOf(paths[0]!) : `${paths.length} files and folders`, 0, null);
    void this.bring(j, paths).then(() => this.over(j, "done"), (err) => this.failed(j, err));
    return j.t.id;
  }

  private async bring(j: Job, paths: string[]): Promise<void> {
    const sftp = await j.sftp;
    const { signal } = j.stop;
    const all: { path: string; to: string[]; folder: boolean }[] = [];
    let bytes = 0;
    const add = async (path: string, to: string[], e: Pick<Entry, "mode" | "size" | "at" | "uid">) => {
      signal.throwIfAborted();
      if (isFile(e)) {
        all.push({ path, to, folder: false });
        bytes += e.size;
      } else if (isFolder(e)) {
        all.push({ path, to, folder: true });
        // A link in it could lead anywhere, also back up.
        for (const inner of (await sftp.list(path)).entries) await add(joined(path, inner.name), [...to, inner.name], inner);
      }
    };
    for (const p of paths) await add(p, [nameOf(p)], await sftp.stat(p));
    const files = all.filter((f) => !f.folder);
    if (all.length === 0) throw new AppError("bad_request", "There is nothing in it that can be downloaded.");
    Object.assign(j.t, { bytes, files: files.length });
    // One folder for several, so Downloads stays tidy.
    const alone = paths.length === 1;
    const name = alone ? nameOf(paths[0]!) : `Files from ${nameOf(folderOf(paths[0]!)) || "the server"}`;
    const part = join(this.deps.downloads, `.${name.slice(0, 200)}-${randomBytes(4).toString("hex")}${PART}`);
    const at = (to: string[]) => join(part, ...(alone ? to.slice(1) : to));
    try {
      if (!alone) await mkdir(part, { recursive: true });
      for (const f of all) {
        if (f.folder) {
          await mkdir(at(f.to), { recursive: true });
          continue;
        }
        const out = await open(at(f.to), "wx", 0o644);
        try {
          for await (const piece of sftp.parts(f.path, Infinity, signal)) {
            await out.writeFile(piece);
            j.t.done += piece.length;
          }
        } finally {
          await out.close();
        }
      }
      signal.throwIfAborted();
      const path = freeName(this.deps.downloads, name);
      renameSync(part, path);
      j.t.path = path;
    } catch (err) {
      rmSync(part, { recursive: true, force: true });
      throw err;
    }
  }

  // ---------- up ----------

  beginUpload(serverId: string, o: { to: string; name: string; files: number; bytes: number; replace: boolean }): string {
    return this.begin(serverId, "up", o.name, o.files, o.bytes, checkPath(o.to), o.replace).t.id;
  }

  /** One file of it. `path` = under the folder it goes to: "photos/a.jpg". */
  async take(id: string, given: string, body: AsyncIterable<Uint8Array>, gone: AbortSignal): Promise<void> {
    const j = this.jobs.get(id);
    if (!j || j.t.state !== "running") throw new AppError("conflict", "This upload was stopped.");
    const path = joined(j.to, given.split("/").map(checkFileName).join("/"));
    const signal = AbortSignal.any([j.stop.signal, gone]);
    try {
      const sftp = await j.sftp;
      await sftp.folders(folderOf(path));
      const old = await sftp.stat(path).catch((err: unknown) => {
        if (err instanceof SftpError && err.status === 2) return null;
        throw err;
      });
      if (old && (!j.replace || !isFile(old))) throw new AppError("conflict", `“${nameOf(path)}” is there already. Rename one of them, or say that it may be replaced.`);
      const part = joined(folderOf(path), `.${nameOf(path).slice(0, 200)}.${randomBytes(4).toString("hex")}${PART}`);
      try {
        await sftp.write(part, body, "new", (n) => (j.t.done += n), signal);
        signal.throwIfAborted();
        if (old) await sftp.mode(part, old.mode & 0o7777);
        await sftp.replace(part, path);
      } catch (err) {
        await sftp.remove(part).catch(() => {});
        throw err;
      }
    } catch (err) {
      if (gone.aborted) this.over(j, "stopped");
      this.failed(j, err);
      throw err instanceof AppError ? err : new AppError("conflict", j.t.problem ?? "This upload was stopped.");
    }
  }
  endUpload(id: string, problem: string | null): void {
    const j = this.jobs.get(id);
    if (j) this.over(j, problem === null ? "done" : "failed", problem);
  }
}

/** Nothing in Downloads is written over. */
function freeName(folder: string, name: string): string {
  const dot = name.lastIndexOf(".");
  const [start, end] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  for (let n = 1; ; n++) {
    const path = join(folder, `${start}${n === 1 ? "" : ` ${n}`}${end}`);
    if (!existsSync(path)) return path;
  }
}
