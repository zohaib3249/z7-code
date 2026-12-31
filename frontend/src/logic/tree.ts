import type { FileRow, FolderView } from "../../../shared/protocol.ts";
import type { WsClient } from "../rpc/socket.ts";
import { Asker, isAbout } from "./asking.ts";
import { plainError } from "./errors.ts";

export const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
export const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
export const pathIn = (folder: string, name: string) => (folder === "" ? name : `${folder}/${name}`);
/** Where something is after `from` became `to`; null = it is not in there. */
export const movedTo = (path: string, from: string, to: string): string | null => (path === from ? to : path.startsWith(`${from}/`) ? to + path.slice(from.length) : null);

/** Of files and folders picked together, those that are not inside of another one of them. */
export const outermost = (paths: Iterable<string>): string[] => {
  const all = [...new Set(paths)];
  return all.filter((p) => !all.some((o) => p.startsWith(`${o}/`)));
};

/** What is picked in the list: the one the keys start from, and all that belong together. */
export interface Picks {
  at: string | null;
  /** Where a range begins. */
  from: string | null;
  all: ReadonlySet<string>;
}
export const onePick = (path: string | null): Picks => ({ at: path, from: path, all: new Set(path === null ? [] : [path]) });
/** `rows` as they stand in the list. `add` = Cmd or Ctrl, `range` = Shift. */
export function pickMore(now: Picks, rows: readonly string[], path: string, how: "add" | "range"): Picks {
  if (how === "add") {
    const all = new Set(now.all);
    if (!all.delete(path)) all.add(path);
    return { at: path, from: path, all };
  }
  const from = now.from !== null && rows.includes(now.from) ? now.from : path;
  const [a, b] = [rows.indexOf(from), rows.indexOf(path)].sort((x, y) => x - y) as [number, number];
  return { at: path, from, all: new Set(rows.slice(a, b + 1)) };
}

/** Something that is being named: new in `folder`, or `old` with another name. */
export type Naming = { folder: string; kind: "file" | "folder"; old: null } | { folder: string; kind: "file" | "folder"; old: string };

export type TreeLine =
  | { kind: "row"; key: string; depth: number; row: FileRow; open: boolean }
  | { kind: "name"; key: string; depth: number; naming: Naming }
  /** More than are listed. */
  | { kind: "more"; key: string; depth: number; folder: string; count: number }
  | { kind: "note"; key: string; depth: number; text: string; bad: boolean };

export interface Folder {
  /** Null = on its way. */
  view: FolderView | null;
  error: string | null;
  /** Also what is over the usual limit. */
  all: boolean;
}

/** The open folders as one list, so only the lines on the screen have to exist. */
export function treeLines(folders: ReadonlyMap<string, Folder>, open: ReadonlySet<string>, naming: Naming | null): TreeLine[] {
  const out: TreeLine[] = [];
  const inside = (folder: string, depth: number) => {
    const { view, error } = folders.get(folder) ?? { view: null, error: null };
    const note = (text: string, bad = false) => out.push({ kind: "note", key: `${folder}/:note`, depth, text, bad });
    if (naming?.folder === folder && naming.old === null) out.push({ kind: "name", key: ":new", depth, naming });
    if (!view) return note(error ?? "Loading…", error !== null);
    for (const row of view.rows) {
      if (naming !== null && naming.old === row.path) out.push({ kind: "name", key: row.path, depth, naming });
      else out.push({ kind: "row", key: row.path, depth, row, open: open.has(row.path) });
      if (row.kind === "folder" && open.has(row.path)) inside(row.path, depth + 1);
    }
    if (view.more > 0) out.push({ kind: "more", key: `${folder}/:more`, depth, folder, count: view.more });
    if (error !== null) note(error, true);
    else if (view.rows.length === 0 && folder !== "" && naming?.folder !== folder) note(view.hidden > 0 ? "Only files git leaves out" : "Empty");
  };
  inside("", 0);
  return out;
}

/** The lines to draw for this part of the screen. */
export function onScreen(count: number, row: number, top: number, height: number, spare = 15): [from: number, to: number] {
  const from = Math.max(0, Math.min(count, Math.floor(top / row)) - spare);
  return [from, Math.min(count, Math.ceil((top + height) / row) + spare)];
}

export interface TreeState {
  folders: ReadonlyMap<string, Folder>;
  open: ReadonlySet<string>;
  /** Files git leaves out are listed too. */
  ignored: boolean;
}

/** The files of a chat, folder by folder, as far as they were opened. Which folders are open is remembered in the browser. */
export class FileTree {
  private state: TreeState;
  private readonly listeners = new Set<() => void>();
  private readonly asked = new Map<string, number>();
  private n = 0;
  private readonly client: Pick<WsClient, "request" | "onChanged" | "onStatus" | "status">;
  private readonly threadId: string;
  private readonly storage: Pick<Storage, "getItem" | "setItem">;
  private readonly offs: (() => void)[] = [];
  private asker: Asker | null = null;
  private seen = true;

