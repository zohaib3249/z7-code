import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { WITHOUT_REPO } from "../../../shared/withoutRepo.ts";
import type { NewThread } from "../chats/store.ts";
import { rulesHome } from "../test/rulesRepo.ts";
import { memoryTool } from "./tool.ts";

function setup(t: TestContext) {
  const h = rulesHome(t);
  const { memory } = h.team;
  const folder = join(h.dir, "demo-rewards");
  mkdirSync(join(folder, "src"), { recursive: true });
  const chat = (title = "Work", more: Partial<NewThread> = {}) => h.store.createThread({ projectId: h.project.id, model: "m", runtimeMode: "approval-required", workspaceKind: "existing", worktreePath: folder, title, ...more });
  const use = async (threadId: string, given: Record<string, string>) => String(await memoryTool({ memory, store: h.store, decided: () => ({ here: "", elsewhere: "" }) }, threadId).run(given));
  const repo = { level: "repo" as const, owner: h.project.id };
  const app = { level: "app" as const, owner: "" };
  return { ...h, memory, folder, chat, use, repo, app };
}

test("one fact for each topic: the newer sentence takes the place of the older, which is kept behind it", async (t) => {
  const s = setup(t);
  const { id } = s.chat();
  assert.match(await s.use(id, { do: "save", topic: "Export separator", fact: "Exports use a comma." }), /^Saved as m1\.$/);
  assert.match(await s.use(id, { do: "save", topic: "export  separator", fact: "Exports use a semicolon.", priority: "important" }), /^Saved as m1, in place of/);
  const [fact, ...more] = s.memory.list(s.repo);
  assert.deepEqual([more.length, fact!.text, fact!.priority, fact!.by, fact!.from?.threadId, fact!.before.map((b) => b.text)], [0, "Exports use a semicolon.", "important", "agent", id, ["Exports use a comma."]]);
  await s.use(id, { do: "forget", id: "m1" });
  assert.equal(s.memory.count(s.repo), 0);
  s.memory.back(1);
  assert.equal(s.memory.count(s.repo), 1);
  await assert.rejects(s.use(id, { do: "save", topic: "Sign-in", fact: "The key is sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789" }), /password or key/);
  await assert.rejects(s.use(id, { do: "save", topic: "Long", fact: "word ".repeat(100) }), /too long/);
});

test("what the user said is not an agent's to change, and only it can be told to every chat", async (t) => {
  const s = setup(t);
  const { id } = s.chat();
  await assert.rejects(s.use(id, { do: "save", topic: "Tests", fact: "Run them all.", priority: "always" }), /Only what the user said/);
  await s.use(id, { do: "save", topic: "Tests", fact: "Run them all.", priority: "always", by: "user" });
  await assert.rejects(s.use(id, { do: "save", topic: "tests", fact: "Run none." }), /The user said this/);
  await assert.rejects(s.use(id, { do: "change", id: "m1", fact: "Run none." }), /The user said this/);
  await assert.rejects(s.use(id, { do: "forget", id: "m1" }), /The user said this/);
  assert.match(await s.use(id, { do: "change", id: "m1", fact: "Run the quick ones.", by: "user" }), /Changed m1/);
  const lead = s.chat("Lead");
  const alone = s.chat("Alone", { partOf: lead.id });
  await assert.rejects(s.use(alone.id, { do: "save", topic: "X", fact: "Y.", by: "user" }), /Nobody is watching/);
});

