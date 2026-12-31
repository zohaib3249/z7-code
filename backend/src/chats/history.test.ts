import { test } from "node:test";
import assert from "node:assert/strict";
import { AppError } from "../lib/errors.ts";
import { newStore, seedThread } from "../test/fixtures.ts";
import { decideThreadResume, decodeHistoryCursor, encodeHistoryCursor, type ReplayStats } from "./history.ts";
import type { ChatStore } from "./store.ts";
import type { Thread } from "./types.ts";

/** n turns, each: user message + one assistant reply; all runs end up "completed"-ish (queued is fine for reads). */
function turns(store: ChatStore, thread: Thread, n: number, replyText = "ok") {
  for (let i = 1; i <= n; i++) {
    const { run } = store.sendMessage({ commandId: `c${i}`, threadId: thread.id, text: `question ${i}`, status: "queued" });
    store.upsertItem({ threadId: thread.id, runId: run.id, type: "assistant_message", status: "completed", text: replyText, payload: { text: replyText } });
  }
}

const turnsOf = (n: number, make: (i: number) => unknown) => Array.from({ length: n }, (_, i) => make(i + 1));
const userTexts = (items: { type: string; text: string | null }[]) => items.filter((i) => i.type === "user_message").map((i) => i.text);

test("30 turns → snapshot holds the last 10 user turns and a cursor; the cursor pages back to the start", () => {
  const { store } = newStore();
  const thread = seedThread(store);
  turns(store, thread, 30);

  const snap = store.getSnapshot(thread.id)!;
  assert.deepEqual(userTexts(snap.items), Array.from({ length: 10 }, (_, i) => `question ${21 + i}`));
  assert.equal(snap.items.length, 20);
  assert.deepEqual(snap.runs.map((r) => r.ordinal), Array.from({ length: 10 }, (_, i) => 21 + i));
  assert.equal(snap.hasMoreHistory, true);
  assert.ok(snap.historyCursor);

  const page2 = store.getOlderItems(thread.id, snap.historyCursor!);
  assert.deepEqual(userTexts(page2.items), Array.from({ length: 10 }, (_, i) => `question ${11 + i}`));
  assert.deepEqual(page2.runs.map((r) => r.ordinal), Array.from({ length: 10 }, (_, i) => 11 + i));
  assert.equal(page2.hasMoreHistory, true);

  const page3 = store.getOlderItems(thread.id, page2.historyCursor!);
  assert.deepEqual(userTexts(page3.items), Array.from({ length: 10 }, (_, i) => `question ${1 + i}`));
  assert.equal(page3.hasMoreHistory, false);
  assert.equal(page3.historyCursor, null);
});

test("window off → the full chat, no cursor", () => {
  const { store } = newStore();
  const thread = seedThread(store);
  turns(store, thread, 12);
  const full = store.getSnapshot(thread.id, { window: false })!;
  assert.equal(full.items.length, 24);
  assert.equal(full.runs.length, 12);
  assert.equal(full.hasMoreHistory, false);
  assert.equal(full.historyCursor, null);
  assert.deepEqual(full.thread, store.getThread(thread.id));
});

test("1 MiB cap: big items cut the window early; the cursor continues without gaps or repeats", () => {
  const { store } = newStore();
  const thread = seedThread(store);
  turns(store, thread, 4, "x".repeat(300_000)); // each reply ≈ 600 KB stored (text + payload)
  const seen: string[] = [];
  let page = store.getSnapshot(thread.id)!;
  let pages = 1;
  seen.unshift(...page.items.map((i) => i.id));
  assert.ok(page.items.length < 8);
  let cursor = page.historyCursor;
  while (cursor) {
    const older = store.getOlderItems(thread.id, cursor);
    seen.unshift(...older.items.map((i) => i.id));
    cursor = older.historyCursor;
    pages += 1;
  }
  const all = store.getSnapshot(thread.id, { window: false })!.items.map((i) => i.id);
  assert.deepEqual(seen, all);
  assert.ok(pages > 1);
});

