import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { FakeSessionFile } from "../../../test/fakeSession.ts";
import { tempHome } from "../../../test/tempHome.ts";
import { RawFiles, rawBefore, rawHelper, rawHelpers, readable, type RawRow } from "./raw.ts";

const save = (s: FakeSessionFile) => {
  const path = s.save(tempHome().dir);
  const { size, mtimeMs } = statSync(path);
  return { path, bytes: size, changedAt: mtimeMs };
};
const flat = (rows: readonly RawRow[]) => rows.flatMap((r) => r.entries);
const readAll = async (file: ReturnType<typeof save>, ofHelper = false) => {
  const { told, now, past } = await new RawFiles().of(file, { ofHelper });
  return { entries: [...told, ...flat(now)], past: flat(past), ids: new Set([...now, ...past].flatMap((r) => r.names)) };
};
const before = async (file: ReturnType<typeof save>, known: Set<string>, began: string) => {
  const { past, until } = rawBefore(await new RawFiles().of(file), known, began);
  return { past: flat(past), until };
};

test("all that Claude has in view, in order: its prompt, tools, notes, messages, calls and results", async () => {
  const s = new FakeSessionFile("/repo");
  s.asks("Look at the shop");
  s.add({ type: "attachment", attachment: { type: "prompt_snapshot", systemPrompt: ["You are an agent.", "Rules of the shop."], tools: [{ name: "Bash", description: "Runs a command", schema: { type: "object" } }] } });
  s.add({ type: "attachment", attachment: { type: "date" }, rendered: [{ role: "user", content: "Today is Monday." }], renderedRole: "user" });
  s.add({ type: "attachment", attachment: { type: "only_for_itself" } });
  s.uses("c1", "Bash", { command: "ls\npwd", timeout: 5 });
  s.gets("c1", [{ type: "text", text: "a.ts" }]);
  s.says("One file.");
  const { entries: all, past } = await readAll(save(s));
  assert.deepEqual(past, []);
  assert.deepEqual(all.map((e) => [e.role, e.what, e.text]), [
    ["system", "General", "You are an agent."],
    ["system", "General", "Rules of the shop."],
    ["system", "Tool Bash", "Runs a command\n\ntype: object"],
    ["user", "You", "Look at the shop"],
    ["system", "The date", "Today is Monday."],
    ["assistant", "Calls Bash", "command:\nls\npwd\ntimeout: 5"],
    ["tool", "Result of Bash", "a.ts"],
    ["assistant", "Says", "One file."],
  ]);
  assert.equal(new Set(all.map((e) => e.id)).size, all.length, "each has a name of its own");
});

test("after it was made shorter, what came before stands apart, with what was taken back", async () => {
  const s = new FakeSessionFile("/repo");
  s.asks("Old question");
  s.add({ type: "attachment", attachment: { type: "prompt_snapshot", systemPrompt: ["You are an agent."], tools: [{ name: "Read" }] } });
  s.says("Old answer");
  s.add({ type: "system", subtype: "compact_boundary" }, null);
  s.add({ type: "user", isCompactSummary: true, message: { role: "user", content: "They asked something old." } });
  s.asks("New question");
  const { entries, past } = await readAll(save(s));
  assert.deepEqual(past.map((e) => [e.what, e.text]), [["You", "Old question"], ["Says", "Old answer"]]);
  assert.deepEqual(entries.map((e) => [e.what, e.text]), [["General", "You are an agent."], ["Tool Read", "\n\n"], ["Summary of what came before", "They asked something old."], ["You", "New question"]]);
});

test("readable: real lines instead of one long one", () => assert.equal(readable({ a: "x\ny", n: 1, o: { b: 2 } }), 'a:\nx\ny\nn: 1\no: {\n  "b": 2\n}'));

test("a chat that went on from an earlier conversation: what only that one has, once, and nothing said there since", async () => {
  const old = new FakeSessionFile("/repo");
  old.asks("First question");
  old.says("First answer");
  const both = old.asks("Where they part");
  old.says("Said there later");
  const next = new FakeSessionFile("/repo", {}, Date.parse("2026-12-21T09:00:00Z"));
  next.add({ type: "user", uuid: both, message: { role: "user", content: "Where they part" } });
  next.says("Went on here");
  const { ids } = await readAll(save(next));
  const { past, until } = await before(save(old), ids, "2026-12-21T09:00:00Z");
  assert.deepEqual(past.map((e) => e.text), ["First question", "First answer"]);
  assert.equal(until, old.rows[2]!.timestamp);
  assert.deepEqual((await before(save(old), ids, "2026-12-21T09:00:00Z")).past, [], "each only once");
});

