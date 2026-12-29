import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import type { CodeMapFolder } from "../../../shared/codemap.ts";
import { AppError } from "../lib/errors.ts";
import { isSecretPath } from "../tools/guards.ts";
import { filesOfAll } from "../workspace/files.ts";
import { aboutText } from "./answers.ts";
import { type FileRow, MapStore } from "./store.ts";
import { isOwnCode, langOf } from "./types.ts";
import { View } from "./view.ts";
import type { Hashed, Job, Told } from "./worker.ts";

const MOST_FILES = 20_000;
const MOST_BYTES = 1_000_000;
const AT_ONCE = 48;
const PER_WRITE = 24;
/** So long an answer is waited for when a folder is read for the first time. */
const PATIENCE_MS = 20_000;
const MOST_VIEWS = 4;
const IDLE_MS = 60_000;
/** The text for the start of a chat may be so old: making it takes a moment in a big repo. */
const ABOUT_MS = 10 * 60_000;
const SWEEP_MS = 6 * 60 * 60_000;
const NAMED = /(^|\/)(package\.json|[tj]sconfig(\.[\w-]+)?\.json|pubspec\.yaml|go\.mod|pyproject\.toml|requirements[\w.-]*\.txt|Pipfile)$/;

interface Folder {
  /** The one that goes on now. */
  going: Promise<void> | null;
  done: number;
  total: number;
  /** Files that say what packages are called and used. */
  named: string[];
  view: View | null;
  usedAt: number;
  /** When its text for new chats was made. */
  toldAt: number;
}

export interface CodeMapDeps {
  /** ":memory:" in tests. */
  file: string;
  isOn(): boolean;
  /** The user's repos, those used last first. */
  repos(): readonly { title: string; path: string }[];
  tell(): void;
}

/**
 * A map of the code in every folder agents work in: its classes, functions, components and routes, with their comments and
 * who uses them. Before each answer the folder is compared with the disk, so a changed file is read again and one that is gone
 * is gone here too, whoever changed it and however. See "Code map" in docs/pages.md.
 */
export class CodeMap {
  private readonly deps: CodeMapDeps;
  private open: MapStore | null = null;
  private readonly known = new Map<string, Folder>();
  /** What each chat was told at its start: it stays, so the chat's program goes on. */
  private readonly told = new Map<string, string>();
  private worker: Worker | null = null;
  private idle: NodeJS.Timeout | undefined;
  private timers: NodeJS.Timeout[] = [];
  private readonly waits = new Map<number, (m: Hashed | Told) => void>();
  private readonly failed = new Set<(err: Error) => void>();
  private next = 1;
  private over = false;
  private was: boolean;

  constructor(deps: CodeMapDeps) {
    this.deps = deps;
    this.was = deps.isOn();
  }

  /** Made when it is needed for the first time. */
  get store(): MapStore {
    return (this.open ??= new MapStore(this.deps.file));
  }

  isOn(): boolean {
    return this.deps.isOn();
  }

  /** The user changed a setting, maybe this one. */
  switched(): void {
    const on = this.isOn();
    if (on === this.was) return;
    this.was = on;
    this.told.clear();
    if (on && this.timers.length > 0) void this.readAll();
    this.deps.tell();
  }

  /** All repos once, one after the other, so the first chat in one finds its map ready. */
  start(): void {
    const tidy = () => {
      for (const f of this.store.folders()) if (!existsSync(f.path)) this.leave(f.path);
      this.store.sweep();
    };
    this.timers = [setTimeout(() => void this.readAll().finally(() => !this.over && tidy()), 5_000).unref(), setInterval(tidy, SWEEP_MS).unref()];
  }

  async readAll(): Promise<void> {
    for (const { path } of this.deps.repos()) {
      if (this.over || !this.isOn()) return;
      if (existsSync(path)) await this.fresh(path).catch((err: unknown) => this.over || console.error("the code of a repo could not be looked through", err));
    }
  }

  stop(): void {
    if (this.over) return;
    this.over = true;
    for (const t of this.timers) clearTimeout(t);
    this.endWorker();
    this.open?.close();
  }

  /** Read ahead: somebody will ask soon. A new copy of a repo has nearly the same files, so little is left to read. */
  soon(folder: string): void {
    if (!this.over && this.isOn() && existsSync(folder)) void this.fresh(folder).catch((err: unknown) => this.over || console.error("the code of a folder could not be looked through", err));
  }