test("empty chat snapshot; unknown thread → null; bad cursor → plain bad_request", () => {
  const { store } = newStore();
  const thread = seedThread(store);
  const snap = store.getSnapshot(thread.id)!;
  assert.deepEqual([snap.items, snap.runs, snap.hasMoreHistory, snap.historyCursor], [[], [], false, null]);
  assert.equal(store.getSnapshot("nope"), null);
  assert.throws(() => store.getOlderItems(thread.id, "garbage!"), (e) => e instanceof AppError && e.code === "bad_request");
  assert.equal(decodeHistoryCursor(encodeHistoryCursor(5_000_000)), 5_000_000);
});

test("highWater / eventsSince / replayStats", () => {
  const { store } = newStore();
  assert.equal(store.highWater(), 0);
  const a = seedThread(store);
  const b = seedThread(store);
  const afterCreate = store.highWater();
  store.renameThread(a.id, "one");
  store.renameThread(b.id, "other");
  store.renameThread(a.id, "two");
  const high = store.highWater();
  assert.equal(high, afterCreate + 3);

  const evs = store.eventsSince(a.id, afterCreate);
  assert.deepEqual(evs.map((e) => e.type === "thread.upserted" && e.payload.title), ["one", "two"]);
  assert.ok(evs.every((e) => "threadId" in e && e.threadId === a.id));
  assert.deepEqual(store.eventsSince(a.id, afterCreate, { through: afterCreate + 1 }).length, 1);

  const stats = store.replayStats(a.id, afterCreate, high);
  assert.equal(stats.count, 2);
  assert.ok(stats.bytes > 100);
  assert.equal(stats.prunedThrough, 0);
  assert.equal(stats.hasCreate, false);
  assert.equal(store.replayStats(a.id, 0, high).hasCreate, true, "cursor from before the thread existed");
});

test("afterSeq 200 behind → snapshot", () => {
  const { store } = newStore();
  const thread = seedThread(store);
  const start = store.highWater();
  for (let i = 0; i < 200; i++) store.renameThread(thread.id, `t${i}`);
  const high = store.highWater();
  const plan = decideThreadResume({ afterSeq: start, high, stats: store.replayStats(thread.id, start, high) });
  assert.deepEqual(plan, { mode: "snapshot" });
  const near = high - 10;
  assert.deepEqual(decideThreadResume({ afterSeq: near, high, stats: store.replayStats(thread.id, near, high) }), { mode: "replay" });
});

test("decideThreadResume table", () => {
  const ok: ReplayStats = { count: 10, bytes: 1000, prunedThrough: 0, hasCreate: false };
  const cases: Array<[string, Parameters<typeof decideThreadResume>[0], "replay" | "snapshot"]> = [
    ["no cursor", { high: 50, stats: null }, "snapshot"],
    ["at head", { afterSeq: 50, high: 50, stats: { ...ok, count: 0, bytes: 0 } }, "replay"],
    ["10 missed", { afterSeq: 40, high: 50, stats: ok }, "replay"],
    ["128 missed", { afterSeq: 1, high: 200, stats: { ...ok, count: 128 } }, "replay"],
    ["129 missed", { afterSeq: 1, high: 200, stats: { ...ok, count: 129 } }, "snapshot"],
    ["over 1 MiB", { afterSeq: 40, high: 50, stats: { ...ok, bytes: 1_048_577 } }, "snapshot"],
    ["cursor above head", { afterSeq: 60, high: 50, stats: ok }, "snapshot"],
    ["below prune point", { afterSeq: 4, high: 50, stats: { ...ok, prunedThrough: 5 } }, "snapshot"],
    ["thread created after cursor", { afterSeq: 4, high: 50, stats: { ...ok, hasCreate: true } }, "snapshot"],
  ];
  const many = { afterSeq: 1, high: 9000, stats: { ...ok, count: 5000 } };
  assert.equal(decideThreadResume({ ...many, latest: () => ({ count: 200, bytes: 1000 }) }).mode, "latest");
  assert.equal(decideThreadResume({ ...many, latest: () => ({ count: 1001, bytes: 1000 }) }).mode, "snapshot");
  assert.equal(decideThreadResume({ ...many, latest: () => ({ count: 200, bytes: 5_000_000 }) }).mode, "snapshot");
  for (const [name, input, mode] of cases) assert.equal(decideThreadResume(input).mode, mode, name);
});