test("no row in common: all from before the new one began", async () => {
  const old = new FakeSessionFile("/repo");
  old.asks("One");
  old.says("Two");
  const { past } = await before(save(old), new Set(), old.rows[1]!.timestamp as string);
  assert.deepEqual(past.map((e) => e.text), ["One"]);
});

test("helpers have a context of their own, with their name", async () => {
  const s = new FakeSessionFile("/repo");
  s.asks("Go");
  const file = save(s);
  const folder = join(file.path.replace(/\.jsonl$/, ""), "subagents");
  mkdirSync(folder, { recursive: true });
  const h = new FakeSessionFile("/repo", { isSidechain: true });
  const first = h.asks("Find the bug");
  h.add({ type: "assistant", message: { role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: "Found it" }] } }, first);
  writeFileSync(join(folder, "agent-a1.jsonl"), h.text());
  writeFileSync(join(folder, "agent-a1.meta.json"), JSON.stringify({ agentType: "tester", description: "Look for it" }));
  const [one, ...rest] = await rawHelpers(file, null);
  assert.equal(rest.length, 0);
  assert.equal(one!.name, "tester: Look for it");
  assert.deepEqual((await readAll(one!, true)).entries.map((e) => e.text), ["Find the bug", "Found it"]);
  assert.equal((await rawHelper(file, "a1"))!.path, one!.path);
  assert.equal(await rawHelper(file, "../a1"), null);
  assert.deepEqual(await rawHelpers(file, "2000-01-01T00:00:00Z"), [], "one that began after they parted belongs to the other");
});

test("what was kept when it was made shorter is still in view: behind the summary, not under what came before", async () => {
  const s = new FakeSessionFile("/repo");
  s.asks("Old question");
  s.says("Old answer");
  const kept = [s.asks("Kept question"), s.says("Kept answer")];
  const summary = randomUUID();
  s.add({ type: "system", subtype: "compact_boundary", compactMetadata: { trigger: "auto", preservedMessages: { anchorUuid: summary, uuids: kept, allUuids: [...kept, randomUUID()] } } }, null);
  s.add({ type: "attachment", attachment: { type: "date" }, rendered: [{ content: "Today is Monday." }], renderedRole: "system" });
  s.add({ type: "user", uuid: summary, isCompactSummary: true, message: { role: "user", content: "They asked something old." } });
  s.asks("New question");
  const { entries, past } = await readAll(save(s));
  assert.deepEqual(past.map((e) => e.text), ["Old question", "Old answer"]);
  assert.deepEqual(entries.map((e) => e.text), ["Today is Monday.", "They asked something old.", "Kept question", "Kept answer", "New question"]);
});

test("what the user sent while Claude worked is theirs; what the app or a helper sent is not", async () => {
  const s = new FakeSessionFile("/repo");
  s.asks("Go");
  const came = (attachment: Record<string, unknown>, text: string) => s.add({ type: "attachment", attachment: { type: "queued_command", prompt: text, ...attachment }, rendered: [{ content: text }], renderedRole: "system" });
  came({ commandMode: "prompt" }, "Also the door");
  came({ commandMode: "prompt", origin: { kind: "unclassified" }, isMeta: true }, "Said by the app");
  came({ commandMode: "task-notification", origin: { kind: "task-notification" } }, "A helper is done");
  const { entries } = await readAll(save(s));
  assert.deepEqual(entries.slice(1).map((e) => [e.role, e.what]), [["user", "You, while it worked"], ["system", "Came in while it worked"], ["system", "Came in while it worked"]]);
});

test("a file is read once until it changes, and only so much stays in memory", async () => {
  const make = (text: string) => {
    const s = new FakeSessionFile("/repo");
    s.asks(text);
    return save(s);
  };
  const files = new RawFiles(250);
  const [a, b, c, d] = [make("a".repeat(100)), make("b".repeat(100)), make("c".repeat(100)), make("d".repeat(300))];
  const first = await files.of(a);
  assert.equal(await files.of(a), first);
  await files.of(b);
  assert.equal(await files.of(a), first);
  await files.of(c, { passing: true });
  assert.equal(files.letters, 200, "one that is passing pushes nothing out");
  await files.of(c);
  assert.equal(files.letters, 200);
  assert.equal(await files.of(a), first, "the one not used for longest went");
  await files.of(d);
  assert.equal(files.letters, 200, "too big to keep");
  assert.notEqual(await files.of({ ...a, changedAt: a.changedAt + 1 }), first);
});