  constructor(client: Pick<WsClient, "request" | "onChanged" | "onStatus" | "status">, threadId: string, storage: Pick<Storage, "getItem" | "setItem">) {
    this.client = client;
    this.threadId = threadId;
    this.storage = storage;
    this.state = { folders: new Map(), open: new Set(), ignored: true, ...this.saved() };
  }

  /** Until `stop`. */
  start(): void {
    const asker = (this.asker = new Asker(() => this.loadAll()));
    asker.see(this.seen);
    this.offs.push(() => asker.stop(), this.client.onChanged((what, chats) => isAbout(what, chats, ["files"], this.threadId) && asker.changed()));
    this.offs.push(this.client.onStatus(() => this.client.status === "open" && this.refresh()));
    this.refresh();
  }

  stop(): void {
    for (const off of this.offs.splice(0)) off();
    this.asker = null;
  }

  getState = (): TreeState => this.state;
  onChange = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** The user did something. */
  refresh = (): void => {
    if (this.asker) this.asker.now();
    else void this.loadAll();
  };

  /** False = the list is not on the screen: what changes meanwhile is looked up when it is again. */
  see(seen: boolean): void {
    this.seen = seen;
    this.asker?.see(seen);
  }

  /** The top folder first: the server answers the others from the same list. */
  private async loadAll(): Promise<boolean> {
    if (this.client.status !== "open") return false;
    await Promise.all(["", ...this.state.open].map((folder) => this.load(folder)));
    return true;
  }

  toggle(folder: string, now = !this.state.open.has(folder)): void {
    if (now === this.state.open.has(folder)) return;
    const open = new Set(this.state.open);
    if (now) open.add(folder);
    else open.delete(folder);
    this.set({ open });
    if (now) void this.load(folder);
  }

  /** Open every folder on the way to it. */
  reveal(path: string): void {
    const parts = path.split("/").slice(0, -1);
    parts.forEach((_, i) => this.toggle(parts.slice(0, i + 1).join("/"), true));
  }

  foldAll(): void {
    this.set({ open: new Set() });
  }

  showIgnored(ignored: boolean): void {
    this.set({ ignored });
    this.refresh();
  }

  showAll(folder: string): void {
    this.put(folder, { all: true });
    void this.load(folder);
  }

  /** An open folder stays open under its new name. */
  moved(from: string, to: string): void {
    this.set({ open: new Set([...this.state.open].map((f) => movedTo(f, from, to) ?? f)) });
  }

  private async load(folder: string): Promise<void> {
    const mine = ++this.n;
    this.asked.set(folder, mine);
    const { ignored, folders } = this.state;
    const all = folders.get(folder)?.all ?? false;
    let patch: Partial<Folder>;
    try {
      patch = { view: await this.client.request("files.list", { threadId: this.threadId, path: folder, ignored: ignored || this.isIgnored(folder), all }), error: null };
    } catch (err) {
      patch = { error: plainError(err) };
    }
    if (this.asked.get(folder) !== mine) return;
    // It is gone: nothing to be sad about, its line went as well.
    if (patch.error && folder !== "" && !this.isListed(folder)) return this.toggle(folder, false);
    this.put(folder, patch);
  }

  /** What is in a folder git leaves out is left out too, so there it must be shown. */
  private isIgnored(folder: string): boolean {
    const parts = folder.split("/");
    return parts.some((_, i) => this.row(parts.slice(0, i + 1).join("/"))?.ignored);
  }
  private row(path: string): FileRow | undefined {
    return this.state.folders.get(folderOf(path))?.view?.rows.find((r) => r.path === path);
  }
  private isListed(path: string): boolean {
    return this.row(path) !== undefined;
  }

  private put(folder: string, patch: Partial<Folder>): void {
    this.set({ folders: new Map(this.state.folders).set(folder, { view: null, error: null, all: false, ...this.state.folders.get(folder), ...patch }) });
  }

  private set(patch: Partial<TreeState>): void {
    this.state = { ...this.state, ...patch };
    if (patch.open || patch.ignored !== undefined) {
      try {
        this.storage.setItem(this.key, JSON.stringify({ open: [...this.state.open], hideIgnored: !this.state.ignored }));
      } catch {
        // full: it is only not remembered
      }
    }
    for (const listener of [...this.listeners]) listener();
  }

  private get key(): string {
    return `z7:tree:${this.threadId}`;
  }
  private saved(): Partial<TreeState> {
    try {
      const { open, hideIgnored } = JSON.parse(this.storage.getItem(this.key) ?? "{}") as { open?: unknown; hideIgnored?: unknown };
      return { ...(Array.isArray(open) ? { open: new Set(open.filter((p) => typeof p === "string")) } : {}), ignored: hideIgnored !== true };
    } catch {
      return {};
    }
  }
}