test("a long chat opens with the newest messages of the main agent and what is not finished; the rest leads through all of it", () => {
  const { store } = newStore();
  const thread = seedThread(store);
  const { run } = store.sendMessage({ commandId: "c", threadId: thread.id, text: "go", status: "queued" });
  const put = (text: string, more: object = {}) => store.upsertItem({ threadId: thread.id, runId: run.id, type: "assistant_message", status: "completed", text, payload: {}, ...more });
  turnsOf(200, (i) => put(`early ${i}`));
  const waits = put("waits", { status: "pending" });
  turnsOf(400, (i) => put(`main ${i}`));
  const helper = put("helper");
  turnsOf(900, (i) => put(`step ${i}`, { parentItemId: helper.id }));

  const open = store.openSnapshot(thread.id)!;
  assert.equal(open.rest, true);
  assert.deepEqual([open.items.length, open.items[0]!.id, open.items.at(-1)!.id], [121, waits.id, helper.id]);
  assert.deepEqual([open.from, open.agents], [waits.position, []], "it is drawn from the question on");
  const all = store.getSnapshot(thread.id, { window: false })!.items.map((i) => i.id);
  const seen: string[] = [];
  let cursor = open.historyCursor;
  let rest = true;
  while (cursor && rest) {
    const page = store.restBefore(thread.id, cursor);
    seen.unshift(...page.items.map((i) => i.id));
    ({ historyCursor: cursor, rest } = page);
  }
  assert.deepEqual([seen, cursor], [all, null]);
});

test("a short chat opens whole", () => {
  const { store } = newStore();
  const thread = seedThread(store);
  turns(store, thread, 12);
  const open = store.openSnapshot(thread.id)!;
  assert.deepEqual([open.items.length, open.rest, open.historyCursor], [24, false, null]);
  assert.equal(store.openSnapshot("nope"), null);
});

test("a long chat: agents from further back come by name only, and what is not finished does not move where it begins", () => {
  const { store } = newStore();
  const thread = seedThread(store);
  const { run } = store.sendMessage({ commandId: "c", threadId: thread.id, text: "go", status: "queued" });
  const put = (more: object) => store.upsertItem({ threadId: thread.id, runId: run.id, type: "assistant_message", status: "completed", text: "x", payload: {}, ...more });
  const agent = (status: string) => put({ type: "subagent", status, payload: { title: "Coder", agentId: status, prompt: "long", result: "long", tokens: [] } });
  const [done, works] = [agent("completed"), agent("running")];
  const main = Array.from({ length: 400 }, () => put({}));
  const open = store.openSnapshot(thread.id)!;
  assert.deepEqual([open.from, open.items[0]!.id], [main.at(-120)!.position, works.id]);
  assert.deepEqual(open.agents.map(({ id, payload }) => [id, payload]), [[done.id, { title: "Coder", agentId: "completed", prompt: "", result: null, tokens: [] }]]);
});

test("latestSince: of each thing that changed only what it is now, also that it was taken out", () => {
  const { store } = newStore();
  const thread = seedThread(store);
  const { run } = store.sendMessage({ commandId: "c", threadId: thread.id, text: "go", status: "queued" });
  const from = store.highWater();
  const item = store.upsertItem({ threadId: thread.id, runId: run.id, type: "assistant_message", status: "running", text: "a", payload: {} });
  for (const text of ["ab", "abc"]) store.upsertItem({ id: item.id, threadId: thread.id, runId: run.id, type: "assistant_message", status: "running", text, payload: {} });
  store.renameThread(thread.id, "new");
  const all = store.latestSince(thread.id, from, store.highWater());
  assert.deepEqual(all.map((e) => [e.type, e.type === "item.upserted" ? e.payload.text : null]), [["item.upserted", "abc"], ["thread.upserted", null]]);
  assert.equal(store.latestStats(thread.id, from, store.highWater()).count, 2);
});
