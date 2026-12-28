import { test } from "node:test";
import assert from "node:assert/strict";
import { toldParts } from "./raw.ts";

test("what the app tells an agent stands in parts by heading; the headings inside a rule stay in the rule", () => {
  const parts = toldParts('# Agent: Team\nYou lead.\n\n# Mode: Auto\nPick.\n\n# Rules\nFollow them.\n\n# Coding rules\nShort.\n\n```\n# Skills\n```\n\n# Skills\nOpen one.');
  assert.deepEqual(parts.map((p) => [p.id, p.what]), [["app:0", "Agent: Team"], ["app:1", "Mode: Auto"], ["app:2", "Rules"], ["app:3", "Skills"]]);
  assert.match(parts[2]!.text, /# Coding rules[^]*```\n# Skills/);
});
