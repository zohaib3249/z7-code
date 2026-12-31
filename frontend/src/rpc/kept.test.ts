import { test } from "node:test";
import assert from "node:assert/strict";
import type { Item, Run, ServerMsg, Thread } from "../../../shared/protocol.ts";
import { Kept, type Held, type Store } from "./kept.ts";
import { ShellStore, type ShellData } from "./shellStore.ts";
import type { SubHandler } from "./socket.ts";
import { ThreadStore, type ThreadData } from "./threadStore.ts";

function memory(room = Infinity) {
  const m = new Map<string, string>();
  const store: Store & { all: Map<string, string>; clear(): void } = {
    all: m,
    get length() {
      return m.size;
    },
    key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => {
      const used = [...m].reduce((n, [key, text]) => n + (key === k ? 0 : text.length), 0);
      if (used + v.length > room) throw new Error("QuotaExceededError");
      m.set(k, v);
    },
    removeItem: (k) => void m.delete(k),
    clear: () => m.clear(),
  };
  return store;
}
const item = (id: string, more: Partial<Item> = {}) => ({ id, runId: "r", position: Number(id), text: `text ${id}`, status: "completed", type: "assistant_message", payload: null, ...more }) as Item;
const chat = (id: string, items: Item[] = [item("1")], runs: Run[] = [{ id: "r", ordinal: 1, status: "completed", completedAt: "x" } as Run]): Held<ThreadData> => ({
  boot: "b1",
  seq: 7,
  data: { thread: { id, title: id } as Thread, runs, items, checkpoints: [], cursor: null, whole: 0, from: 0, agents: [] },
});
const list = (...ids: string[]): Held<ShellData> => ({ boot: "b1", seq: 3, data: { projects: [], threads: ids.map((id) => ({ id, title: id, updatedAt: "2026" }) as Thread) } });
const save = (k: Kept, held: Held<ThreadData>) => {
  k.opened(held.data.thread.id);
  k.saveChat(held);
};

/** A store whose server is this test. */
function open<S>(make: (client: { subscribe(topic: unknown, h: SubHandler): { restart(): void; close(): void } }) => S) {
  let handler!: SubHandler;
  const store = make({ subscribe: (_, h) => ((handler = h), { restart: () => {}, close: () => {} }) });
  /** What it asks with when it connects to this start of the server. */
  const connect = (boot: string) => {
    handler.onStart(boot);
    return handler.cursor(boot);
  };
  return { store, connect, get: (...frames: ServerMsg[]) => frames.forEach((f) => handler.onFrame(f as never)) };
}

test("the chat is there before the server says anything, and goes on from where it was", () => {
  const k = new Kept(() => m, "v1");
  const m = memory();
  save(k, chat("t"));
  const s = open((c) => new ThreadStore(c as never, "t", new Kept(() => m, "v1").chat("t")));
  assert.deepEqual([s.store.getState().status, s.store.getState().data?.items[0]?.text, s.store.toKeep()], ["kept", "text 1", null]);
  assert.equal(s.connect("b1"), 7);
  assert.equal(s.store.getState().status, "kept");
  s.get({ t: "event", sub: "s", seq: 8, event: { seq: 8, type: "item.upserted", threadId: "t", payload: item("2") } }, { t: "synced", sub: "s", seq: 8 });
  assert.deepEqual([s.store.getState().status, s.store.getState().data?.items.map((i) => i.id), s.store.toKeep()?.seq], ["live", ["1", "2"], 8]);
});

test("another start of the server may have an older or another database: it sends all, and nothing old is mixed in", () => {
  const s = open((c) => new ThreadStore(c as never, "t", chat("t", [item("1"), item("9")])));
  assert.equal(s.connect("b2"), undefined);
  s.get({ t: "snapshot", sub: "s", seq: 2, data: { thread: { id: "t" } as Thread, runs: [], items: [item("1", { text: "other" })], checkpoints: [], hasMoreHistory: false, historyCursor: null, rest: false, from: 0, agents: [], streaming: [] } });
  assert.equal(s.store.getState().data?.items.length, 2);
  s.get({ t: "synced", sub: "s", seq: 2 });
  assert.deepEqual([s.store.getState().data?.items.map((i) => i.text), s.store.toKeep()?.boot, s.store.toKeep()?.seq], [["other"], "b2", 2]);
});

test("the list too: shown at once, asked for again in full after another start", () => {
  const m = memory();
  new Kept(() => m, "v1").saveList(list("a", "b"));
  const held = new Kept(() => m, "v1").list();
  const s = open((c) => new ShellStore(c as never, held));
  assert.deepEqual([s.store.getState().status, s.store.getState().data?.threads.length], ["kept", 2]);
  assert.equal(s.connect("b1"), 3);
  assert.equal(s.connect("b2"), undefined);
});

