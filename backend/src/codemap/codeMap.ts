import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { AppError } from "../lib/errors.ts";
import { isSecretPath } from "../tools/guards.ts";
import { filesOfAll } from "../workspace/files.ts";
import { FolderWatch, NOISE } from "../workspace/watch.ts";
import { aboutText } from "./answers.ts";
import { type FileRow, MapStore, type News } from "./store.ts";
import { isOwnCode, langOf } from "./types.ts";
import { View } from "./view.ts";
import type { Hashed, Job, Told } from "./worker.ts";

const MOST_FILES = 20_000;
const MOST_BYTES = 1_000_000;
/** So many files are looked up one by one; for more all of them are read. */
const FEW = 200;
const AT_ONCE = 48;
const PER_WRITE = 24;
/** So long an answer is waited for when a folder is read for the first time. Codex gives up on a tool after a minute. */
const PATIENCE_MS = 50_000;
const MOST_VIEWS = 6;
const IDLE_MS = 60_000;
const CALM_MS = 60_000;
/** What a page shows is made again at most this often. */
const PAGE_MS = 5_000;
/** The text for the start of a chat may be so old: making it takes a moment in a big repo. */
const ABOUT_MS = 10 * 60_000;
const SWEEP_MS = 6 * 60 * 60_000;
/** The user's repos and the copies agents work in. */
const MOST_WATCHED = 24;
const NAMED = /(^|\/)(package\.json|[tj]sconfig(\.[\w-]+)?\.json|pubspec\.yaml|go\.mod|pyproject\.toml|requirements[\w.-]*\.txt|Pipfile|Cargo\.toml|[\w.-]+\.csproj|pom\.xml|build\.gradle(\.kts)?|libs\.versions\.toml|build\.sbt|composer\.json|Gemfile|Podfile|Package\.swift)$/;

interface Folder {
  /** The one that goes on now. */
  going: Promise<void> | null;
  done: number;
  total: number;
  /** Files that say what packages are called and used. */
  named: string[];
  view: View | null;
  /** What pages show, and when it was made. It may be a moment old: they are told as soon as they may ask for a newer one. */
  page: { view: View; named: readonly string[]; at: number; usedAt: number } | null;
  /** The next one is being made. */
  making: Promise<void> | null;
  telling: NodeJS.Timeout | undefined;
  usedAt: number;
  /** When its text for new chats was made. */
  toldAt: number;
  /** When all its files were compared with the disk for the last time. */
  lookedAt: number;
}

