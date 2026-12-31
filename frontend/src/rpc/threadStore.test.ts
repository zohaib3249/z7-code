import { test } from "node:test";
import assert from "node:assert/strict";
import type { HistoryPage, Item, OpenThreadSnapshot, Run, ServerMsg, Thread } from "../../../shared/protocol.ts";
import type { SubHandler } from "./socket.ts";
import { ThreadStore } from "./threadStore.ts";

type SubFrame = Extract<ServerMsg, { sub: string }>;
const S = { sub: "s" };
const item = (id: string, position: number, text: string, status: Item["status"] = "running") => ({ id, position, text, status, type: "assistant_message" }) as Item;
const run = (id: string, ordinal: number, status: Run["status"]) => ({ id, ordinal, status }) as Run;
const thread = { id: "t", title: "T" } as Thread;
const snapshot = (seq: number, items: Item[] = [], streaming: OpenThreadSnapshot["streaming"] = [], runs: Run[] = []): SubFrame => ({
  t: "snapshot",
  ...S,
  seq,
  data: { thread, runs, items, checkpoints: [], hasMoreHistory: false, historyCursor: null, rest: false, from: 0, agents: [], streaming },
});
const save = (seq: number, i: Item): SubFrame => ({ t: "event", ...S, seq, event: { seq, type: "item.upserted", threadId: "t", payload: i } });
const delta = (id: string, offset: number, chunk: string): SubFrame => ({ t: "delta", ...S, target: "item", id, offset, chunk });
const synced = (seq: number): SubFrame => ({ t: "synced", ...S, seq });

/** `looks` = somebody has it open. */
function setup(looks = true) {
  let handler!: SubHandler;
  const log = { starts: 0, closed: false };
  const asked: { cursor: string; give: (page: Partial<HistoryPage>) => Promise<void>; fail: () => Promise<void> }[] = [];
  const settle = () => new Promise<void>((done) => setImmediate(done));
  const ask = (_: string, { cursor }: { cursor: string }) =>
    new Promise((give, fail) => void asked.push({ cursor, give: (p) => (give({ items: [], runs: [], hasMoreHistory: false, historyCursor: null, rest: false, ...p }), settle()), fail: () => (fail(new Error("no")), settle()) }));
  const begin = () => {
    log.starts += 1;
    handler.onStart("b1");
  };
  const store = new ThreadStore({ subscribe: (_, h) => ((handler = h), { restart: begin, close: () => (log.closed = true) }), request: ask as never }, "t");
  let changes = 0;
  if (looks) store.onChange(() => changes++);
  begin();
  changes = 0;
  return {
    store,
    asked,
    log,
    begin,
    cursor: () => handler.cursor("b1"),
    get: (...frames: SubFrame[]) => frames.forEach((f) => handler.onFrame(f)),
    texts: () => store.getState().data?.items.map((i) => i.text),
    changes: () => changes,
  };
}

test("catch-up shows as one change, only when complete", () => {
  const s = setup();
  s.get(snapshot(5, [item("a", 1, "Hel")], [{ id: "a", text: "Hello" }]));
  assert.deepEqual([s.store.getState().status, s.store.getState().data, s.cursor(), s.changes()], ["loading", null, undefined, 0]);
  s.get(synced(5));
  assert.deepEqual([s.store.getState().status, s.texts(), s.cursor(), s.changes()], ["live", ["Hello"], 5, 1]);
});

test("live: text grows piece by piece; a save during the answer does not take text back; the final one replaces", () => {
  const s = setup();
  s.get(snapshot(1), synced(1), save(2, item("a", 1, "")), delta("a", 0, "Hello"), delta("a", 5, " wor"));
  assert.deepEqual(s.texts(), ["Hello wor"]);
  s.get(save(3, item("a", 1, "Hello")));
  assert.deepEqual(s.texts(), ["Hello wor"]);
  s.get(delta("a", 9, "ld"), save(4, item("a", 1, "Hello", "completed")));
  assert.deepEqual(s.texts(), ["Hello"]);
  assert.equal(s.cursor(), 4);
});

test("a save with other text than shown replaces it", () => {
  const s = setup();
  s.get(snapshot(1, [item("a", 1, "old")]), synced(1), save(2, item("a", 1, "new")));
  assert.deepEqual(s.texts(), ["new"]);
});

