import type { FileChanges, TextChange } from "../../../shared/language.ts";
import type { LineEnds, OpenedFile } from "../../../shared/protocol.ts";
import type { WsClient } from "../rpc/socket.ts";
import { isAbout } from "./asking.ts";
import type { Draft, Drafts } from "./drafts.ts";
import { plainError } from "./errors.ts";
import { applied } from "./language.ts";
import { movedTo, nameOf } from "./tree.ts";

/** The text of an open file, as the editor holds it. Lines end with "\n". */
export interface Buffer {
  get(): string;
  /** Changes only what is different, and can be undone. */
  set(text: string): void;
  /** The same, piece by piece, so that the cursor stays where it is. */
  change?(changes: readonly TextChange[]): void;
  close(): void;
}

export interface Doc {
  path: string;
  /** Null = on its way. */
  view: OpenedFile | null;
  /** Its text, as long as the editor is still on its way. */
  early: string | null;
  error: string | null;
  unsaved: boolean;
  /** `waiting` = as soon as the server is back. */
  saving: "no" | "now" | "waiting";
  /** Deleted or moved while it was open. */
  gone: boolean;
  /** Somebody changed the file while there is text of ours that is not saved. */
  theirs: { text: string; version: string } | null;
  /** The browser could not keep the text. */
  notKept: boolean;
}

export interface Group {
  tabs: readonly string[];
  active: string | null;
  /** Only looked at: the next one takes its place. */
  glance: string | null;
}

export interface DeskState {
  docs: ReadonlyMap<string, Doc>;
  /** One, or two side by side. */
  groups: readonly Group[];
  focus: number;
  /** Everything with text that is not saved, also what is not open. */
  unsaved: ReadonlySet<string>;
  /** A line to go to; a new object goes there again. */
  jump: { path: string; line: number; mark?: { column: number; length: number } | undefined } | null;
}

/** What the browser's other tabs are told. `text` null = thrown away. */
export interface DeskNews {
  path: string;
  text: string | null;
}
export interface Channel {
  post(news: DeskNews): void;
  listen(fn: (news: DeskNews) => void): void;
  close(): void;
}

export interface DeskDeps {
  client: Pick<WsClient, "request" | "onChanged" | "onStatus" | "status">;
  threadId: string;
  /** `onEdit` = the user typed. */
  buffer: (path: string, text: string, onEdit: () => void) => Buffer;
  /** Waited for before the first `buffer`: the editor may still be on its way. */
  ready?: () => Promise<void>;
  drafts: Drafts;
  channel: () => Channel;
  storage: Pick<Storage, "getItem" | "setItem">;
  settleMs?: number;
  /** Before the user saves: puts the text in order, if the user wants that. */
  tidy?: (path: string) => Promise<void>;
}

const EMPTY: Group = { tabs: [], active: null, glance: null };
const NEW: Omit<Doc, "path"> = { view: null, early: null, error: null, unsaved: false, saving: "no", gone: false, theirs: null, notKept: false };

/** The open files of a chat: what is on the disk, what the user wrote, and how the two come together. Nobody's text is ever dropped without a word. */
export class Desk {
  private readonly deps: DeskDeps;
  private state: DeskState;
  private readonly listeners = new Set<() => void>();
  private readonly buffers = new Map<string, Buffer>();
  /** What our text was made from. `text` null = not known any more. */
  private readonly bases = new Map<string, { version: string | null; text: string | null }>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly shown = new Set<string>();
  /** Shown without a tab, beside an older version of it. */
  private held: string | null = null;
  private readonly loads = new Map<string, number>();
  private kept: Promise<Map<string, Draft>>;
  private channel: Channel | null = null;
  private n = 0;
  private quiet = false;
  private checking: Promise<void> | null = null;
  private checkAgain = false;
  private readonly offs: (() => void)[] = [];

  constructor(deps: DeskDeps) {
    this.deps = deps;
    this.state = { docs: new Map(), groups: [EMPTY], focus: 0, unsaved: new Set(), jump: null, ...this.saved() };
    this.kept = deps.drafts.all(deps.threadId).then(
      (all) => new Map(all.map((d) => [d.path, d])),
      () => new Map(),
    );
  }

