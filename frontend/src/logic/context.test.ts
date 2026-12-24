import assert from "node:assert/strict";
import { test } from "node:test";
import type { Attachment } from "../../../shared/protocol.ts";
import { lengthText, readSaid, slackOffers, speakers, whenText } from "./context.ts";
import { ChatDraft } from "./newChat.ts";

const link = "https://acme.slack.com/archives/C1ABC/p1700000000123456";
const file = (id: string, to?: string): Attachment => ({ id, name: id, kind: "text", mimeType: "text/plain", sizeBytes: 1, ...(to ? { context: { kind: "slack", place: "#a", at: null, people: [], link: to, part: null } } : {}) });

test("a link to Slack is offered once, until its thread goes along", () => {
  const text = `see ${link}?thread_ts=1700000000.123456&cid=C1ABC and (${link}), not https://slack.com.evil.test/archives/C1ABC/p1700000000123456 or https://acme.slack.com/archives/C1ABC`;
  assert.deepEqual(slackOffers(text, []), [link]);
  assert.deepEqual(slackOffers(text, [file("a", `${link}?thread_ts=1700000000.123456`)]), []);
  assert.equal(slackOffers("https://app.slack.com/client/T1/C1ABC/thread/C1ABC-1700000000.123456", [file("a", link)]).length, 0, "another way to write the same link");
});

test("lines of what was said: time, name, answers; a colon in a text makes no name", () => {
  assert.deepEqual(readSaid("    [2026-12-22 14:03] Priya S: See: this", ["Priya S"]), { time: "2026-12-22 14:03", who: "Priya S", text: "See: this", deep: true });
  assert.deepEqual(readSaid("[00:01:10] Next: ship it", ["Ann"]), { time: "00:01:10", who: null, text: "Next: ship it", deep: false });
  assert.deepEqual(readSaid("Ann: hi", ["Ann"]).who, "Ann");
});

test("length, people and time in words", () => {
  assert.deepEqual([lengthText(3), lengthText(13_100)], ["about 1 word", "about 2,300 words"]);
  assert.deepEqual(speakers([{ t: null, who: null, text: "note" }, { t: 1, who: "Bo", text: "a" }, { t: 2, who: "Ann", text: "abc" }]), [{ name: "Ann", percent: 75 }, { name: "Bo", percent: 25 }]);
  assert.match(whenText(new Date(2026, 11, 22, 15).toISOString(), new Date(2026, 11, 23)), /^Tue,? 22 December,? 15:00$/);
});

test("what was picked from a meeting goes with the message like a file, at most ten", () => {
  const kept = new Map<string, string>();
  const draft = new ChatDraft("r", async () => file("x"), { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v), removeItem: (k) => void kept.delete(k) });
  draft.take(Array.from({ length: 9 }, (_, i) => file(`${i}`)));
  draft.take([file("a", link), file("b")]);
  assert.deepEqual([draft.getState().files.length, draft.getState().files.at(-1)!.context?.link], [10, link]);
  assert.match(draft.getState().error!, /at most 10/);
});
