import { test } from "node:test";
import assert from "node:assert/strict";
import { newStore, seedThread } from "../test/fixtures.ts";
import { searchMessages, snippet } from "./search.ts";

test("what was said is found in all chats: all words in one message, newest first, one line per chat", () => {
  const { store } = newStore();
  let n = 0;
  const say = (threadId: string, mine: string, reply: string) => {
    const { run } = store.sendMessage({ commandId: `c${++n}`, threadId, text: mine, status: "queued" });
    return store.upsertItem({ threadId, runId: run.id, type: "assistant_message", status: "completed", text: reply, payload: { text: reply } });
  };
  const a = seedThread(store, { title: "Shop" });
  const b = seedThread(store, { title: "Bills" });
  const gone = seedThread(store, { title: "Gone" });
  say(a.id, "How does the LOGIN work?", "The login checks a cookie.");
  say(a.id, "thanks", "ok");
  say(b.id, "login page is 100% blue", "yes");
  say(gone.id, "login", "yes");
  store.setThreadArchived(a.id, true);
  store.deleteThread(gone.id);
  const found = (text: string) => store.searchMessages(text).map((h) => `${h.title} ${h.by} ${h.more}`);
  assert.deepEqual(found("login").sort(), ["Bills you 0", "Shop agent 1"], "archived ones too, deleted ones not");
  assert.equal(store.searchMessages("cookie")[0]!.archived, true);
  assert.deepEqual(found("cookie login"), ["Shop agent 0"]);
  assert.deepEqual(found("cookie blue"), []);
  assert.deepEqual(found("100%"), ["Bills you 0"], "% is a letter like any other");
  assert.deepEqual(found("_"), []);
  assert.deepEqual(found(" "), []);
});

test("the line shows the words around the first hit", () => {
  assert.equal(snippet("a  b\nc", "b"), "a b c");
  const long = `${"word ".repeat(50)}needle${" word".repeat(50)}`;
  assert.match(snippet(long, "needle"), /^… word.*needle.*…$/);
  assert.ok(snippet(long, "needle").length < 175);
  assert.match(snippet("x".repeat(300) + "needle", "needle"), /needle/);
});

test("a search reads only what was said, not every step of every chat", () => {
  const { store } = newStore();
  const asked: string[] = [];
  const db = { prepare: (sql: string) => (asked.push(sql), store.db.prepare(sql)) } as unknown as typeof store.db;
  searchMessages(db, "login");
  const plan = store.db.prepare(`EXPLAIN QUERY PLAN ${asked[0]}`).all("%login%") as { detail: string }[];
  assert.match(plan[0]!.detail, /^SCAN i USING INDEX items_said$/);
  assert.ok(!plan.some((p) => p.detail.includes("ORDER BY")), "and nothing has to be sorted");
});
