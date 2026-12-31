import { test } from "node:test";
import assert from "node:assert/strict";
import type { ChangedWhat, FileRow, FolderView } from "../../../shared/protocol.ts";
import { FileTree, movedTo, onScreen, treeLines, type Folder, type Naming, onePick, outermost, pickMore } from "./tree.ts";

const row = (path: string, kind: "file" | "folder" = "file", ignored = false): FileRow => ({ name: path.split("/").at(-1)!, path, kind, ignored, secret: false });
const view = (rows: FileRow[], patch: Partial<FolderView> = {}): FolderView => ({ state: "ready", rows, hidden: 0, more: 0, ...patch });
const folder = (v: FolderView | null, error: string | null = null): Folder => ({ view: v, error, all: false });

test("the lines of the list: open folders, a new name, more, empty, loading and what went wrong", () => {
  const folders = new Map([
    ["", folder(view([row("a", "folder"), row("b", "folder"), row("c", "folder"), row("x.ts")]))],
    ["a", folder(view([row("a/1.ts")], { more: 3 }))],
    ["b", folder(view([], { hidden: 2 }))],
  ]);
  const show = (naming: Naming | null, open = ["a", "b", "c"]) => treeLines(folders, new Set(open), naming).map((l) => `${" ".repeat(l.depth)}${l.kind === "row" ? l.row.name : l.kind === "note" ? `(${l.text})` : l.kind === "more" ? `+${l.count}` : "[name]"}`);
  assert.deepEqual(show(null), ["a", " 1.ts", " +3", "b", " (Only files git leaves out)", "c", " (Loading…)", "x.ts"]);
  assert.deepEqual(show({ folder: "a", kind: "file", old: null }, ["a"]), ["a", " [name]", " 1.ts", " +3", "b", "c", "x.ts"]);
  assert.deepEqual(show({ folder: "", kind: "file", old: "x.ts" }, []), ["a", "b", "c", "[name]"]);
  folders.set("c", folder(null, "No."));
  assert.deepEqual(show(null, ["c"]), ["a", "b", "c", " (No.)", "x.ts"]);
});

test("50,000 files: quick, and only what is on the screen is drawn", () => {
  const folders = new Map([["", folder(view(Array.from({ length: 50_000 }, (_, i) => row(`f${i}`))))]]);
  const start = performance.now();
  assert.equal(treeLines(folders, new Set(), null).length, 50_000);
  assert.ok(performance.now() - start < 500);
  assert.deepEqual(onScreen(50_000, 28, 28 * 1000, 560, 5), [995, 1025]);
  assert.deepEqual(onScreen(3, 28, 9999, 560, 5), [0, 3]);
});

test("where a file is after its folder was renamed", () => {
  assert.deepEqual([movedTo("a/b.ts", "a", "c/d"), movedTo("a", "a", "c"), movedTo("ab/c", "a", "x")], ["c/d/b.ts", "c", null]);
});

test("the tree asks again when files change, keeps what is open, and forgets a folder that is gone", async () => {
  const disk: Record<string, FileRow[]> = { "": [row("a", "folder"), row("node_modules", "folder", true)], a: [row("a/1.ts")], node_modules: [] };
  const asked: { path: string; ignored: boolean }[] = [];
  const changed: ((what: ChangedWhat | null) => void)[] = [];
  const saved = new Map<string, string>();
  const storage = { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v) };
  const client = {
    status: "open" as const,
    onStatus: () => () => {},
    onChanged: (fn: (what: ChangedWhat | null) => void) => (changed.push(fn), () => {}),
    request: (async (_: string, p: { path: string; ignored: boolean }) => {
      asked.push(p);
      if (!disk[p.path]) throw new Error("gone");
      return view(disk[p.path]!);
    }) as never,
  };
  const settle = () => new Promise((r) => setTimeout(r, 5));
  const tree = new FileTree(client, "t", storage);
  tree.start();
  await settle();
  tree.reveal("a/1.ts");
  tree.toggle("node_modules");
  await settle();
  assert.deepEqual(asked.map((p) => [p.path, p.ignored]), [["", true], ["a", true], ["node_modules", true]]);
  assert.deepEqual([...new FileTree(client, "t", storage).getState().open], ["a", "node_modules"]);
  delete disk.a;
  delete disk.node_modules;
  disk[""] = [row("b.ts")];
  changed[0]!("files");
  await settle();
  changed[0]!("files");
  await settle();
  assert.deepEqual([...tree.getState().open], []);
});

test("several are picked with Cmd and with Shift, and what is inside of a picked folder goes with it", () => {
  const rows = ["a", "a/1", "a/2", "b", "c"];
  const two = pickMore(onePick("a/1"), rows, "b", "add");
  assert.deepEqual([...two.all], ["a/1", "b"]);
  assert.deepEqual([...pickMore(two, rows, "a/1", "add").all], ["b"]);
  const range = pickMore(onePick("b"), rows, "a/1", "range");
  assert.deepEqual([[...range.all], range.at, range.from], [["a/1", "a/2", "b"], "a/1", "b"]);
  assert.deepEqual([...pickMore(range, rows, "c", "range").all], ["b", "c"]);
  assert.deepEqual([...pickMore(onePick(null), rows, "c", "range").all], ["c"]);
  assert.deepEqual(outermost(["a/1", "a", "ab", "b"]), ["a", "ab", "b"]);
});

test("files git leaves out are listed until the user hides them", () => {
  const saved = new Map<string, string>([["z7:tree:t", '{"open":["a"],"ignored":false}']]);
  const storage = { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v) };
  const client = { status: "connecting" as const, onStatus: () => () => {}, onChanged: () => () => {}, request: (async () => ({})) as never };
  const tree = new FileTree(client, "t", storage);
  assert.equal(tree.getState().ignored, true);
  tree.showIgnored(false);
  assert.equal(new FileTree(client, "t", storage).getState().ignored, false);
});

test("the list asks again for its own chat only, and only while it is on the screen", async () => {
  let asked = 0;
  const changed: ((what: ChangedWhat | null, chats?: readonly string[]) => void)[] = [];
  const client = { status: "open" as const, onStatus: () => () => {}, onChanged: (fn: (typeof changed)[number]) => (changed.push(fn), () => {}), request: (async () => (asked++, view([]))) as never };
  const settle = () => new Promise((r) => setTimeout(r, 5));
  const tree = new FileTree(client, "t", { getItem: () => null, setItem: () => {} });
  tree.start();
  await settle();
  changed[0]!("files", ["other"]);
  await settle();
  assert.equal(asked, 1);
  tree.see(false);
  changed[0]!("files", ["t"]);
  changed[0]!("files");
  await settle();
  assert.equal(asked, 1);
  tree.see(true);
  await settle();
  assert.equal(asked, 2);
  tree.refresh();
  await settle();
  assert.equal(asked, 3, "the user's own act");
  tree.stop();
});