test("found by any form of a word, the best first; the priority decides between equals; other repos and chats stay out", async (t) => {
  const s = setup(t);
  const { id } = s.chat();
  const other = s.chat("Other");
  await s.use(id, { do: "save", topic: "Payout job", fact: "Payouts run once a day." });
  await s.use(id, { do: "save", topic: "Payout table", fact: "Payouts stand in the table ledger.", priority: "important" });
  await s.use(id, { do: "save", topic: "Colours", fact: "The page uses tokens." });
  await s.use(other.id, { do: "save", topic: "Payout try", fact: "Payout by hand did not work.", level: "chat" });
  const there = s.store.createProject({ title: "web-api", rootPath: join(s.dir, "web-api") });
  s.memory.save({ level: "repo", owner: there.id, topic: "Payout API", text: "Payouts come from web-api.", by: "agent" });
  const found = await s.use(id, { do: "find", words: "how is a payout paid" });
  assert.deepEqual([...found.matchAll(/^- (m\d+)/gm)].map((m) => m[1]), ["m2", "m1"]);
  assert.match(await s.use(id, { do: "find", words: "payout", repo: "Web-API" }), /Payout API/);
  await assert.rejects(s.use(id, { do: "find", words: "payout", repo: "nope" }), /There are: /);
  assert.match(await s.use(id, { do: "find", words: 'ledger" OR "x' }), /Payout table/, "signs of the search are only text");
  assert.match(await s.use(id, { do: "find", words: "zebra" }), /^Nothing is remembered/);
  assert.match(await s.use(id, { do: "find" }), /most important first:\n- m2/);
  await assert.rejects(s.use(id, { do: "forget", id: "m4" }), /There is no/, "the fact of another chat");
  const plain = s.chat("Plain", { projectId: WITHOUT_REPO });
  assert.match(await s.use(plain.id, { do: "find", words: "payouts" }), /Payout API[^\n]*web-api/);
});

test("a chat starts with the most important; that text stays, and what is new comes with a message, once", async (t) => {
  const s = setup(t);
  s.memory.save({ ...s.app, topic: "Commits", text: "Never name an agent in a commit.", priority: "always", by: "user" });
  s.memory.save({ ...s.repo, topic: "Ports", text: "Tests need Redis on 6380.", priority: "important", by: "agent" });
  s.memory.save({ ...s.repo, topic: "Export separator", text: "Exports use a semicolon.", by: "agent" });
  const chat = s.chat();
  const start = s.memory.startText(chat);
  assert.match(start, /Always:\n- m1 Commits: [^\n]*the user[^\n]*every repo\)\n\nImportant:\n- m2 Ports[^]*1 more is kept and not shown here[^\n]*Export separator\.$/);
  assert.match(s.team.skillsFor(s.store.getThread(chat.id)!).instructions, /What is remembered[^]*Never name an agent/);
  assert.equal(s.memory.note(chat.id, "Thanks, go on"), "");
  assert.match(s.memory.note(chat.id, "Which separator has the export?"), /m3 Export separator/);
  assert.equal(s.memory.note(chat.id, "Which separator has the export?"), "", "it knows that now");

  s.memory.save({ ...s.repo, topic: "Ports", text: "Tests need Redis on 6390.", by: "user" });
  s.memory.save({ ...s.repo, topic: "Words", text: "Say shop, not store.", priority: "always", by: "user" });
  s.memory.remove(1);
  const said = s.memory.note(chat.id, "ok");
  assert.match(said, /m1 \(Commits\) no longer holds/);
  assert.match(said, /6390[^\n]*changed since you read it/);
  assert.match(said, /Say shop/);
  assert.equal(s.memory.note(chat.id, "ok"), "");
  assert.equal(s.memory.startText(chat), start, "or the program of the chat would start again");
  assert.match(s.memory.startText(s.chat("Next")), /Say shop[^]*6390/);
});

test("a shortened chat gets its own facts back, the most important first, and what came after its start", async (t) => {
  const s = setup(t);
  s.memory.save({ ...s.repo, topic: "Ports", text: "Redis on 6380.", priority: "important", by: "agent" });
  const chat = s.chat();
  s.memory.startText(chat);
  assert.equal(s.memory.shortened(chat.id), "");
  await s.use(chat.id, { do: "save", topic: "Tried", fact: "A bigger pool did not help.", level: "chat" });
  await s.use(chat.id, { do: "save", topic: "Cause", fact: "The lock is taken twice.", level: "chat", priority: "important" });
  s.memory.save({ ...s.repo, topic: "Rule", text: "No raw SQL.", priority: "always", by: "user" });
  const text = s.memory.shortened(chat.id);
  assert.match(text, /m3 Cause[^\n]*\n- m2 Tried[^\n]*\n- m4 Rule/);
  assert.doesNotMatch(text, /6380/, "that is still in its instructions");
  assert.match(s.memory.forHelper(chat.id), /No raw SQL/);
  assert.doesNotMatch(s.memory.forHelper(chat.id), /Tried/);
});