  start(): void {
    const { client } = this.deps;
    this.channel = this.deps.channel();
    this.offs.push(
      client.onChanged((what, chats) => isAbout(what, chats, ["files"], this.deps.threadId) && this.check()),
      client.onStatus(() => client.status === "open" && this.back()),
    );
    this.channel.listen((news) => this.heard(news));
    void this.kept.then((kept) => this.set({ unsaved: new Set([...this.state.unsaved, ...kept.keys()]) }));
    for (const g of this.state.groups) if (g.active) this.need(g.active);
    if (this.held !== null) this.need(this.held);
  }

  stop(): void {
    for (const off of this.offs.splice(0)) off();
    for (const path of [...this.timers.keys()]) this.settle(path);
    for (const b of this.buffers.values()) b.close();
    this.buffers.clear();
    this.channel?.close();
    this.channel = null;
    // Started again, it reads everything anew.
    this.bases.clear();
    this.state = { ...this.state, docs: new Map() };
  }

  getState = (): DeskState => this.state;
  onChange = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  /** What is not saved yet, by path, without files that may hold secrets. */
  unsavedTexts = (): Record<string, string> => Object.fromEntries([...this.state.docs.values()].filter((d) => d.unsaved && !this.isSecret(d.path) && this.buffers.has(d.path)).map((d) => [d.path, this.buffers.get(d.path)!.get()]));
  bufferOf = (path: string): Buffer | undefined => this.buffers.get(path);

  // ---------- what is on the screen ----------

  /** `glance` = the next file that is only looked at takes its place. */
  open(path: string, { line = null, mark, glance = false, group = this.state.focus }: { line?: number | null; /** Marked from this column on. */ mark?: { column: number; length: number } | undefined; glance?: boolean; group?: number } = {}): void {
    this.group(group, (g) => {
      const isNew = !g.tabs.includes(path);
      const old = isNew && glance ? g.glance : null;
      const at = old === null ? g.tabs.indexOf(g.active ?? "") + 1 : g.tabs.indexOf(old);
      return {
        tabs: isNew ? [...g.tabs.slice(0, at), path, ...g.tabs.slice(old === null ? at : at + 1)] : g.tabs,
        active: path,
        glance: isNew && glance ? path : g.glance === path && !glance ? null : g.glance,
      };
    });
    this.set({ focus: group, jump: line === null ? this.state.jump : { path, line, mark } });
    this.tidy();
    this.need(path);
  }

  hold(path: string | null): void {
    this.held = path;
    this.tidy();
    if (path !== null) this.need(path);
  }

  keep(path: string): void {
    this.state.groups.forEach((g, i) => g.glance === path && this.group(i, (x) => ({ ...x, glance: null })));
  }

  focus(group: number): void {
    if (group !== this.state.focus && this.state.groups[group]) this.set({ focus: group });
  }

  /** The same file a second time, beside the first. */
  split(): void {
    const { groups, focus } = this.state;
    if (groups.length > 1) return this.set({ focus: 1 - focus });
    const { active } = groups[0]!;
    this.set({ groups: [groups[0]!, { tabs: active === null ? [] : [active], active, glance: null }], focus: 1 });
  }

  /** Is this the last place it is open in? Then what is not saved needs a word first. */
  isLast(path: string): boolean {
    return this.state.groups.reduce((n, g) => n + (g.tabs.includes(path) ? 1 : 0), 0) < 2;
  }

  /** Closed since the page was opened, the last one at the end. */
  private readonly gone: string[] = [];
  reopen(): void {
    const open = new Set(this.state.groups.flatMap((g) => g.tabs));
    for (let path = this.gone.pop(); path !== undefined; path = this.gone.pop()) if (!open.has(path)) return this.open(path);
  }

  /** What was not saved stays in the browser unless `drop`. */
  close(path: string, group = this.state.focus, drop = false): void {
    this.gone.push(path);
    if (drop) this.drop(path);
    this.group(group, (g) => {
      const at = g.tabs.indexOf(path);
      const tabs = g.tabs.filter((t) => t !== path);
      return { tabs, active: g.active === path ? (tabs[Math.min(at, tabs.length - 1)] ?? null) : g.active, glance: g.glance === path ? null : g.glance };
    });
    const { groups, focus } = this.state;
    if (groups.length > 1 && groups[group]!.tabs.length === 0) this.set({ groups: groups.filter((_, i) => i !== group), focus: 0 });
    else this.set({ focus });
    this.tidy();
    const { active } = this.state.groups[this.state.focus]!;
    if (active) this.need(active);
  }