  /** The folder is put away. */
  leave(folder: string): void {
    const id = this.store.folders().find((f) => f.path === folder)?.id;
    if (id !== undefined) this.store.atOnce(() => this.store.forget(id));
    this.known.delete(folder);
    this.deps.tell();
  }

  /** All of it is read anew, also what did not change. */
  async again(folder: string): Promise<void> {
    await this.known.get(folder)?.going?.catch(() => {});
    this.leave(folder);
    this.store.sweep();
    await this.fresh(folder);
  }

  forgetAll(): void {
    for (const f of this.store.folders()) this.leave(f.path);
    this.store.sweep();
  }

  list(): CodeMapFolder[] {
    const rows = this.store.all<{ path: string; at: string | null; files: number; symbols: number }>("SELECT d.path, d.at, (SELECT COUNT(*) FROM files WHERE folder = d.id) AS files, (SELECT COUNT(*) FROM files f JOIN symbols s ON s.blob = f.blob WHERE f.folder = d.id) AS symbols FROM folders d");
    return this.deps.repos().map(({ title, path }) => {
      const row = rows.find((r) => r.path === path);
      const now = this.known.get(path);
      return { path, title, files: row?.files ?? 0, symbols: row?.symbols ?? 0, at: row?.at ?? null, reading: now?.going && now.total > 0 ? { done: now.done, total: now.total } : null, there: existsSync(path) };
    });
  }

  /** For the instructions of a chat. A copy that is just being made has the code of the repo it is made from. */
  startText(threadId: string, folder: string | null, repo: string | null): string {
    if (!this.isOn()) return "";
    const known = this.told.get(threadId);
    if (known !== undefined) return known;
    const about = [folder, repo].flatMap((f) => (f === null ? [] : [this.store.about(f)])).find((t) => t !== "") ?? "";
    this.told.set(threadId, about);
    return about;
  }

  /** The code of a folder as it is now. */
  async view(folder: string): Promise<{ view: View; named: readonly string[] }> {
    const reading = this.fresh(folder);
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<"late">((r) => (timer = setTimeout(() => r("late"), PATIENCE_MS)));
    const first = await Promise.race([reading.then(() => "ready" as const), late]).finally(() => clearTimeout(timer));
    const state = this.known.get(folder)!;
    if (first === "late") {
      reading.catch(() => {});
      throw new AppError("busy", `This code is being looked through for the first time: ${state.done} of ${state.total} files are done. Ask again in a minute, and search the usual way until then.`);
    }
    const id = this.store.isRead(folder);
    if (id === null) throw new AppError("not_found", "This folder is not there any more.");
    state.usedAt = Date.now();
    if (!state.view) {
      state.view = new View(this.store, id, folder, state.named);
      const open = [...this.known.values()].filter((f) => f.view).sort((a, b) => b.usedAt - a.usedAt);
      for (const f of open.slice(MOST_VIEWS)) f.view = null;
    }
    return { view: state.view, named: state.named };
  }

  /** Compared with the disk. Asked twice at once, the second one looks after the first: a file may have changed in between. */
  private fresh(folder: string): Promise<void> {
    const state = this.known.get(folder) ?? { going: null, done: 0, total: 0, named: [], view: null, usedAt: 0, toldAt: 0 };
    this.known.set(folder, state);
    const before = state.going;
    const mine: Promise<void> = (before === null ? Promise.resolve() : before.catch(() => {})).then(() => this.compare(folder, state)).finally(() => {
      if (state.going === mine) state.going = null;
      state.total = 0;
    });
    state.going = mine;
    return mine;
  }

