import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { test } from "node:test";
import { FakeSessionFile } from "../../../test/fakeSession.ts";
import { tempHome } from "../../../test/tempHome.ts";
import { rawContext, readable } from "./raw.ts";

const save = (s: FakeSessionFile) => {
  const path = s.save(tempHome().dir);
  return { path, bytes: statSync(path).size };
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
  const { entries: all, past } = await rawContext(save(s));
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
  const { entries, past } = await rawContext(save(s));
  assert.deepEqual(past.map((e) => [e.what, e.text]), [["You", "Old question"], ["Says", "Old answer"]]);
  assert.deepEqual(entries.map((e) => [e.what, e.text]), [["General", "You are an agent."], ["Tool Read", "\n\n"], ["Summary of what came before", "They asked something old."], ["You", "New question"]]);
});

test("readable: real lines instead of one long one", () => assert.equal(readable({ a: "x\ny", n: 1, o: { b: 2 } }), 'a:\nx\ny\nn: 1\no: {\n  "b": 2\n}'));