test("only the newest of a long chat, and then the server sends it in full", () => {
  const k = new Kept(() => m, "v1");
  const m = memory();
  save(k, chat("t", Array.from({ length: 40 }, (_, i) => item(String(i), { text: "x".repeat(10_000) }))));
  const held = k.chat("t")!;
  assert.deepEqual([held.data.cut, held.seq, held.data.items.at(-1)?.id], [true, null, "39"]);
  assert.ok(held.data.items.length > 5 && held.data.items.length < 16);
  assert.equal(open((c) => new ThreadStore(c as never, "t", held)).connect("b1"), undefined);
});

test("no password or key is kept, and long results of steps are not", () => {
  const k = new Kept(() => m, "v1");
  const m = memory();
  const secret = "ghp_" + "a1B2".repeat(9);
  save(k, chat("t", [item("1", { text: `use ${secret}` }), item("2", { type: "tool_call", payload: { input: { password: "hunter2" }, output: "y".repeat(5_000) } as never })]));
  const text = [...m.all.values()].join();
  assert.doesNotMatch(text, /ghp_a1B2|hunter2|yyyy/);
  assert.equal(k.chat("t")?.seq, null);
});

test("full, broken or missing storage, or one from another version: as on the first day", () => {
  const full = new Kept(() => memory(10), "v1");
  save(full, chat("t"));
  assert.deepEqual([full.chat("t"), full.drafts.setItem("new:p", "long enough to fail")], [null, false]);
  const none = new Kept(() => {
    throw new Error("SecurityError");
  }, "v1");
  save(none, chat("t"));
  none.saveList(list("t"));
  none.clear();
  assert.deepEqual([none.list(), none.place(), none.spot(), none.chat("t"), none.drafts.getItem("x")], [null, null, null, null, null]);
  const m = memory();
  const k = new Kept(() => m, "v1");
  for (const bad of ["{", "null", "[]", JSON.stringify({ of: "v1", is: null }), JSON.stringify({ of: "v1", is: { data: {} } })]) {
    m.all.set("z7:kept:chat:t", bad);
    m.all.set("z7:kept:list", bad);
    assert.deepEqual([k.chat("t"), k.list()], [null, null], bad);
  }
  save(k, chat("t"));
  assert.equal(new Kept(() => m, "v2").chat("t"), null);
});

test("no room: what is kept for show goes first, what the user wrote stays", () => {
  const m = memory(1_200);
  const k = new Kept(() => m, "v1");
  save(k, chat("t"));
  assert.ok(k.chat("t"));
  assert.equal(k.drafts.setItem("new:chat:t", "w".repeat(1_100)), true);
  assert.deepEqual([k.chat("t"), k.drafts.getItem("new:chat:t")?.length], [null, 1_100]);
});

test("eight chats; a deleted one goes with its draft and its place, also when it was deleted meanwhile", () => {
  const m = memory();
  const k = new Kept(() => m, "v1");
  const ids = Array.from({ length: 10 }, (_, i) => `t${i}`);
  for (const id of ids) save(k, chat(id));
  assert.deepEqual(ids.filter((id) => k.chat(id)), ids.slice(2));
  k.drafts.setItem("new:chat:t9", "hi");
  k.saveSpot("t9", { item: "1", top: 4 });
  const about = JSON.stringify(["thread.has", { threadId: "t9" }]);
  k.saveAnswer(about, { plan: true });
  assert.deepEqual(k.answer(about), { plan: true });
  k.saveAnswer(JSON.stringify(["thread.has", { threadId: "t0" }]), { plan: true });
  assert.equal(k.answer(JSON.stringify(["thread.has", { threadId: "t0" }])), undefined);
  k.forget("t9");
  assert.equal(k.answer(about), undefined);
  assert.deepEqual([k.chat("t9"), k.drafts.getItem("new:chat:t9"), k.spot()], [null, null, null]);
  k.drafts.setItem("new:chat:t8", "hi");
  k.saveList(list("t3"));
  assert.deepEqual([ids.filter((id) => k.chat(id)), k.drafts.getItem("new:chat:t8")], [["t3"], null]);
});

test("the device was removed at the computer: nothing stays, and nothing is written after that", () => {
  const m = memory();
  const k = new Kept(() => m, "v1");
  save(k, chat("t"));
  k.drafts.setItem("new:p", "hi");
  k.wipe();
  assert.equal(m.all.size, 0);
  save(k, chat("t"));
  k.savePlace("/chat/t");
  assert.equal(k.drafts.setItem("new:p", "hi"), false);
  assert.equal(m.all.size, 0);
});
