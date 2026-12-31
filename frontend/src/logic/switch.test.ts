import { test } from "node:test";
import assert from "node:assert/strict";
import { agentTitle, switchedTo, switchWords } from "./switch.ts";

test("an agent's name in the line that says who took over", () => {
  assert.deepEqual(["lead", "planner", "ui-designer", "module-writer"].map(agentTitle), ["Team", "Planner", "UI designer", "Module writer"]);
  assert.deepEqual([switchedTo("coder", undefined), switchedTo(undefined, "plan"), switchedTo("planner", "plan")], ["Coder", "Detail mode", "Planner in Detail mode"]);
});

test("the card says what changes, and what happens without an answer", () => {
  const words = switchWords({ agent: "Planner", mode: "plan", now: "Team" });
  assert.deepEqual([words.title, words.after(4), words.after(0)], ["Switch to Planner in Detail mode?", "Team goes on without switching in 4 s", "Team goes on without switching"]);
  assert.match(words.late, /^Team went on .* You can still switch/);
  assert.equal(switchWords({ agent: null, mode: "debug", now: "Team" }).title, "Switch to Debug mode?");
});