export interface CodeMapDeps {
  /** ":memory:" in tests. */
  file: string;
  isOn(): boolean;
  /** The user's repos, those used last first. */
  repos(): readonly { title: string; path: string }[];
  tell(): void;
  /** Shorter in tests. */
  patienceMs?: number;
  pageMs?: number;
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
  /** Files that change while nobody asks: the page shows it, and the next answer has nothing left to read. */
  private readonly watch = new FolderWatch((folders, names) => folders.forEach((f) => this.soon(f, names.get(f))), { most: MOST_WATCHED, quietMs: 150, everyMs: 1_500, counts: (name) => !NOISE.test(name) && (isOwnCode(name.replaceAll("\\", "/")) || NAMED.test(name) || !/\.\w+$/.test(name)) });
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
      if (!existsSync(path)) continue;
      this.watch.look(path);
      await this.fresh(path).catch((err: unknown) => this.over || console.error("the code of a repo could not be looked through", err));
    }
  }

  stop(): void {
    if (this.over) return;
    this.over = true;
    for (const t of this.timers) clearTimeout(t);
    this.watch.stop();
    this.endWorker();
    this.open?.close();
  }

  /** Read ahead: somebody will ask soon. A new copy of a repo has nearly the same files, so little is left to read. */
  soon(folder: string, only?: ReadonlySet<string> | null): void {
    if (!this.over && this.isOn() && existsSync(folder)) void this.fresh(folder, only ?? null).catch((err: unknown) => this.over || console.error("the code of a folder could not be looked through", err));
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

  /** When something in it was different for the last time. */
  changedAt(path: string): string | null {
    return this.store.folders().find((f) => f.path === path)?.at ?? null;
  }

  /** For the instructions of a chat. A copy that is just being made has the code of the repo it is made from. */
  startText(threadId: string, folder: string | null, repo: string | null): string {
    if (!this.isOn()) return "";
    const known = this.told.get(threadId);
    if (known !== undefined) return known;
    let about = "";
    try {
      about = [folder, repo].flatMap((f) => (f === null ? [] : [this.store.about(f)])).find((t) => t !== "") ?? "";
    } catch (err) {
      // A chat works without it too.
      console.error("the code map could not be opened", err);
    }
    this.told.set(threadId, about);
    return about;
  }

  /** The code of a folder as it is now. `calm` = for a page, which is told of changes: it may get one that is some seconds old. */
  async view(folder: string, calm = false): Promise<{ view: View; named: readonly string[] }> {
    const page = this.known.get(folder)?.page;
    if (calm && page && this.isGood(folder)) {
      page.usedAt = Date.now();
      return page;
    }
    this.watch.look(folder);
    const reading = calm ? this.makePage(folder) : this.fresh(folder);
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<"late">((r) => (timer = setTimeout(() => r("late"), this.deps.patienceMs ?? PATIENCE_MS)));
    const first = await Promise.race([reading.then(() => "ready" as const), late]).finally(() => clearTimeout(timer));
    const state = this.known.get(folder)!;
    if (first === "late") {
      reading.catch(() => {});
      throw new AppError("busy", `This code is being looked through for the first time: ${state.done} of ${state.total} files are done. Ask the same again now: the call waits until it is ready.`);
    }
    const id = this.store.isRead(folder);
    if (id === null) throw new AppError("not_found", "This folder is not there any more.");
    state.usedAt = Date.now();
    const got = calm && state.page ? state.page : { view: (state.view ??= new View(this.store, id, folder, state.named)), named: state.named };
    const open = [...this.known.values()].filter((f) => f.view || f.page).sort((a, b) => b.usedAt - a.usedAt);
    for (const f of open.slice(MOST_VIEWS)) f.view = f.page = null;
    return got;
  }

  /** What a page got last is still so, or so new that it has to do for now. */
  private isGood(folder: string): boolean {
    const { page, view, going, lookedAt } = this.known.get(folder)!;
    const now = Date.now();
    if (!page || !this.watch.watches(folder)) return false;
    return now - page.at < (this.deps.pageMs ?? PAGE_MS) || (page.view === view && going === null && now - lookedAt < CALM_MS && this.watch.isQuiet(folder));
  }

  /** One for all that a page asks at once. Agents that ask meanwhile come after it. */
  private makePage(folder: string): Promise<void> {
    const state = this.stateOf(folder);
    return (state.making ??= this.inTurn(state, async () => {
      await this.compare(folder, state);
      const id = this.over ? null : this.store.isRead(folder);
      if (id === null) return;
      state.view = state.page?.view === state.view && state.view ? state.view : await this.inPieces(View.inPieces(this.store, id, folder, state.named));
      const now = Date.now();
      state.page = { view: state.view, named: state.named, at: now, usedAt: now };
    }).finally(() => (state.making = null)));
  }

  private async inPieces<T>(work: Generator<void, T, void>): Promise<T> {
    for (;;) {
      const { done, value } = work.next();
      if (done) return value as T;
      await new Promise((r) => setImmediate(r));
      if (this.over) throw new Error("the app closes");
    }
  }

  /** Something is different: said once a page would get to see it. */
  private tellPages(state: Folder): void {
    const now = Date.now();
    if (state.page && now - state.page.usedAt > IDLE_MS) state.page = null;
    clearTimeout(state.telling);
    const wait = state.page ? state.page.at + (this.deps.pageMs ?? PAGE_MS) - now : 0;
    if (wait <= 0) this.deps.tell();
    else state.telling = setTimeout(() => this.over || this.deps.tell(), wait + 1).unref();
  }

  private stateOf(folder: string): Folder {
    const state = this.known.get(folder) ?? { going: null, done: 0, total: 0, named: [], view: null, page: null, making: null, telling: undefined, usedAt: 0, toldAt: 0, lookedAt: 0 };
    this.known.set(folder, state);
    return state;
  }

  /** Compared with the disk. Asked twice at once, the second one looks after the first: a file may have changed in between. */
  private fresh(folder: string, only: ReadonlySet<string> | null = null): Promise<void> {
    const state = this.stateOf(folder);
    return this.inTurn(state, () => this.compare(folder, state, only));
  }

  private inTurn(state: Folder, work: () => Promise<void>): Promise<void> {
    const before = state.going;
    const mine: Promise<void> = (before === null ? Promise.resolve() : before.catch(() => {})).then(work).finally(() => {
      if (state.going === mine) state.going = null;
      state.total = 0;
    });
    state.going = mine;
    return mine;
  }

  private async compare(folder: string, state: Folder, only: ReadonlySet<string> | null = null): Promise<void> {
    // Files that are known already need no look at the others: what git ignores is not among them.
    const known = only && only.size <= FEW && state.lookedAt > 0 ? this.store.isRead(folder) : null;
    const some = known !== null && [...only!].every((p) => this.store.file(known, p) !== null) ? only : null;
    const all = some ? [...some] : await filesOfAll(folder);
    if (this.over) return;
    if (!some) state.lookedAt = Date.now();
    const paths = all.filter((p) => isOwnCode(p) && !isSecretPath(p)).slice(0, MOST_FILES);
    const named = some ? state.named : all.filter((p) => NAMED.test(p) && !/(^|\/)(node_modules|\.?venv|site-packages)\//.test(p)).sort((a, b) => a.length - b.length).slice(0, 200);
    const { store } = this;
    const id = store.folder(folder);
    const old = new Map((some ? [...some].flatMap((p) => store.file(id, p) ?? []) : store.files(id)).map((f) => [f.path, f]));
    const rowOf: ReadonlyMap<string, FileRow> = new Map(old);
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
    const before = new Map([...changed.map((c) => c.path), ...gone, ...old.keys()].flatMap((p) => (rowOf.has(p) ? [[p, rowOf.get(p)!.blob] as const] : [])));
    // Deleted, renamed, or ignored by git from now on.
    gone.push(...old.keys());
    if (gone.length > 0) store.atOnce(() => gone.forEach((p) => store.drop(id, p)));
    [state.done, state.total] = [0, changed.length];
    if (changed.length > 0) {
      // How far it is only shows when it takes a while.
      if (changed.length > AT_ONCE) this.deps.tell();
      await this.read(folder, id, state, changed);
    }
    const first = store.isRead(folder) === null;
    if (!first && !this.over) this.note(id, changed, gone, before);
    const differs = first || gone.length > 0 || changed.length > 0;
    // Also the first time after a start: what they are called is not kept.
    if (differs || named.join("\n") !== state.named.join("\n")) {
      state.named = named;
      state.view = null;
      if (differs) store.done(id);
      if (first || Date.now() - state.toldAt > ABOUT_MS) {
        state.toldAt = Date.now();
        state.view = await this.inPieces(View.inPieces(store, id, folder, named));
        store.setAbout(id, aboutText(state.view, folder, named));
      }
      this.tellPages(state);
    }
  }

  /** What is different, for the page. A file that is gone and one that is new with the same content is one that moved. */
  private note(id: number, changed: readonly { path: string; mtime: number }[], gone: readonly string[], before: ReadonlyMap<string, number>): void {
    if (changed.length + gone.length === 0) return;
    const { store } = this;
    const now = changed.length <= FEW ? new Map(changed.flatMap(({ path }) => { const f = store.file(id, path); return f ? [[path, f.blob] as const] : []; })) : new Map(store.files(id).map((f) => [f.path, f.blob]));
    const left = new Map(gone.flatMap((p) => (before.has(p) ? [[before.get(p)!, p] as const] : [])));
    const at = new Date();
    const news: News[] = [];
    for (const { path, mtime } of changed) {
      const [was, is] = [before.get(path), now.get(path)];
      if (is === undefined || was === is) continue; // only touched
      const from = was === undefined ? left.get(is) : undefined;
      left.delete(is);
      const when = new Date(Math.min(at.getTime(), mtime)).toISOString();
      if (from !== undefined) news.push({ path, kind: "moved", was: from, at: at.toISOString(), added: [], changed: [], gone: [] });
      else news.push({ path, kind: was === undefined ? "new" : "changed", was: null, at: was === undefined ? at.toISOString() : when, ...different(was === undefined ? [] : store.partsOf(was), store.partsOf(is)) });
    }
    for (const path of left.values()) news.push({ path, kind: "gone", was: null, at: at.toISOString(), added: [], changed: [], gone: store.partsOf(before.get(path)!).map((p) => p.name) });
    if (news.length > 0) store.atOnce(() => store.addNews(id, news));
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
          const { file, means } = (await this.ask(n, { id: n, read: true })) as Told;
          // What can't be read stands there without anything in it, so it is not tried again until it changes.
          ready.push(() => store.put(id, row(store.keep(hash, lang, file ?? { lines: 0, doc: "", symbols: [], uses: [], imports: [], joins: [], texts: [], shapes: [], reads: [] }, means))));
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


type Part = ReturnType<MapStore["partsOf"]>[number];
/** By name. Of one that was changed only the innermost: a method, not its class too. */
export function different(was: readonly Part[], is: readonly Part[]): Pick<News, "added" | "changed" | "gone"> {
  const sums = (all: readonly Part[]) => {
    const by = new Map<string, Set<string>>();
    for (const p of all) by.set(p.name, (by.get(p.name) ?? new Set()).add(p.sum));
    return by;
  };
  const [old, now] = [sums(was), sums(is)];
  const other = is.filter((p) => !old.get(p.name)?.has(p.sum));
  const changed = other.filter((p) => old.has(p.name) && !other.some((o) => o !== p && o.line >= p.line && o.end <= p.end && o.end - o.line < p.end - p.line));
  const names = (all: readonly Part[]) => [...new Set(all.map((p) => p.name))].slice(0, 40);
  return { added: names(is.filter((p) => !old.has(p.name))), changed: names(changed), gone: names(was.filter((p) => !now.has(p.name))) };
}