  /** The order of the tabs, or to the other side. */
  moveTab(path: string, from: number, to: number, before: string | null): void {
    if (from === to && before === path) return;
    if (from !== to) this.group(from, (g) => ({ tabs: g.tabs.filter((t) => t !== path), active: g.active === path ? (g.tabs.filter((t) => t !== path)[0] ?? null) : g.active, glance: g.glance === path ? null : g.glance }));
    this.group(to, (g) => {
      const rest = g.tabs.filter((t) => t !== path);
      const at = before === null ? rest.length : rest.indexOf(before);
      return { ...g, tabs: [...rest.slice(0, at), path, ...rest.slice(at)], active: path };
    });
    const groups = this.state.groups.filter((g) => g.tabs.length > 0);
    this.set({ groups: groups.length === 0 ? [EMPTY] : groups, focus: groups.length > 1 ? to : 0 });
    this.need(path);
  }

  // ---------- files ----------

  /** The user wants to see what is in it, though it may hold passwords. */
  showSecret(path: string): void {
    this.shown.add(path);
    void this.load(path);
  }

  again(path: string): void {
    void this.load(path);
  }

  /** `ends` = and from now on all its lines end like this. */
  async save(path: string, ends?: LineEnds): Promise<void> {
    const buffer = this.buffers.get(path);
    const doc = this.state.docs.get(path);
    if (!buffer || !doc || doc.saving === "now" || doc.theirs || !(doc.unsaved || doc.gone || ends)) return;
    const { client, threadId } = this.deps;
    if (client.status !== "open") return this.patch(path, ends ? { error: "Z7 Code can't be reached, so the line ends are as before. Pick them again when it is back." } : { saving: "waiting" });
    this.patch(path, { saving: "now", error: null });
    // Saving comes first: whatever goes wrong with the rest is no reason not to.
    if (this.deps.tidy) await this.deps.tidy(path).catch((err: unknown) => console.error("not tidied up before saving", err));
    const text = buffer.get();
    const base = doc.gone ? null : (this.bases.get(path)?.version ?? null);
    try {
      const r = await client.request("code.save", { threadId, path, text, base, ...(ends && { ends }) });
      this.patch(path, { saving: "no" });
      if (r.state === "gone") return this.patch(path, { gone: true });
      if (r.state === "changed") return this.meet(path, r.text, r.version);
      this.bases.set(path, { version: r.version, text });
      const { view } = this.state.docs.get(path) ?? {};
      this.patch(path, { gone: false, ...(ends && view?.state === "text" && { view: { ...view, ends } }) });
      this.settle(path);
    } catch (err) {
      // Lost on the way: it is not known whether it arrived. The next look at the file tells.
      const away = (client.status as string) !== "open";
      this.patch(path, { saving: away ? "waiting" : "no", error: away ? null : plainError(err) });
    }
  }

  async saveAll(): Promise<void> {
    await Promise.all([...this.state.docs.values()].filter((d) => d.unsaved).map((d) => this.save(d.path)));
  }

  /**
   * Changes in several files at once, from a rename or a fix. Open files change in the editor and are not saved yet; the
   * others are saved right away. What could not be changed comes back.
   */
  async change(files: FileChanges): Promise<string[]> {
    const { client, threadId } = this.deps;
    const left: string[] = [];
    for (const { path, changes } of files) {
      const buffer = this.buffers.get(path);
      if (buffer) {
        if (this.state.docs.get(path)?.theirs) left.push(path);
        else if (buffer.change) buffer.change(changes);
        else buffer.set(applied(buffer.get(), changes));
        continue;
      }
      try {
        const now = await client.request("code.open", { threadId, path, secret: false });
        if (now.state !== "text" || now.readOnly !== null || this.state.unsaved.has(path)) left.push(path);
        else if ((await client.request("code.save", { threadId, path, text: applied(now.text, changes), base: now.version })).state !== "saved") left.push(path);
      } catch {
        left.push(path);
      }
    }
    return left;
  }

  /** Two texts of one file: ours goes over theirs. */
  async keepMine(path: string): Promise<void> {
    const { theirs } = this.state.docs.get(path) ?? {};
    if (!theirs) return;
    this.bases.set(path, theirs);
    this.patch(path, { theirs: null, unsaved: true });
    await this.save(path);
  }

  /** Ours goes; undo in the editor brings it back. */
  takeTheirs(path: string): void {
    const { theirs } = this.state.docs.get(path) ?? {};
    if (!theirs) return;
    this.bases.set(path, theirs);
    this.write(path, theirs.text);
    this.patch(path, { theirs: null });
    this.settle(path);
  }

