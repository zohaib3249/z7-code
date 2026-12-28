import assert from "node:assert/strict";
import { test } from "node:test";
import { newStore, seedThread } from "../test/fixtures.ts";
import { SentPrompts } from "./sentPrompts.ts";

test("what Claude Code wrote down only holds while the instructions are those of the start", () => {
  const { db, store } = newStore();
  const { id: threadId } = seedThread(store);
  const sent = new SentPrompts(db);
  const at = (resume: boolean, nativeSessionId = "s1") => ({ threadId, nativeSessionId, resume });
  assert.equal(sent.of(threadId, "s1"), null);
  assert.equal(sent.sent(at(true), "a"), false, "from before the app kept it: not known what it began with");
  assert.equal(sent.sent(at(false, "s2"), "a"), true);
  assert.equal(sent.sent(at(true, "s2"), "a"), true);
  assert.equal(sent.sent(at(true, "s2"), "b"), false, "a rule changed");
  assert.equal(sent.of(threadId, "s2")?.now, "b");
  assert.equal(sent.sent(at(true, "s2"), "a"), true, "and back");
  assert.equal(sent.sent({ ...at(false, "s3"), copyOf: "s2" }, "a"), false, "a copy goes on with the record of the other one");
});