test("an event that is already in is skipped", () => {
  const s = setup();
  s.get(snapshot(5, [item("a", 1, "now", "completed")]), save(4, item("a", 1, "before")), synced(5), save(5, item("a", 1, "before")));
  assert.deepEqual(s.texts(), ["now"]);
  assert.equal(s.cursor(), 5);
});

test("reconnect: the text in progress is resent whole and shows once", () => {
  const s = setup();
  s.get(snapshot(1, [item("a", 1, "")]), synced(1), delta("a", 0, "Hel"));
  s.begin();
  assert.deepEqual([s.store.getState().status, s.texts()], ["syncing", ["Hel"]]);
  s.get(save(2, item("a", 1, "Hello")), save(3, item("b", 2, "")), delta("a", 0, "Hello wo"));
  assert.deepEqual(s.texts(), ["Hel"], "nothing moves until it is complete");
  s.get(synced(3), delta("a", 8, "rld"));
  assert.deepEqual(s.texts(), ["Hello world", ""]);
});

test("a catch-up that breaks off is thrown away; the cursor stays where it was", () => {
  const s = setup();
  s.get(snapshot(1, [item("a", 1, "x", "completed")]), synced(1));
  s.begin();
  s.get(save(2, item("b", 2, "half")));
  s.begin();
  assert.equal(s.cursor(), 1);
  s.get(synced(1));
  assert.deepEqual(s.texts(), ["x"]);
});

test("a lost piece, or text for an unknown item: catch up again instead of showing wrong text", () => {
  for (const bad of [delta("a", 9, "!"), delta("zz", 3, "!")]) {
    const s = setup();
    s.get(snapshot(1, [item("a", 1, "Hel")]), synced(1), save(2, item("b", 2, "")), bad);
    assert.equal(s.log.starts, 2);
    assert.deepEqual([s.store.getState().status, s.texts(), s.cursor()], ["syncing", ["Hel", ""], 2]);
    s.get(delta("a", 0, "Hello"), synced(2));
    assert.deepEqual(s.texts(), ["Hello", ""]);
  }
});

test("a quiet catch-up still moves the cursor, so the next one is short", () => {
  const s = setup();
  s.get(snapshot(1), synced(1));
  s.begin();
  s.get(synced(90));
  assert.equal(s.cursor(), 90);
});

test("a gap inside a catch-up: nothing of it is kept, and it comes again", () => {
  const s = setup();
  s.get(snapshot(1, [item("a", 1, "Hel")]), synced(1));
  s.begin();
  s.get(save(2, item("b", 2, "x")), delta("zz", 3, "!"), synced(2));
  assert.deepEqual([s.log.starts, s.cursor(), s.texts()], [3, 1, ["Hel"]]);
});

test("the server cut us off for being slow: catch up again", () => {
  const s = setup();
  s.get(snapshot(1), synced(1), { t: "sub-end", ...S, reason: "overflow" });
  assert.deepEqual([s.log.starts, s.store.getState().status], [2, "syncing"]);
});

test("items and runs keep their order; unknown events only move the cursor", () => {
  const s = setup();
  s.get(snapshot(1, [item("a", 1, "a"), item("c", 3, "c")], [], [run("r1", 1, "running")]), synced(1), save(2, item("b", 2, "b")));
  s.get({ t: "event", ...S, seq: 3, event: { seq: 3, type: "run.upserted", threadId: "t", payload: run("r2", 2, "queued") } });
  s.get({ t: "event", ...S, seq: 4, event: { seq: 4, type: "run.upserted", threadId: "t", payload: run("r1", 1, "completed") } });
  s.get({ t: "event", ...S, seq: 5, event: { seq: 5, type: "new.thing", threadId: "t", payload: {} } as never });
  assert.deepEqual(s.texts(), ["a", "b", "c"]);
  assert.deepEqual(s.store.getState().data!.runs.map((r) => `${r.id} ${r.status}`), ["r1 completed", "r2 queued"]);
  assert.equal(s.cursor(), 5);
});

test("a deleted or missing chat ends; a failed load keeps its message", () => {
  const deleted = setup();
  deleted.get(snapshot(1), synced(1), { t: "event", ...S, seq: 2, event: { seq: 2, type: "thread.deleted", threadId: "t", payload: thread } });
  assert.deepEqual([deleted.store.getState().status, deleted.log.closed], ["gone", true]);
  const missing = setup();
  missing.get({ t: "sub-end", ...S, reason: "not-found", message: "No chat." });
  assert.deepEqual([missing.store.getState().status, missing.store.getState().message], ["gone", "No chat."]);
  const broken = setup();
  broken.get({ t: "sub-end", ...S, reason: "error", message: "Reload." });
  assert.deepEqual([broken.store.getState().status, broken.store.getState().message], ["error", "Reload."]);
});