  /** Back to what is saved. */
  drop(path: string): void {
    clearTimeout(this.timers.get(path));
    this.timers.delete(path);
    const doc = this.state.docs.get(path);
    const text = doc?.theirs?.text ?? this.bases.get(path)?.text;
    if (doc?.theirs) this.bases.set(path, doc.theirs);
    if (doc?.unsaved && typeof text === "string") this.write(path, text);
    this.patch(path, { unsaved: false, theirs: null });
    this.forget(path);
    this.channel?.post({ path, text: null });
  }

  moved(from: string, to: string): void {
    const docs = new Map(this.state.docs);
    const unsaved = new Set(this.state.unsaved);
    for (const path of new Set([...docs.keys(), ...unsaved])) {
      const next = movedTo(path, from, to);
      if (next === null) continue;
      this.settle(path);
      const [doc, buffer, base] = [docs.get(path), this.buffers.get(path), this.bases.get(path)];
      docs.delete(path);
      if (doc) docs.set(next, { ...doc, path: next, gone: false });
      if (buffer) {
        this.buffers.set(next, this.deps.buffer(next, buffer.get(), () => this.edited(next)));
        this.buffers.delete(path);
        buffer.close();
      }
      if (base) this.bases.set(next, base);
      this.bases.delete(path);
      if (this.shown.delete(path)) this.shown.add(next);
      if (unsaved.delete(path)) {
        unsaved.add(next);
        void this.kept.then(async (kept) => {
          const draft = kept.get(path);
          await this.forget(path);
          if (draft) await this.store({ ...draft, path: next });
        });
      }
    }
    const name = (p: string) => movedTo(p, from, to) ?? p;
    this.set({ docs, unsaved, groups: this.state.groups.map((g) => ({ tabs: g.tabs.map(name), active: g.active && name(g.active), glance: g.glance && name(g.glance) })) });
  }

  /** What is on the disk now? Asked whenever something changed there. */
  check = (): Promise<void> => {
    if (this.checking) {
      this.checkAgain = true;
      return this.checking;
    }
    this.checking = this.look().finally(() => {
      this.checking = null;
      if (this.checkAgain) {
        this.checkAgain = false;
        void this.check();
      }
    });
    return this.checking;
  };

  private async look(): Promise<void> {
    const { client, threadId } = this.deps;
    const docs = [...this.state.docs.values()].filter((d) => d.view !== null && d.saving !== "now");
    if (docs.length === 0 || client.status !== "open") return;
    const paths = docs.map((d) => d.path).slice(0, 200);
    let versions: Record<string, string | null>;
    try {
      ({ versions } = await client.request("code.versions", { threadId, paths }));
    } catch {
      return; // asked again with the next change
    }
    await Promise.all(
      docs.map(({ path }) => {
        const doc = this.state.docs.get(path);
        if (!doc || doc.saving === "now") return;
        const now = versions[path] ?? null;
        const known = doc.theirs?.version ?? this.bases.get(path)?.version ?? null;
        if (doc.view?.state === "text" && now === known && !doc.gone) return;
        if (now === null && doc.gone) return;
        return this.load(path);
      }),
    );
  }

  private need(path: string): void {
    if (!this.state.docs.has(path)) void this.load(path);
  }

