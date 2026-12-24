import { test } from "node:test";
import assert from "node:assert/strict";
import { modeNow } from "../../../shared/modes.ts";
import { chatTools, modeStart, modeText } from "./chatTools.ts";
import { WAYS } from "./ways.ts";

const MODES = ["brainstorm", "plan", "investigate", "debug"] as const;

test("on Auto Claude picks the way and is told only about that one, with the same words as the mode of that name", async () => {
  const [way, ...others] = chatTools("auto");
  assert.deepEqual([way!.name, ...others.map((t) => t.name)], ["way", "agree", "leave_out", "plan"]);
  for (const mode of MODES) {
    assert.ok(String(await way!.run({ way: mode })).startsWith(WAYS[mode]), mode);
    assert.ok(modeStart(mode).includes(WAYS[mode]), mode);
    assert.ok(!chatTools(mode).some((t) => t.name === "way"), mode);
    assert.match(modeText(mode), /The user picked this/, mode);
  }
  assert.match(String(await way!.run({ way: "ui" })), /look at it with/);
  assert.match(String(await way!.run({ way: "debug" })), /call this tool again with "code"/);
  await assert.rejects(way!.run({ way: "x" }), /Pick one of/);
  assert.equal(modeStart("auto"), "");
});

test("what is always in view stays short; how it goes comes later", () => {
  for (const mode of MODES) assert.ok(modeText(mode).length < 1000, `${mode}: ${modeText(mode).length}`);
  assert.ok(modeText("auto").length < 2200);
});

test("without a repo Claude can brainstorm and find out; when nobody is there, it doesn't stop for an OK of the plan", async () => {
  const [plain] = chatTools(null);
  assert.match(String(await plain!.run({ way: "brainstorm" })), /How a brainstorm goes/);
  await assert.rejects(plain!.run({ way: "code" }), /Pick one of: brainstorm, investigate/);
  const tools = chatTools("auto", true);
  assert.deepEqual(tools.map((t) => t.name), ["way"]);
  await assert.rejects(tools[0]!.run({ way: "plan" }), /Pick one of: investigate, debug, code, ui/);
  assert.match(modeText("auto", true), /Nobody is watching/);
  assert.doesNotMatch(modeText("debug", true), /The user picked this/);
});

test("Code and UI from before are Auto now", () => {
  assert.deepEqual(["code", "ui", "plan", "auto", "x", null].map(modeNow), ["auto", "auto", "plan", "auto", null, null]);
});