test("a message that waited moves behind one that went first", () => {
  const s = setup();
  s.get(snapshot(1, [item("one", 1, "one"), item("waits", 2, "two")], [], [run("a", 1, "completed"), run("b", 2, "queued")]), synced(1));
  s.get(save(2, item("goes", 2, "Continue")), save(3, item("waits", 3, "two")));
  assert.deepEqual(s.texts(), ["one", "Continue", "two"]);
});

test("an entry that was taken out of the chat leaves the page", () => {
  const s = setup();
  s.get(snapshot(5, [item("a", 1, "one", "completed"), item("b", 2, "two", "completed")]), synced(5));
  s.get({ t: "event", ...S, seq: 6, event: { seq: 6, type: "item.removed", threadId: "t", payload: { id: "a" } } });
  assert.deepEqual(s.texts(), ["two"]);
});

/** `from` = where its newest messages begin. */
const long = (seq: number, items: Item[], cursor: string, from = items[0]!.position, runs: Run[] = []): SubFrame => {
  const f = snapshot(seq, items, [], runs) as Extract<SubFrame, { t: "snapshot" }>;
  return { ...f, data: { ...(f.data as OpenThreadSnapshot), hasMoreHistory: true, historyCursor: cursor, rest: true, from } };
};
const pause = () => new Promise((done) => setTimeout(done, 60));

test("a long chat shows its newest messages at once; the others come behind by themselves, each once and in order", async () => {
  const s = setup();
  s.get(long(5, [item("b", 2, "waits", "pending"), item("e", 5, "new", "completed")], "c6"), synced(5));
  assert.deepEqual([s.texts(), s.store.getState().status, s.asked.map((a) => a.cursor)], [["waits", "new"], "live", ["c6"]]);
  // What is here already was kept up to date, so an older copy of it changes nothing.
  s.get(save(6, item("b", 2, "answered", "resolved")));
  await s.asked[0]!.give({ items: [item("b", 2, "waits", "pending"), item("c", 3, "C"), item("d", 4, "D"), item("e", 5, "new")], historyCursor: "c2", hasMoreHistory: true, rest: true });
  assert.deepEqual(s.texts(), ["answered", "new"], "a part of what belongs together is not shown alone");
  await pause();
  assert.equal(s.asked.at(-1)!.cursor, "c2");
  await s.asked[1]!.give({ items: [item("a", 1, "A")], historyCursor: "file", hasMoreHistory: true });
  // What is only in Claude's own file waits until the user scrolls up.
  assert.deepEqual([s.texts(), s.asked.length, s.store.getState().data!.rest, s.store.getState().data!.cursor], [["A", "answered", "C", "D", "new"], 2, undefined, "file"]);
});

test("asked for by the page too, a part comes once", async () => {
  const s = setup();
  s.get(long(5, [item("b", 2, "B")], "c2"), synced(5));
  void s.store.older();
  assert.equal(s.asked.length, 1);
  await s.asked[0]!.give({ items: [item("a", 1, "A")] });
  assert.deepEqual(s.texts(), ["A", "B"]);
});

test("cut off while the others come: what is here stays, and it goes on after the next connection", async () => {
  const s = setup();
  s.get(long(5, [item("b", 2, "B")], "c2"), synced(5));
  await s.asked[0]!.fail();
  assert.deepEqual([s.texts(), s.store.getState().data!.rest, s.asked.length], [["B"], undefined, 1]);
  s.begin();
  s.get(synced(5));
  assert.deepEqual(s.asked.map((a) => a.cursor), ["c2", "c2"]);
  await s.asked[1]!.give({ items: [item("a", 1, "A")] });
  assert.deepEqual([s.texts(), s.store.getState().data!.cursor], [["A", "B"], null]);
});

test("closed: nothing more is asked for", async () => {
  const s = setup();
  s.get(long(5, [item("b", 3, "B")], "c3"), synced(5));
  s.store.close();
  await s.asked[0]!.give({ items: [item("a", 2, "A")], historyCursor: "c2", rest: true });
  assert.equal(s.asked.length, 1);
});