  private async load(path: string): Promise<void> {
    const mine = ++this.n;
    this.loads.set(path, mine);
    if (!this.state.docs.has(path)) this.patch(path, {});
    let view: OpenedFile;
    try {
      view = await this.deps.client.request("code.open", { threadId: this.deps.threadId, path, secret: this.shown.has(path) });
    } catch (err) {
      if (this.loads.get(path) === mine) this.patch(path, { error: plainError(err) });
      return;
    }
    const draft = (await this.kept).get(path);
    if (view.state === "text" || draft) {
      const early = draft?.text ?? (view.state === "text" ? view.text : null);
      const show = setTimeout(() => this.loads.get(path) === mine && this.state.docs.get(path)?.view === null && this.patch(path, { early }));
      try {
        await this.deps.ready?.();
      } catch (err) {
        console.error("no editor", err);
        if (this.loads.get(path) === mine) this.patch(path, { early: null, error: "The editor could not be loaded. Check that Z7 Code is still running, then reload the page." });
        return;
      } finally {
        clearTimeout(show);
      }
    }
    if (this.loads.get(path) !== mine || !this.state.docs.has(path)) return;
    const ours = this.buffers.get(path);
    if (view.state !== "text") {
      if (view.state === "gone" && (ours || draft)) {
        if (!ours) {
          this.bases.set(path, { version: draft!.base, text: null });
          this.make(path, draft!.text);
        }
        const before = this.state.docs.get(path)!.view;
        return this.patch(path, { early: null, view: before?.state === "text" ? before : { state: "text", text: "", version: "", sizeBytes: 0, older: false, ends: "lf", readOnly: null, secret: false }, gone: true, unsaved: this.state.docs.get(path)!.unsaved || !ours, error: null });
      }
      // It is something else now. Text of ours stays where it is until it is saved elsewhere or dropped.
      if (this.state.docs.get(path)!.unsaved) return this.patch(path, { error: "This is no longer a text file. Your text is still here: copy it to keep it." });
      this.buffers.get(path)?.close();
      this.buffers.delete(path);
      return this.patch(path, { view, early: null, error: null, gone: false });
    }
    if (!ours) {
      if (draft) {
        this.make(path, draft.text);
        this.bases.set(path, draft.base === view.version ? { version: view.version, text: view.text } : { version: draft.base, text: null });
        this.patch(path, { view, early: null, error: null, gone: false, unsaved: true });
        if (draft.base !== view.version) this.meet(path, view.text, view.version);
        else this.settle(path);
        return;
      }
      this.make(path, view.text);
      this.bases.set(path, { version: view.version, text: view.text });
      return this.patch(path, { view, early: null, error: null, gone: false });
    }
    this.patch(path, { view, early: null, error: null, gone: false });
    this.meet(path, view.text, view.version);
  }

  /** The file has this text now. */
  private meet(path: string, text: string, version: string): void {
    const { unsaved } = this.state.docs.get(path)!;
    if (version === this.bases.get(path)?.version) return this.patch(path, { theirs: null });
    if (unsaved && this.buffers.get(path)!.get() !== text) return this.patch(path, { theirs: { text, version }, saving: "no" });
    this.bases.set(path, { version, text });
    this.write(path, text);
    this.patch(path, { theirs: null });
    this.settle(path);
  }

  private make(path: string, text: string): void {
    this.buffers.set(path, this.deps.buffer(path, text, () => this.edited(path)));
  }

  private write(path: string, text: string): void {
    this.quiet = true;
    try {
      this.buffers.get(path)?.set(text);
    } finally {
      this.quiet = false;
    }
  }

  private edited(path: string): void {
    if (this.quiet) return;
    this.keep(path);
    if (!this.state.docs.get(path)?.unsaved) this.patch(path, { unsaved: true });
    clearTimeout(this.timers.get(path));
    this.timers.set(path, setTimeout(() => this.settle(path), this.deps.settleMs ?? 250));
  }

  /** Is it still different, and if so: put it where a reload finds it, and show it in the other tabs. */
  private settle(path: string): void {
    const typed = this.timers.has(path);
    clearTimeout(this.timers.get(path));
    this.timers.delete(path);
    const [doc, buffer] = [this.state.docs.get(path), this.buffers.get(path)];
    if (!doc || !buffer || (!doc.unsaved && !typed)) return;
    const text = buffer.get();
    const base = this.bases.get(path);
    if (text === base?.text && !doc.theirs && !doc.gone) {
      this.patch(path, { unsaved: false });
      void this.forget(path);
      if (typed) this.tell(path, text);
      return;
    }
    if (!doc.unsaved) this.patch(path, { unsaved: true });
    if (this.isSecret(path)) return;
    void this.store({ threadId: this.deps.threadId, path, text, base: base?.version ?? null, at: Date.now() });
    if (typed) this.tell(path, text);
  }

  private tell(path: string, text: string): void {
    if (!this.isSecret(path)) this.channel?.post({ path, text });
  }

  /** Never put anywhere but in its file. */
  private isSecret(path: string): boolean {
    const { view } = this.state.docs.get(path) ?? {};
    return view?.state === "text" && view.secret;
  }

  private heard({ path, text }: DeskNews): void {
    const [doc, base] = [this.state.docs.get(path), this.bases.get(path)];
    if (doc && this.buffers.has(path)) {
      const next = text ?? doc.theirs?.text ?? base?.text;
      if (typeof next === "string" && next !== this.buffers.get(path)!.get()) this.write(path, next);
      if (text === null && doc.theirs) this.bases.set(path, doc.theirs);
      this.patch(path, { unsaved: text !== null && text !== base?.text, ...(text === null ? { theirs: null } : {}) });
    }
    const unsaved = new Set(this.state.unsaved);
    void this.kept.then((kept) => (text === null || text === base?.text ? kept.delete(path) : kept.set(path, { threadId: this.deps.threadId, path, text, base: base?.version ?? null, at: Date.now() })));
    if (text === null || text === base?.text) unsaved.delete(path);
    else unsaved.add(path);
    this.set({ unsaved });
  }

