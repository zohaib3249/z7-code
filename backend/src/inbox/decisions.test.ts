import { test } from "node:test";
import assert from "node:assert/strict";
import { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import { newStore, seedThread } from "../test/fixtures.ts";
import { Decisions } from "./decisions.ts";
import type { DecisionAnswer } from "./types.ts";

function setup() {
  const { db, store } = newStore();
  const changes = new Changes();
  let told = 0;
  changes.listen(() => (told += 1));
  const decisions = new Decisions(db, changes);
  const thread = seedThread(store, { title: "Limit logins" });
  const allow = (key: string) => decisions.open({ kind: "allow", key, threadId: thread.id, title: "Allow a database update?", details: { tool: "Bash", input: { command: "pnpm db:migrate" }, words: "Run a command", why: null, guardrail: "Database changes", always: null } });
  const question = (key: string, multiple = false) => decisions.open({ kind: "question", key, threadId: thread.id, title: "Which one?", details: { questions: [{ id: "q", question: "Which one?", options: [{ label: "A", note: null }, { label: "B", note: null }], multiple }] } });
  return { db, store, changes, decisions, thread, allow, question, told: () => told };
}
const refused = (p: Promise<unknown>, code: string, words: RegExp) => assert.rejects(p, (e) => e instanceof AppError && e.code === code && words.test(e.message));

test("one record per key, with its repo and chat, and other tabs are told once", () => {
  const { decisions, allow, thread, told } = setup();
  const first = allow("i1");
  assert.equal(allow("i1").id, first.id);
  assert.equal(told(), 1);
  const [row] = decisions.listOpen();
  assert.deepEqual([row!.chat, row!.projectId, row!.threadId], ["Limit logins", thread.projectId, thread.id]);
  assert.match(row!.repo!, /^Project/);
});

test("answered twice at the same time: carried out once, the second one is told", async () => {
  const { decisions, allow } = setup();
  const d = allow("i1");
  const seen: unknown[] = [];
  decisions.handle("allow", async (_, answer) => {
    seen.push(answer.choice);
    await new Promise((r) => setTimeout(r, 5));
  });
  const first = decisions.answer(d.id, { choice: "once" }, "c1");
  const second = decisions.answer(d.id, { choice: "no" }, "c2");
  const again = decisions.answer(d.id, { choice: "once" }, "c1"); // sent again after a lost connection
  await refused(second, "conflict", /already answered/);
  assert.equal((await again).id, d.id);
  assert.equal((await first).status, "answered");
  assert.deepEqual(seen, ["once"]);
  assert.equal(decisions.openCount(), 0);
});

test("carrying it out fails: the user sees why and it is open again", async () => {
  const { decisions, allow } = setup();
  const d = allow("i1");
  let fail = true;
  decisions.handle("allow", () => {
    if (fail) throw new AppError("busy", "GitHub can't be reached. Try again.");
  });
  await refused(decisions.answer(d.id, { choice: "once" }, "c1"), "busy", /GitHub/);
  assert.equal(decisions.get(d.id)!.status, "open");
  assert.equal(decisions.get(d.id)!.answer, null);
  fail = false;
  assert.equal((await decisions.answer(d.id, { choice: "once" }, "c1")).status, "answered");
});

test("answered in the chat or no longer needed: it leaves the list and says so", async () => {
  const { decisions, allow, question, thread } = setup();
  const a = allow("i1");
  const b = allow("i2");
  question("i3");
  decisions.answered<"allow">("i1", { choice: "no" });
  decisions.close("i2", "The chat was stopped before you answered.");
  decisions.close("i1", "too late");
  assert.equal(decisions.get(a.id)!.status, "answered");
  await refused(decisions.answer(b.id, { choice: "once" }, "c"), "conflict", /chat was stopped/);
  assert.equal(decisions.openCount(), 1);
  decisions.closeThread(thread.id, "The chat was deleted.");
  assert.equal(decisions.openCount(), 0);
  await refused(decisions.answer("nope", { choice: "once" }, "c"), "not_found", /no longer in the list/);
});

test("after a restart open ones are still there, and a half finished answer is asked again", () => {
  const { db, decisions, allow, question } = setup();
  const a = allow("i1");
  question("i2");
  db.prepare("UPDATE decisions SET status = 'answering', answer_json = '{}' WHERE id = ?").run(a.id);
  const next = new Decisions(db, new Changes());
  next.recover();
  assert.deepEqual(next.listOpen().map((d) => [d.key, d.status]), [["i1", "open"], ["i2", "open"]]);
});

test("most dangerous first, then the oldest; 100 of them", () => {
  const { decisions, allow, question } = setup();
  for (let i = 0; i < 98; i++) question(`q${i}`);
  allow("a1");
  allow("a2");
  const list = decisions.listOpen();
  assert.equal(list.length, 100);
  assert.deepEqual(list.slice(0, 3).map((d) => d.key), ["a1", "a2", "q0"]);
});

test("answers that make no sense are refused before anything happens", async () => {
  const { decisions, allow, question } = setup();
  decisions.handle("allow", () => assert.fail("not carried out"));
  decisions.handle("question", () => {});
  const a = allow("i1");
  for (const bad of [null, {}, { choice: "maybe" }, { choice: "no", text: 5 }]) await refused(decisions.answer(a.id, bad, "c"), "bad_request", /could not be read/);
  const q = question("i2");
  await refused(decisions.answer(q.id, { answers: { other: ["A"] } }, "c"), "bad_request", /could not be read/);
  await refused(decisions.answer(q.id, { answers: { q: ["A", "B"] } }, "c"), "bad_request", /Pick one/);
  await refused(decisions.answer(q.id, { answers: { q: [] }, text: " " }, "c"), "bad_request", /Pick an answer/);
  const done = await decisions.answer(q.id, { answers: {}, text: "Neither" }, "c");
  assert.deepEqual(done.answer, { answers: {}, text: "Neither" } satisfies DecisionAnswer);
  const many = question("i3", true);
  assert.equal((await decisions.answer(many.id, { answers: { q: ["A", "B"] } }, "c")).status, "answered");
});

test("it can be opened inside a chat's own transaction", () => {
  const { store, decisions, thread, allow } = setup();
  assert.throws(() =>
    store.tx(() => {
      allow("i1");
      throw new Error("undone");
    }),
  );
  assert.equal(decisions.openCount(), 0, `nothing of ${thread.id} is left`);
});

test("what automations ask: found by its ticket or pull request, a repo is needed to start, only comments that are there can be sent", async () => {
  const { decisions } = setup();
  const repo = { host: "github.com", owner: "acme", name: "shop" };
  const ticket = (key: string, known: typeof repo | null) => decisions.open({ kind: "ticket", key, title: "Due", details: { key: "APP-1", title: "Due", asked: "", due: null, repo: known, branch: "due", mode: "auto", agent: null, url: null } });
  const review = decisions.open({ kind: "review", key: "pull:github.com/acme/shop#1|review|1", title: "Review", details: { verdict: "Fine", comments: [{ id: "1", path: "a.ts", line: 1, text: "x" }], url: null, ref: { ...repo, number: 1 }, title: "Export", author: "sara", headSha: "a", files: 1 } });
  const note = decisions.open({ kind: "note", key: "pull:github.com/acme/shop#12|note|1", title: "Look", details: { text: "Look", yes: null, no: "Done", url: null, href: null } });
  assert.deepEqual(decisions.about("pull:github.com/acme/shop#1").map((d) => d.id), [review.id], "1 is not 12");
  const seen: unknown[] = [];
  for (const kind of ["ticket", "review", "note"] as const) decisions.handle(kind, (_, a) => void seen.push(a));
  const lost = ticket("ticket:APP-1|a", null);
  await refused(decisions.answer(lost.id, { choice: "start" }, "c"), "bad_request", /Pick the repo/);
  await refused(decisions.answer(lost.id, { choice: "start", repo: { ...repo, owner: "a/b" } }, "c"), "bad_request", /could not be read/);
  await decisions.answer(lost.id, { choice: "start", repo }, "c");
  await decisions.answer(ticket("ticket:APP-1|b", repo).id, { choice: "start" }, "c");
  await refused(decisions.answer(review.id, { choice: "approve", commentIds: ["2"] }, "c"), "bad_request", /could not be read/);
  await decisions.answer(review.id, { choice: "changes", commentIds: ["1"] }, "c");
  await refused(decisions.answer(note.id, { choice: "yes" }, "c"), "bad_request", /could not be read/);
  assert.deepEqual(seen, [{ choice: "start", repo }, { choice: "start", repo }, { choice: "changes", commentIds: ["1"] }]);
});