const of = (runId: string, i: Item): Item => ({ ...i, runId, parentItemId: null });
const answer = (n: number, more: Partial<Run> = {}): Run => ({ ...run(`r${n}`, n, "completed"), userItemId: `u${n}`, source: "user", ...more }) as Run;
/** Two messages of each answer: the user's, at 10, 20, …, and one after it. */
const turn = (n: number) => [of(`r${n}`, item(`u${n}`, n * 10, `ask ${n}`, "completed")), of(`r${n}`, item(`a${n}`, n * 10 + 1, `answer ${n}`, "completed"))];
const drawn = (s: ReturnType<typeof setup>) => {
  const { items, from } = s.store.getState().data!;
  return items.filter((i) => i.position >= from).map((i) => i.id);
};

test("nobody looks at it yet, as when the pointer rests on it: only the first part comes", async () => {
  const s = setup(false);
  s.get(long(5, turn(3), "c", 30, [answer(1), answer(2), answer(3)]), synced(5));
  await pause();
  assert.deepEqual([s.asked.length, s.texts()], [0, ["ask 3", "answer 3"]]);
  s.store.onChange(() => {});
  assert.equal(s.asked.length, 1, "opened");
});

test("it stops where the job of the first message begins; the others come when the user scrolls up", async () => {
  const s = setup();
  const runs = [answer(1), answer(2), answer(3, { source: "auto" }), answer(4)];
  s.get(long(5, [...turn(3).slice(1), ...turn(4)], "c5", 31, runs), synced(5));
  await s.asked[0]!.give({ items: [...turn(3), ...turn(4)], historyCursor: "c3", hasMoreHistory: true, rest: true });
  await pause();
  // The page ends in the middle of an answer. That part waits until the beginning is here.
  await s.asked[1]!.give({ items: [turn(1)[1]!, ...turn(2)], historyCursor: "c1", hasMoreHistory: true, rest: true });
  await pause();
  assert.deepEqual([drawn(s), s.store.getState().data!.rest, s.asked.length], [["u2", "a2", "u3", "a3", "u4", "a4"], undefined, 2]);
  void s.store.older();
  await s.asked[2]!.give({ items: [turn(1)[0]!] });
  assert.deepEqual([drawn(s)[0], s.store.getState().data!.cursor], ["u1", null]);
});

test("too much was missed: what was read further up stays until it came again, and what is gone goes", async () => {
  const s = setup();
  const runs = [answer(1), answer(2), answer(3)];
  s.get(snapshot(1, [...turn(1), ...turn(2)], [], runs), synced(1));
  s.begin();
  s.get(long(900, turn(3), "c", 30, runs), synced(900));
  assert.deepEqual([drawn(s), s.store.getState().data!.rest], [["u1", "a1", "u2", "a2", "u3", "a3"], true]);
  s.get(save(901, of("r2", item("a2", 21, "newest", "completed"))));
  await s.asked[0]!.give({ items: [turn(1)[0]!, of("r2", item("u2", 20, "changed", "completed")), ...turn(2).slice(1), ...turn(3)] });
  assert.deepEqual(s.texts(), ["ask 1", "changed", "newest", "ask 3", "answer 3"]);
});

test("taken out while older ones are on their way: it does not come back", async () => {
  const s = setup();
  s.get(long(5, turn(2), "c", 20, [answer(1), answer(2)]), synced(5));
  s.get({ t: "event", ...S, seq: 6, event: { seq: 6, type: "item.removed", threadId: "t", payload: { id: "a1" } } });
  await s.asked[0]!.give({ items: [...turn(1), ...turn(2)] });
  assert.deepEqual(s.texts(), ["ask 1", "ask 2", "answer 2"]);
});

test("an agent from further back asks the user: the chat is drawn from there on, and what lies between comes", async () => {
  const s = setup();
  const runs = [answer(1), answer(2), answer(3)];
  s.get(long(5, turn(3), "c", 30, runs), synced(5));
  await s.asked[0]!.give({ items: turn(3), historyCursor: "c3", hasMoreHistory: true, rest: true });
  assert.equal(s.store.getState().data!.rest, undefined);
  s.get(save(6, of("r1", item("ask", 15, "May I?", "pending"))));
  assert.deepEqual([drawn(s)[0], s.asked.length], ["ask", 2]);
  await s.asked[1]!.give({ items: [...turn(1), of("r1", item("ask", 15, "May I?", "pending")), ...turn(2)] });
  assert.deepEqual(drawn(s), ["u1", "a1", "ask", "u2", "a2", "u3", "a3"]);
});
