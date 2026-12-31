import { test } from "node:test";
import assert from "node:assert/strict";
import type { ChangedWhat, OpenedFile } from "../../../shared/protocol.ts";
import { RequestError } from "../rpc/socket.ts";
import { Desk, tabNames, type Buffer, type DeskDeps, type DeskNews } from "./desk.ts";
import type { Draft } from "./drafts.ts";

/** Requests that are on their way, in all desks. */
let pending = 0;
/** Until nothing is on its way any more, however slow the computer is. */
async function tick() {
  for (let calm = 0; calm < 4; calm = pending === 0 ? calm + 1 : 0) await new Promise((r) => setTimeout(r, 2));
}

class Text implements Buffer {
  text: string;
  readonly onEdit: () => void;
  constructor(text: string, onEdit: () => void) {
    this.text = text;
    this.onEdit = onEdit;
  }
  get = () => this.text;
  set(text: string) {
    this.text = text;
    this.onEdit(); // the editor also tells of what the program changes
  }
  type(text: string) {
    this.text = text;
    this.onEdit();
  }
  close() {}
}

/** A disk, a browser, and a chat's files in it. Several desks can stand on one. */
function world(files: Record<string, string>) {
  const disk = new Map(Object.entries(files).map(([p, text]) => [p, { text, v: 1 }]));
  const ends = new Map<string, "lf" | "crlf">();
  const drafts = new Map<string, Draft>();
  const storage = new Map<string, string>();
  const heard = new Set<(n: DeskNews) => void>();
  const w = { disk, drafts, storage, full: false, status: "open" as string, breaks: null as string | null, saves: 0, changed: [] as ((w: ChangedWhat | null) => void)[], woke: [] as (() => void)[], secret: "", editor: async () => {} };
  const version = (p: string) => (disk.has(p) ? `${p}@${disk.get(p)!.v}` : null);
  const write = (p: string, text: string) => disk.set(p, { text, v: (disk.get(p)?.v ?? 0) + 1 });
  const answer = (method: string, p: { path: string; paths: string[]; text: string; base: string | null; secret: boolean; ends?: "lf" | "crlf" }): unknown => {
    if (method === "code.versions") return { versions: Object.fromEntries(p.paths.map((x) => [x, version(x)])) };
    if (method === "code.open") {
      if (!disk.has(p.path)) return { state: "gone", sizeBytes: 0 };
      if (p.path === w.secret && !p.secret) return { state: "secret", sizeBytes: 1 };
      return { state: "text", text: disk.get(p.path)!.text, version: version(p.path)!, sizeBytes: 1, older: false, ends: ends.get(p.path) ?? "lf", readOnly: null, secret: p.path === w.secret } satisfies OpenedFile;
    }
    w.saves++;
    if (p.base === null ? disk.has(p.path) : p.base !== version(p.path)) return disk.has(p.path) ? { state: "changed", version: version(p.path), text: disk.get(p.path)!.text } : { state: "gone" };
    write(p.path, p.text);
    if (p.ends) ends.set(p.path, p.ends);
    return { state: "saved", version: version(p.path) };
  };
  const desk = () => {
    let mine: ((n: DeskNews) => void) | null = null;
    const d = new Desk({
      threadId: "t",
      settleMs: 1,
      storage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => void storage.set(k, v) },
      ready: () => w.editor(),
      buffer: (_, text, onEdit) => new Text(text, onEdit),
      drafts: {
        all: async () => [...drafts.values()],
        put: async (x) => {
          if (w.full) throw new Error("full");
          drafts.set(x.path, x);
        },
        remove: async (_, p) => void drafts.delete(p),
      },
      channel: () => ({ post: (n) => [...heard].forEach((fn) => fn !== mine && fn(n)), listen: (fn) => void heard.add((mine = fn)), close: () => void (mine && heard.delete(mine)) }),
      client: {
        get status() {
          return w.status;
        },
        onChanged: (fn: (typeof w.changed)[number]) => (w.changed.push(fn), () => {}),
        onStatus: (fn: () => void) => (w.woke.push(fn), () => {}),
        request: async (method: string, params: never) => {
          pending += 1;
          await new Promise((r) => setTimeout(r, 1));
          pending -= 1;
          if (w.breaks === "before") throw new RequestError({ code: "disconnected", message: "Lost." } as never);
          const r = answer(method, params);
          if (w.breaks === "after") {
            w.status = "reconnecting";
            throw new RequestError({ code: "disconnected", message: "Lost." } as never);
          }
          return r;
        },
      } as unknown as DeskDeps["client"],
    });
    d.start();
    return Object.assign(d, { type: (p: string, t: string) => (d.bufferOf(p) as Text).type(t), text: (p: string) => d.bufferOf(p)?.get(), doc: (p: string) => d.getState().docs.get(p)! });
  };
  return { ...w, w, desk, write, files: () => (w.changed.forEach((fn) => fn("files")), tick()), back: () => ((w.status = "open"), (w.breaks = null), w.woke.forEach((fn) => fn()), tick()) };
}