test("a fact names its files: when one changes, whoever reads it is told to look first", async (t) => {
  const s = setup(t);
  writeFileSync(join(s.folder, "src/pay.ts"), "one\n");
  const { id } = s.chat();
  await assert.rejects(s.use(id, { do: "save", topic: "Pay", fact: "It rounds down.", files: "src/none.ts" }), /There is no file/);
  await assert.rejects(s.use(id, { do: "save", topic: "Pay", fact: "It rounds down.", files: "../other.ts" }), /There is no file/);
  await s.use(id, { do: "save", topic: "Pay", fact: "It rounds down.", files: "src/pay.ts" });
  assert.doesNotMatch(await s.use(id, { do: "find", words: "pay" }), /CHECK/);
  writeFileSync(join(s.folder, "src/pay.ts"), "two\n");
  assert.match(await s.use(id, { do: "find", words: "pay" }), /CHECK FIRST: src\/pay\.ts changed since/);
  await s.use(id, { do: "save", topic: "Pay", fact: "It rounds down." });
  assert.doesNotMatch(await s.use(id, { do: "find", words: "pay" }), /CHECK/, "looked at, and it still holds");
});

test("only so many are told to every chat", (t) => {
  const s = setup(t);
  for (let i = 0; i < 15; i++) s.memory.save({ ...s.app, topic: `T${i}`, text: "x", priority: "always", by: "user" });
  assert.throws(() => s.memory.save({ ...s.app, topic: "One more", text: "x", priority: "always", by: "user" }), /lower priority/);
  s.memory.save({ ...s.app, topic: "T3", text: "y", priority: "always", by: "user" });
});

test("an agent saves for every repo, also from a chat without one; a chat that works alone can't", async (t) => {
  const s = setup(t);
  const plain = s.chat("Plain", { projectId: WITHOUT_REPO });
  await s.use(plain.id, { do: "save", topic: "Answers", fact: "Short answers are read, long ones are not.", level: "app", priority: "important" });
  assert.deepEqual(s.memory.list(s.app).map((f) => [f.topic, f.by]), [["Answers", "agent"]]);
  s.memory.remove(1);
  await assert.rejects(s.use(plain.id, { do: "save", topic: "Look first", fact: "Read the code first.", by: "user" }), /level "app"/);
  await s.use(plain.id, { do: "save", topic: "Look first", fact: "Read the code first.", level: "chat", by: "user", priority: "always" });
  assert.deepEqual(s.memory.all().chats, [{ threadId: plain.id, title: "Plain" }]);
  assert.match(await s.use(plain.id, { do: "change", id: "m2", level: "app", priority: "always", by: "user" }), /Changed m2/);
  const all = s.memory.all();
  assert.deepEqual([all.chats, all.facts.map((f) => [f.level, f.owner, f.topic, f.from?.threadId])], [[], [["app", null, "Look first", plain.id]]]);
  assert.match(s.memory.startText(s.chat()), /Read the code first/);
  const alone = s.chat("Alone", { partOf: plain.id });
  await assert.rejects(s.use(alone.id, { do: "save", topic: "X", fact: "Y.", level: "app" }), /works alone/);
});

test("the page gets a part at a time: every place in its order, a search over all of it, and how many are left", (t) => {
  const s = setup(t);
  const own = s.chat("Own");
  for (let i = 0; i < 5; i++) s.memory.save({ ...s.repo, topic: `Table ${i}`, text: i === 0 ? "It holds payouts." : "It holds orders.", by: "user" });
  s.memory.save({ ...s.app, topic: "Commits", text: "Keep them small.", priority: "always", by: "user" });
  s.memory.save({ level: "chat", owner: own.id, topic: "Payout try", text: "It did not work.", by: "agent" });
  const part = (more: Parameters<typeof s.memory.all>[0]) => {
    const got = s.memory.all(more);
    return [got.facts.map((f) => f.topic), got.more, got.kept, got.chats.length];
  };
  assert.deepEqual(part({ most: 2 }), [["Commits", "Table 4"], 5, 7, 0]);
  assert.deepEqual(part({ most: 7 })[3], 1, "a chat comes with its first fact");
  assert.deepEqual(part({ search: " payout ", most: 1 }), [["Table 0"], 1, 7, 0], "also what is not shown yet is found");
  assert.deepEqual(part({ at: s.repo, most: 2 }), [["Table 4", "Table 3"], 3, 5, 0]);
  assert.deepEqual(part({ at: s.app, search: "zebra" }), [[], 0, 1, 0]);
  const { all, app, repos } = s.memory.counts();
  assert.deepEqual([all, app, repos.get(s.project.id)], [7, 1, 5]);
});
