import assert from "node:assert/strict";
import { test } from "node:test";
import { countOf, mayDo, startsPrograms } from "./library.ts";

const none = { scripts: [], commands: [], hooks: [], settings: [], agents: [] };
const script = (name: string, changes: boolean, internet = false) => ({ name, about: "", changes, internet });

test("what a plugin brings, counted", () => {
  assert.deepEqual(countOf({ skills: ["a", "b"], tools: [], runs: none }), "2 skills");
  assert.deepEqual(countOf({ skills: ["a"], tools: ["x"], runs: { ...none, scripts: [script("a", true), script("b", false)] } }), "1 skill, 2 scripts and 1 MCP server");
  assert.deepEqual(countOf({ skills: [], tools: [], runs: { ...none, hooks: ["when a chat starts"] } }), "programs that start by themselves");
  assert.deepEqual(countOf({ skills: [], tools: [] }), "nothing that is used here");
});

test("what it may do is said for each kind, and only when it has it", () => {
  assert.deepEqual(startsPrograms({ tools: [], runs: { ...none, agents: ["a"] } }), false);
  assert.deepEqual(mayDo({ tools: [], runs: none }), []);
  const said = mayDo({ tools: [], runs: { ...none, scripts: [script("count", false), script("fix", true)], hooks: ["when a chat starts", "before a step of an agent"], settings: ["Key"] } });
  assert.deepEqual(said[0], "Agents run count without asking you. It reads the chat’s folder and can’t change it.");
  assert.match(said[1], /^Agents run fix, which can change files/);
  assert.match(said[2], /by themselves when a chat starts and before a step of an agent\./);
  assert.match(said.at(-1)!, /^It asks you for: Key\./);
});
