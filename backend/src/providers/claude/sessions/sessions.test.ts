import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { appendFileSync, closeSync, copyFileSync, mkdirSync, openSync, statSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { turnItems } from "../../../chats/turnItems.ts";
import { FakeSessionFile } from "../../../test/fakeSession.ts";
import { tempHome } from "../../../test/tempHome.ts";
import { SessionList } from "./files.ts";
import { HelperFiles, readTurns, type Turn } from "./read.ts";

function claude(t: TestContext) {
  const home = tempHome();
  t.after(home.cleanup);
  return { dir: home.dir, env: { CLAUDE_CONFIG_DIR: home.dir } };
}
const fileOf = (path: string) => ({ path, bytes: statSync(path).size });
const items = (turn: Turn, path: string) => turnItems(turn, { id: "run", threadId: "chat" }, new HelperFiles({ path }));
const texts = (turns: Turn[]) => turns.map((t) => t.text);

test("the timeline of a session: words, steps at once, a helper with its own, and without what was thought or taken back", async (t) => {
  const { dir } = claude(t);
  const s = new FakeSessionFile("/w/shop");
  s.note({ type: "mode", mode: "default" });
  s.add({ type: "attachment", attachment: { type: "date", date: "2026-12-20" } });
  s.asks([{ type: "text", text: "Fix the report <system-reminder>secret</system-reminder>" }, { type: "image", source: { type: "base64", media_type: "image/png", data: "aGk=" } }]);
  s.add({ type: "assistant", message: { id: "m1", role: "assistant", content: [{ type: "thinking", thinking: "hmm" }] } });
  s.add({ type: "assistant", message: { id: "m1", role: "assistant", content: [{ type: "text", text: "Looking." }] } });
  const a = s.uses("t1", "Bash", { command: "ls" }, "m1");
  const b = s.uses("t2", "Read", { file_path: "/w/shop/a.ts" }, "m1");
  s.gets("t2", [{ type: "text", text: "code" }, { type: "image", source: { data: "x".repeat(1000) } }], {}, b);
  const second = s.gets("t1", "a.ts", {}, a);
  // Claude Code goes on from only one of the two.
  const dropped = s.asks("Forget this one", second);
  s.says("Dropped answer");
  assert.ok(dropped);
  s.add({ type: "assistant", message: { id: "m2", role: "assistant", content: [{ type: "tool_use", id: "t3", name: "Agent", input: { subagent_type: "Explore", description: "Find it", prompt: "Look for it" } }] } }, second);
  s.gets("t3", "Async agent launched successfully. agentId: abc1 (internal ID)", { toolUseResult: { agentId: "abc1" } });
  s.says("Found it.");
  const path = s.save(dir);
  const helper = new FakeSessionFile("/w/shop", { isSidechain: true });
  helper.asks("Look for it");
  helper.uses("h1", "Grep", { pattern: "x" });
  helper.gets("h1", "hit");
  helper.says("It is in a.ts");
  const beside = join(path.replace(".jsonl", ""), "subagents");
  mkdirSync(beside, { recursive: true });
  writeFileSync(join(beside, "agent-abc1.jsonl"), helper.text());
  writeFileSync(join(beside, "agent-abc1.meta.json"), JSON.stringify({ toolUseId: "t3" }));

  const { turns, older } = await readTurns(fileOf(path));
  assert.deepEqual(texts(turns), ["Fix the report"]);
  assert.equal(older, null);
  assert.equal(turns[0]!.pictures.length, 1);
  const got = await items(turns[0]!, path);
  assert.deepEqual(got.map((i) => [i.type, i.status, i.text]), [
    ["assistant_message", "completed", "Looking."],
    ["command", "completed", "ls"],
    ["tool_call", "completed", null],
    ["subagent", "completed", "Find it"],
    ["tool_call", "completed", null],
    ["assistant_message", "completed", "It is in a.ts"],
    ["assistant_message", "completed", "Found it."],
  ]);
  const agent = got.find((i) => i.type === "subagent")!;
  assert.equal((agent.payload as { result: string }).result, "It is in a.ts");
  assert.ok((agent.payload as { endedAt: string }).endedAt.startsWith("2026-12-20"));
  assert.deepEqual(got.filter((i) => i.parentItemId === agent.id).length, 2);
  assert.ok(!JSON.stringify(got).includes("hmm") && !JSON.stringify(got).includes("xxxx"));
});

test("commands, a stop, a question to the user, messages in between, and a history that was shortened", async (t) => {
  const { dir } = claude(t);
  const s = new FakeSessionFile("/w/shop");
  s.asks("Old question");
  s.says("Old answer");
  const end = s.rows.at(-1)!.uuid as string;
  s.add({ type: "system", subtype: "compact_boundary", logicalParentUuid: end }, null);
  s.add({ type: "user", isCompactSummary: true, message: { role: "user", content: "This session is being continued from…" } });
  s.asks("<command-name>/review</command-name><command-message>review</command-message><command-args>all of it</command-args>");
  s.add({ type: "user", isMeta: true, message: { role: "user", content: "The text of the command" } });
  s.uses("q", "AskUserQuestion", { questions: [{ question: "Which one?", options: [{ label: "A" }, { label: "B" }] }] });
  s.gets("q", "answered", { toolUseResult: { answers: { "Which one?": "B" } } });
  s.add({ type: "attachment", attachment: { type: "queued_command", prompt: "and quickly", commandMode: "prompt" } });
  s.add({ type: "attachment", attachment: { type: "queued_command", prompt: "<task-notification>x</task-notification>", commandMode: "task-notification" } });
  s.uses("b", "Bash", { command: "sleep 9" });
  s.add({ type: "user", message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user for tool use]" }] } });
  const path = s.save(dir);
  const { turns } = await readTurns(fileOf(path));
  assert.deepEqual(texts(turns), ["Old question", "/review all of it"]);
  assert.deepEqual([turns[0]!.stopped, turns[1]!.stopped], [false, true]);
  assert.equal((await items(turns[0]!, path)).at(-1)!.type, "notice");
  const got = await items(turns[1]!, path);
  assert.deepEqual(got.map((i) => [i.type, i.status]), [["user_input_request", "resolved"], ["user_message", "completed"], ["command", "cancelled"]]);
  assert.deepEqual((got[0]!.payload as { answers: unknown }).answers, { 1: ["B"] });
});

test("helpers of old versions stand between the other rows", async (t) => {
  const { dir } = claude(t);
  const s = new FakeSessionFile("/w/shop", { version: "1.0.60", gitBranch: "" });
  s.asks("Go");
  s.uses("t", "Task", { description: "Look", prompt: "Look around", subagent_type: "general-purpose" });
  const root = s.add({ type: "user", isSidechain: true, message: { role: "user", content: "Look around" } }, null);
  s.add({ type: "assistant", isSidechain: true, message: { id: "side", role: "assistant", content: [{ type: "text", text: "Nothing here" }] } }, root);
  s.gets("t", [{ type: "text", text: "Nothing here" }]);
  s.says("Done");
  const path = s.save(dir);
  const [turn] = (await readTurns(fileOf(path))).turns;
  const got = await items(turn!, path);
  assert.deepEqual(got.map((i) => [i.type, i.parentItemId !== null]), [["subagent", false], ["assistant_message", true], ["assistant_message", false]]);
});

test("a page at a time, and up to a message that is known", async (t) => {
  const { dir } = claude(t);
  const s = new FakeSessionFile("/w/shop");
  const ids = Array.from({ length: 25 }, (_, i) => (s.asks(`q${i}`), s.says(`a${i}`), s.rows.at(-2)!.uuid as string));
  const file = fileOf(s.save(dir));
  const seen: string[][] = [];
  for (let from: Awaited<ReturnType<typeof readTurns>>["older"] | undefined; from !== null; ) {
    const page = await readTurns(file, from ? { from } : {});
    seen.unshift(texts(page.turns));
    from = page.older;
  }
  assert.deepEqual(seen.map((p) => p.length), [5, 10, 10]);
  assert.deepEqual(seen.flat(), Array.from({ length: 25 }, (_, i) => `q${i}`));
  const news = await readTurns(file, { until: (id) => id === ids[22], turns: 100 });
  assert.deepEqual([texts(news.turns), news.met?.text], [["q23", "q24"], "q22"]);
});

test("broken lines cost only themselves", async (t) => {
  const { dir } = claude(t);
  const s = new FakeSessionFile("/w/shop");
  for (let i = 0; i < 4; i++) {
    s.asks(`q${i}`);
    s.says(`a${i}`);
  }
  const lines = s.text().trimEnd().split("\n");
  // Cut off in the middle, with the next row right behind it; one that is no row at all; one that is gone; the end is half written.
  const broken = [...lines.slice(0, 1), lines[1]!.slice(0, 200) + lines[2]!, "not json", "null", ...lines.slice(4), lines[7]!.slice(0, 90)].join("\n");
  const { turns, older } = await readTurns(fileOf(s.save(dir, broken)));
  assert.deepEqual(texts(turns), ["q0", "q1", "q2", "q3"]);
  assert.equal(older, null);
  for (const text of ["", "\n\n", "nope", '{"a":']) assert.deepEqual((await readTurns(fileOf(s.save(dir, text)))).turns, []);
});

test("the list: all of them, titles as in the terminal, nothing empty, no helpers, none twice", async (t) => {
  const { dir, env } = claude(t);
  const make = (cwd: string, at: string, fill: (s: FakeSessionFile) => void, more = {}) => {
    const s = new FakeSessionFile(cwd, more, Date.parse(at));
    fill(s);
    return { id: s.id, path: s.save(dir) };
  };
  const first = make("/w/shop", "2026-12-01T10:00:00Z", (s) => (s.asks("Fix the\nlogin"), s.says("ok"), s.asks("more"), s.says("ok")));
  const named = make("/w/shop/api", "2026-12-03T10:00:00Z", (s) => (s.asks("x"), s.note({ type: "ai-title", aiTitle: "By Claude" }), s.note({ type: "custom-title", customTitle: "My name" })));
  make("/w/shop", "2026-12-04T10:00:00Z", (s) => s.add({ type: "user", isMeta: true, message: { role: "user", content: "nobody wrote" } }));
  make("/w/shop", "2026-12-04T10:00:00Z", (s) => s.asks("a helper"), { isSidechain: true });
  const deep = "/w/deep".padEnd(300, "x");
  const far = make(deep, "2026-11-04T10:00:00Z", (s) => s.asks("far down"));
  // The terminal keeps a new name beside the session too, and its rows can be far up in it.
  mkdirSync(far.path.replace(/\.jsonl$/, ""));
  writeFileSync(join(far.path.replace(/\.jsonl$/, ""), "custom-title.json"), '{"customTitle":"Named beside it","by":"command"}');
  const moved = join(dir, "projects/-w-elsewhere");
  mkdirSync(moved);
  copyFileSync(first.path, join(moved, `${first.id}.jsonl`));
  writeFileSync(join(moved, `${first.id}.orphaned-1-a.jsonl`), "{}");
  const list = await new SessionList(env).all();
  assert.deepEqual(list.map((s) => [s.id, s.title, s.folder, s.messages]), [[named.id, "My name", "/w/shop/api", 1], [first.id, "Fix the login", "/w/shop", 2], [far.id, "Named beside it", deep, 1]]);
  assert.equal(list[1]!.lastUsedAt, "2026-12-01T10:00:04.000Z");
});

test("500 sessions, one of them over 100 MB: the list and the newest messages come at once", { timeout: 60_000 }, async (t) => {
  const { dir, env } = claude(t);
  const big = new FakeSessionFile("/w/shop", {}, Date.parse("2026-12-22T10:00:00Z"));
  big.asks("The very first message");
  big.uses("t", "Bash", { command: "cat log" });
  const path = big.save(dir);
  const handle = openSync(path, "a");
  const filler = `${JSON.stringify({ type: "api-request-blob", message: "x".repeat(1_000_000) })}\n`;
  for (let i = 0; i < 110; i++) writeSync(handle, filler);
  closeSync(handle);
  const before = big.rows.length;
  big.gets("t", "log");
  for (let i = 0; i < 12; i++) (big.asks(`late ${i}`), big.says("y".repeat(1000)));
  appendFileSync(path, big.rows.slice(before).map((r) => `${JSON.stringify(r)}\n`).join(""));
  assert.ok(statSync(path).size > 100_000_000);
  for (let i = 0; i < 499; i++) {
    const s = new FakeSessionFile("/w/shop", {}, Date.parse("2026-12-01T10:00:00Z") + i * 60_000);
    s.asks(`Session ${i}`);
    s.uses(randomUUID(), "Bash", { command: "z".repeat(100_000) });
    s.says("ok");
    s.save(dir);
  }
  const sessions = new SessionList(env);
  const took = async (what: () => Promise<unknown>) => {
    const start = performance.now();
    await what();
    return performance.now() - start;
  };
  const firstTime = await took(async () => assert.equal((await sessions.all()).length, 500));
  const again = await took(() => sessions.all());
  const newest = await took(async () => assert.equal((await readTurns(fileOf(path))).turns.at(-1)!.text, "late 11"));
  t.diagnostic(`list ${Math.round(firstTime)} ms, again ${Math.round(again)} ms, newest messages of the big one ${Math.round(newest)} ms`);
  assert.ok(firstTime < 3000 && again < 500 && newest < 500, `${firstTime} ${again} ${newest}`);
  const { turns } = await readTurns(fileOf(path), { turns: 50 });
  assert.equal(turns[0]!.text, "The very first message");
});