test("open, write, save: the unsaved mark comes and goes, also when the text is typed back", async () => {
  const w = world({ "a.ts": "one" });
  const d = w.desk();
  d.open("a.ts");
  await tick();
  assert.equal(d.text("a.ts"), "one");
  d.type("a.ts", "two");
  assert.equal(d.doc("a.ts").unsaved, true);
  await tick();
  assert.equal(w.drafts.get("a.ts")?.text, "two");
  d.type("a.ts", "one");
  await tick();
  assert.deepEqual([d.doc("a.ts").unsaved, w.drafts.size], [false, 0]);
  d.type("a.ts", "three");
  await d.save("a.ts");
  await tick();
  assert.deepEqual([w.disk.get("a.ts")!.text, d.doc("a.ts").unsaved, w.drafts.size, d.getState().unsaved.size], ["three", false, 0, 0]);
});

test("other line ends: saved at once with what was typed, never while the server is away", async () => {
  const w = world({ a: "1" });
  const d = w.desk();
  d.open("a");
  await tick();
  await d.save("a", "crlf");
  await tick();
  const ends = () => (d.doc("a").view as { ends: string }).ends;
  assert.deepEqual([ends(), w.w.saves, d.doc("a").unsaved], ["crlf", 1, false]);
  w.w.status = "reconnecting";
  d.type("a", "2");
  await d.save("a", "lf");
  assert.deepEqual([ends(), d.doc("a").saving, d.text("a"), d.doc("a").unsaved], ["crlf", "no", "2", true]);
  assert.match(d.doc("a").error!, /can't be reached/);
});

test("Save clicked twice writes once, and what is typed meanwhile stays unsaved", async () => {
  const w = world({ a: "1" });
  const d = w.desk();
  d.open("a");
  await tick();
  d.type("a", "2");
  const both = [d.save("a"), d.save("a")];
  d.type("a", "23");
  await Promise.all(both);
  await tick();
  assert.deepEqual([w.w.saves, w.disk.get("a")!.text, d.text("a"), d.doc("a").unsaved], [1, "2", "23", true]);
});

test("Claude changes a file: a clean one follows, an unsaved one shows both and neither is lost", async () => {
  const w = world({ a: "1", b: "1" });
  const d = w.desk();
  d.open("a");
  d.open("b");
  await tick();
  d.type("b", "mine");
  w.write("a", "claude");
  w.write("b", "claude");
  await w.files();
  assert.deepEqual([d.text("a"), d.doc("a").unsaved, d.text("b"), d.doc("b").theirs?.text], ["claude", false, "mine", "claude"]);
  await d.save("b");
  assert.equal(w.disk.get("b")!.text, "claude", "saving waits for the choice");
  await d.keepMine("b");
  assert.deepEqual([w.disk.get("b")!.text, d.doc("b").theirs, d.doc("b").unsaved], ["mine", null, false]);
  d.type("b", "mine 2");
  w.write("b", "claude 2");
  await w.files();
  d.takeTheirs("b");
  await tick();
  assert.deepEqual([d.text("b"), d.doc("b").unsaved, d.doc("b").theirs, w.drafts.size], ["claude 2", false, null, 0]);
});

test("the change is only noticed when saving: nothing is written over", async () => {
  const w = world({ a: "1" });
  const d = w.desk();
  d.open("a");
  await tick();
  d.type("a", "mine");
  w.write("a", "claude");
  await d.save("a");
  assert.deepEqual([w.disk.get("a")!.text, d.doc("a").theirs?.text, d.text("a")], ["claude", "claude", "mine"]);
});

test("deleted while it is open: the text stays and can be saved again", async () => {
  const w = world({ a: "1" });
  const d = w.desk();
  d.open("a");
  await tick();
  d.type("a", "mine");
  w.disk.delete("a");
  await w.files();
  assert.deepEqual([d.doc("a").gone, d.text("a")], [true, "mine"]);
  await d.save("a");
  assert.deepEqual([d.doc("a").gone, w.disk.get("a")?.text, d.doc("a").unsaved], [false, "mine", false]);
});

test("the server is away: saved as soon as it is back; an answer lost on the way is no conflict", async () => {
  const w = world({ a: "1" });
  const d = w.desk();
  d.open("a");
  await tick();
  d.type("a", "2");
  w.w.status = "reconnecting";
  await d.save("a");
  assert.equal(d.doc("a").saving, "waiting");
  await w.back();
  assert.deepEqual([w.disk.get("a")!.text, d.doc("a").saving, d.doc("a").unsaved], ["2", "no", false]);
  d.type("a", "3");
  w.w.breaks = "after";
  await d.save("a");
  assert.equal(d.doc("a").saving, "waiting");
  await w.back();
  assert.deepEqual([w.disk.get("a")!.text, d.doc("a").theirs, d.doc("a").unsaved, d.doc("a").saving], ["3", null, false, "no"]);
});

test("a reload: tabs and unsaved text are back; a file changed meanwhile shows both; a deleted one keeps the text", async () => {
  const w = world({ a: "1", b: "1", c: "1" });
  const one = w.desk();
  for (const p of ["a", "b", "c"]) one.open(p);
  await tick();
  for (const p of ["a", "b", "c"]) one.type(p, `mine ${p}`);
  one.stop();
  await tick();
  w.write("b", "claude");
  w.disk.delete("c");
  const two = w.desk();
  assert.deepEqual(two.getState().groups[0]!.tabs, ["a", "b", "c"]);
  for (const p of ["a", "b", "c"]) two.open(p);
  await tick();
  assert.deepEqual([two.text("a"), two.doc("a").unsaved, two.doc("a").theirs], ["mine a", true, null]);
  assert.deepEqual([two.text("b"), two.doc("b").theirs?.text], ["mine b", "claude"]);
  assert.deepEqual([two.text("c"), two.doc("c").gone], ["mine c", true]);
});

test("two browser tabs with one file: the text is the same in both, and saving in one clears the mark in both", async () => {
  const w = world({ a: "1" });
  const [x, y] = [w.desk(), w.desk()];
  x.open("a");
  y.open("a");
  await tick();
  x.type("a", "2");
  await tick();
  assert.deepEqual([y.text("a"), y.doc("a").unsaved], ["2", true]);
  await y.save("a");
  await w.files();
  assert.deepEqual([x.doc("a").unsaved, x.doc("a").theirs, y.doc("a").unsaved], [false, null, false]);
  x.type("a", "3");
  await tick();
  x.drop("a");
  await tick();
  assert.deepEqual([x.text("a"), y.text("a"), y.doc("a").unsaved, w.drafts.size], ["2", "2", false, 0]);
});

test("closing keeps unsaved text in the browser unless it is thrown away", async () => {
  const w = world({ a: "1" });
  const d = w.desk();
  d.open("a");
  await tick();
  d.type("a", "2");
  d.close("a");
  await tick();
  assert.deepEqual([[...d.getState().unsaved], d.getState().docs.size, (await d.leftovers())[0]?.text], [["a"], 0, "2"]);
  d.open("a");
  await tick();
  assert.deepEqual([d.text("a"), d.doc("a").unsaved], ["2", true]);
  d.close("a", 0, true);
  await tick();
  assert.deepEqual([d.getState().unsaved.size, w.drafts.size], [0, 0]);
});

test("a file with passwords: shown only when asked, its text never put in the browser or another tab", async () => {
  const w = world({ ".env": "A=1" });
  w.w.secret = ".env";
  const [d, other] = [w.desk(), w.desk()];
  d.open(".env");
  other.open(".env");
  await tick();
  assert.deepEqual([d.doc(".env").view?.state, d.text(".env")], ["secret", undefined]);
  d.showSecret(".env");
  other.showSecret(".env");
  await tick();
  d.type(".env", "A=2");
  await tick();
  assert.deepEqual([w.drafts.size, other.text(".env"), JSON.stringify([...w.storage]).includes("A=")], [0, "A=1", false]);
  await d.save(".env");
  assert.equal(w.disk.get(".env")!.text, "A=2");
});

test("the browser has no room: the text stays on the page and it is said", async () => {
  const w = world({ a: "1" });
  const d = w.desk();
  d.open("a");
  await tick();
  w.w.full = true;
  d.type("a", "2");
  await tick();
  assert.deepEqual([d.doc("a").notKept, d.text("a")], [true, "2"]);
  w.w.full = false;
  d.type("a", "3");
  await tick();
  assert.equal(d.doc("a").notKept, false);
});

test("tabs: one only looked at gives its place, two sides, moving, and a renamed folder", async () => {
  const w = world({ "s/a": "1", b: "1", c: "1" });
  const d = w.desk();
  const show = () => d.getState().groups.map((g) => `${g.tabs.join(" ")} [${g.active}]`);
  d.open("b", { glance: true });
  d.open("c", { glance: true });
  assert.deepEqual(show(), ["c [c]"]);
  await tick();
  d.type("c", "2");
  d.open("s/a", { glance: true });
  assert.deepEqual(show(), ["c s/a [s/a]"]);
  d.split();
  assert.deepEqual([show(), d.getState().focus, d.isLast("s/a"), d.isLast("c")], [["c s/a [s/a]", "s/a [s/a]"], 1, false, true]);
  d.moveTab("c", 0, 1, "s/a");
  assert.deepEqual(show(), ["s/a [s/a]", "c s/a [c]"]);
  await tick();
  d.moved("s", "t/u");
  await tick();
  assert.deepEqual([show(), d.text("t/u/a"), d.text("c")], [["t/u/a [t/u/a]", "c t/u/a [c]"], "1", "2"]);
  d.close("t/u/a", 0);
  assert.deepEqual([show(), d.getState().focus], [["c t/u/a [c]"], 0]);
  assert.deepEqual(tabNames(["x/i.ts", "y/i.ts", "z.ts"]), ["x/i.ts", "y/i.ts", "z.ts"]);
});

test("a file opened before the editor is there waits for it; one that can't come is said, and can be tried again", async () => {
  const { w, desk } = world({ "a.ts": "one" });
  const d = desk();
  let come!: () => void;
  w.editor = () => new Promise<void>((r) => (come = r));
  d.open("a.ts");
  await tick();
  assert.equal(d.getState().docs.get("a.ts")!.view, null);
  assert.equal(d.getState().docs.get("a.ts")!.early, "one", "its text can be read already");
  assert.deepEqual(d.getState().groups[0]!.tabs, ["a.ts"], "its tab does not wait");
  come();
  await tick();
  assert.equal(d.getState().docs.get("a.ts")!.early, null);
  assert.equal(d.bufferOf("a.ts")!.get(), "one");
  d.close("a.ts");
  w.editor = () => Promise.reject(new Error("away"));
  d.open("a.ts");
  await tick();
  assert.match(d.getState().docs.get("a.ts")!.error!, /editor could not be loaded/);
  w.editor = async () => {};
  d.again("a.ts");
  await tick();
  assert.deepEqual([d.getState().docs.get("a.ts")!.error, d.bufferOf("a.ts")!.get()], [null, "one"]);
});
