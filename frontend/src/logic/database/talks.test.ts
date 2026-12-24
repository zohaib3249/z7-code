import assert from "node:assert/strict";
import { test } from "node:test";
import { Talks } from "./talks.ts";

const told = (more: object) => ({ askId: "a", version: 0, done: false, reads: false, looks: [], answer: null, sql: null, error: null, stopped: false, ...more });
function standIn(answers: Record<string, unknown[]>) {
  const asked: [string, any][] = [];
  const request = async (method: string, params: unknown) => {
    asked.push([method, params]);
    const next = answers[method]?.shift();
    if (next instanceof Error) throw next;
    return next ?? {};
  };
  return { asked, client: { request } as never };
}
const q = { text: "How many?", sql: null, error: null };

test("an answer comes step by step", async () => {
  const look = { sql: "SELECT 1", why: "", result: null, message: null, ms: null };
  const { client, asked } = standIn({ "db.ask": [told({ reads: true })], "db.askWait": [told({ version: 1, reads: true, looks: [look] }), told({ version: 2, reads: true, looks: [look], done: true, answer: "One" })] });
  const talks = new Talks(client);
  const seen: number[] = [];
  talks.onChange(() => seen.push(talks.of("c").turns.at(-1)?.told.looks.length ?? 0));
  await talks.ask("c", null, q);
  assert.deepEqual([talks.of("c").turns[0]!.told.answer, talks.isBusy("c"), seen], ["One", false, [0, 0, 1, 1]]);
  assert.deepEqual(asked.filter(([m]) => m === "db.askWait").map(([, p]) => p.version), [0, 1]);
});
test("a yes that the app no longer knows is asked for again", async () => {
  const { client } = standIn({ "db.ask": [told({ done: true, answer: "x" })] });
  const talks = new Talks(client);
  await talks.may("c", true);
  assert.equal(talks.of("c").yes, true);
  await talks.ask("c", null, q);
  assert.equal(talks.of("c").yes, false);
});
test("a no and a new conversation begin with nothing, under another number", async () => {
  const { client, asked } = standIn({ "db.ask": [told({ done: true, answer: "x" })] });
  const talks = new Talks(client);
  await talks.ask("c", null, q);
  const { id } = talks.of("c");
  await talks.may("c", false);
  assert.deepEqual([talks.of("c").turns, talks.of("c").id === id], [[], false]);
  assert.deepEqual(asked.at(-1), ["db.claudeMay", { id: "c", talk: id, may: false }]);
});
test("Stop before the server gave it a number still stops it", async () => {
  const { client, asked } = standIn({ "db.ask": [told({})], "db.askWait": [told({ version: 1, done: true, stopped: true })] });
  const talks = new Talks(client);
  const work = talks.ask("c", null, q);
  void talks.stop("c");
  await work;
  assert.ok(asked.some(([m, p]) => m === "db.askStop" && p.askId === "a"));
  assert.equal(talks.of("c").turns[0]!.told.stopped, true);
});
test("a question that got no answer is asked again in its place, one with an answer is not", async () => {
  const { client, asked } = standIn({ "db.ask": [new Error("no power"), told({ done: true, answer: "5" })] });
  const talks = new Talks(client);
  await talks.ask("c", null, { ...q, sql: "SELECT 1" });
  assert.notEqual(talks.of("c").turns[0]!.told.error, null);
  await talks.again("c", null);
  await talks.again("c", null);
  assert.deepEqual(talks.of("c").turns.map((t) => [t.asked, t.told.answer, t.told.error]), [["How many?", "5", null]]);
  assert.deepEqual(asked.map(([, p]) => p.sql), ["SELECT 1", "SELECT 1"]);
});