  private async store(draft: Draft): Promise<void> {
    (await this.kept).set(draft.path, draft);
    try {
      await this.deps.drafts.put(draft);
      if (this.state.docs.get(draft.path)?.notKept) this.patch(draft.path, { notKept: false });
    } catch {
      this.patch(draft.path, { notKept: true });
    }
  }
  private async forget(path: string): Promise<void> {
    if (!(await this.kept).delete(path)) return;
    await this.deps.drafts.remove(this.deps.threadId, path).catch(() => {});
  }
  /** Everything not saved, with its text, for when there is no file to show it in. */
  leftovers = async (): Promise<Draft[]> => [...(await this.kept).values()];

  /** The server is back. */
  private back(): void {
    for (const d of this.state.docs.values()) {
      if (d.view === null) void this.load(d.path);
      else if (d.saving === "waiting") {
        this.patch(d.path, { saving: "no" });
        void this.save(d.path);
      }
    }
    void this.check();
  }

  /** What is open nowhere is put away; its unsaved text is in the browser. */
  private tidy(): void {
    const open = new Set([...this.state.groups.flatMap((g) => g.tabs), ...(this.held === null ? [] : [this.held])]);
    const docs = new Map(this.state.docs);
    for (const path of [...docs.keys()]) {
      if (open.has(path)) continue;
      this.settle(path);
      docs.delete(path);
      this.buffers.get(path)?.close();
      this.buffers.delete(path);
      this.bases.delete(path);
      this.shown.delete(path);
      this.loads.delete(path);
    }
    if (docs.size !== this.state.docs.size) this.set({ docs });
  }

  private group(at: number, change: (g: Group) => Group): void {
    this.set({ groups: this.state.groups.map((g, i) => (i === at ? change(g) : g)) });
  }

  private patch(path: string, patch: Partial<Doc>): void {
    const old = this.state.docs.get(path);
    if (!old && Object.keys(patch).length > 0 && patch.unsaved !== false) return;
    const docs = new Map(this.state.docs);
    if (old || Object.keys(patch).length === 0) docs.set(path, { ...NEW, path, ...old, ...patch });
    let { unsaved } = this.state;
    if (patch.unsaved !== undefined && patch.unsaved !== unsaved.has(path)) {
      unsaved = new Set(unsaved);
      if (patch.unsaved) (unsaved as Set<string>).add(path);
      else (unsaved as Set<string>).delete(path);
    }
    this.set({ docs, unsaved });
  }

  private set(patch: Partial<DeskState>): void {
    this.state = { ...this.state, ...patch };
    if (patch.groups || patch.focus !== undefined) {
      try {
        this.deps.storage.setItem(this.key, JSON.stringify({ groups: this.state.groups, focus: this.state.focus }));
      } catch {
        // full: it is only not remembered
      }
    }
    for (const listener of [...this.listeners]) listener();
  }

  private get key(): string {
    return `z7:desk:${this.deps.threadId}`;
  }
  private saved(): Partial<DeskState> {
    try {
      const { groups, focus } = JSON.parse(this.deps.storage.getItem(this.key) ?? "{}") as { groups?: Group[]; focus?: number };
      const good = (groups ?? []).slice(0, 2).map((g) => {
        const tabs = [...new Set(g.tabs.filter((t) => typeof t === "string"))];
        return { tabs, active: tabs.includes(g.active!) ? g.active : (tabs[0] ?? null), glance: tabs.includes(g.glance!) ? g.glance : null };
      });
      return good.length === 0 ? {} : { groups: good, focus: focus === 1 && good.length > 1 ? 1 : 0 };
    } catch {
      return {};
    }
  }
}

/** Tabs with the same name also show their folder. */
export function tabNames(tabs: readonly string[]): string[] {
  const count = new Map<string, number>();
  for (const t of tabs) count.set(nameOf(t), (count.get(nameOf(t)) ?? 0) + 1);
  return tabs.map((t) => (count.get(nameOf(t))! > 1 ? t.split("/").slice(-2).join("/") : nameOf(t)));
}