  private async compare(folder: string, state: Folder): Promise<void> {
    const all = await filesOfAll(folder);
    if (this.over) return;
    const paths = all.filter((p) => isOwnCode(p) && !isSecretPath(p)).slice(0, MOST_FILES);
    const named = all.filter((p) => NAMED.test(p) && !/(^|\/)(node_modules|\.?venv|site-packages)\//.test(p)).sort((a, b) => a.length - b.length).slice(0, 200);
    const { store } = this;
    const id = store.folder(folder);
    const old = new Map(store.files(id).map((f) => [f.path, f]));
    const changed: { path: string; size: number; mtime: number }[] = [];
    const gone: string[] = [];
    for (const path of paths) {
      const now = statSync(join(folder, path), { throwIfNoEntry: false });
      const row = old.get(path);
      old.delete(path);
      if (!now?.isFile() || now.size > MOST_BYTES) {
        if (row) gone.push(path);
      } else if (!row || row.size !== now.size || row.mtime !== now.mtimeMs) changed.push({ path, size: now.size, mtime: now.mtimeMs });
    }
    // Deleted, renamed, or ignored by git from now on.
    gone.push(...old.keys());
    if (gone.length > 0) store.atOnce(() => gone.forEach((p) => store.drop(id, p)));
    [state.done, state.total] = [0, changed.length];
    if (changed.length > 0) {
      this.deps.tell();
      await this.read(folder, id, state, changed);
    }
    const first = store.isRead(folder) === null;
    const differs = first || gone.length > 0 || changed.length > 0;
    // Also the first time after a start: what they are called is not kept.
    if (differs || named.join("\n") !== state.named.join("\n")) {
      state.named = named;
      state.view = null;
      if (differs) store.done(id);
      if (first || Date.now() - state.toldAt > ABOUT_MS) {
        state.toldAt = Date.now();
        state.view = new View(store, id, folder, named);
        store.setAbout(id, aboutText(state.view, folder, named));
      }
      this.deps.tell();
    }
  }

  private async read(folder: string, id: number, state: Folder, changed: readonly { path: string; size: number; mtime: number }[]): Promise<void> {
    const { store } = this;
    let ready: (() => void)[] = [];
    const write = () => {
      const now = ready;
      ready = [];
      if (now.length > 0 && !this.over) store.atOnce(() => now.forEach((w) => w()));
    };
    let at = 0;
    const one = async (): Promise<void> => {
      for (let f = changed[at++]; f !== undefined; f = changed[at++]) {
        const { path, size, mtime } = f;
        const lang = langOf(path)!;
        const n = this.next++;
        const { hash } = (await this.ask(n, { id: n, folder, path, lang })) as Hashed;
        const known = hash === null ? null : store.blob(hash);
        const row = (blob: number): FileRow => ({ path, blob, size, mtime });
        if (hash === null) ready.push(() => store.drop(id, path));
        else if (known !== null) {
          this.worker?.postMessage({ id: n, read: false });
          ready.push(() => store.put(id, row(known)));
        } else {
          const { file } = (await this.ask(n, { id: n, read: true })) as Told;
          // What can't be read stands there without anything in it, so it is not tried again until it changes.
          ready.push(() => store.put(id, row(store.keep(hash, lang, file ?? { lines: 0, doc: "", symbols: [], uses: [], imports: [] }))));
        }
        state.done++;
        if (ready.length >= PER_WRITE) write();
        if (state.done % 200 === 0) this.deps.tell();
        if (this.over) return;
      }
    };
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, changed.length) }, one));
    write();
  }

  private ask(id: number, message: Job | { id: number; read: true }): Promise<Hashed | Told> {
    clearTimeout(this.idle);
    const worker = (this.worker ??= this.newWorker());
    return new Promise((resolve, reject) => {
      const fail = (err: Error) => {
        this.waits.delete(id);
        reject(err);
      };
      this.failed.add(fail);
      this.waits.set(id, (m) => {
        this.waits.delete(id);
        this.failed.delete(fail);
        if (this.waits.size === 0) this.idle = setTimeout(() => this.waits.size === 0 && this.endWorker(), IDLE_MS).unref();
        resolve(m);
      });
      worker.postMessage(message);
    });
  }

  private newWorker(): Worker {
    const worker = new Worker(new URL("./worker.ts", import.meta.url));
    worker.unref();
    worker.on("message", (m: Hashed | Told) => this.waits.get(m.id)?.(m));
    worker.on("error", (err) => {
      if (this.worker === worker) this.endWorker(err instanceof Error ? err : new Error(String(err)));
    });
    return worker;
  }

  private endWorker(why = new Error("the reader of code was stopped")): void {
    clearTimeout(this.idle);
    const { worker } = this;
    this.worker = null;
    void worker?.terminate();
    for (const fail of [...this.failed]) fail(why);
    this.failed.clear();
  }
}

