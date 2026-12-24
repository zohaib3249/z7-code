import { test } from "node:test";
import assert from "node:assert/strict";
import type { AgentFields } from "../../../shared/protocol.ts";
import { changedMeanwhile, differences, editsOf, sameFields } from "./agentForm.ts";

const f = (patch: Partial<AgentFields> = {}): AgentFields => ({ description: "a", instructions: "b", uses: ["read", "web"], helpers: [], model: null, context: [], never: [], ask: [], skills: [], stopForOk: null, ...patch });

test("only a real change counts as one", () => {
  assert.ok(sameFields(f(), f({ uses: ["web", "read"], description: "a ", stopForOk: " " })));
  assert.ok(!sameFields(f(), f({ context: [{ name: "x.md", always: true, text: "x" }] })));
});

test("what differs from the file, field by field", () => {
  const rows = differences(f({ uses: ["read"], context: [{ name: "x.md", always: true, text: "x\n" }] }), f({ never: ["run rm"] }));
  assert.deepEqual(rows, [
    { what: "Can use", mine: "Read files", theirs: "Read files, Web" },
    { what: "Never", mine: "", theirs: "run rm" },
    { what: "x.md", mine: "Always read\nx", theirs: "" },
  ]);
});

test("edits survive a reload, and a changed file is noticed", () => {
  const kept = new Map<string, string>();
  const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) };
  const edits = editsOf<AgentFields>(storage, "a");
  assert.equal(edits.get(), null);
  edits.set({ version: "1", fields: f() });
  assert.deepEqual(editsOf<AgentFields>(storage, "a").get(), { version: "1", fields: f() });
  assert.ok(changedMeanwhile(edits.get(), { version: "2" }));
  assert.ok(!changedMeanwhile(edits.get(), { version: "1" }));
  edits.set(null);
  assert.equal(kept.size, 0);
  kept.set("edits:a", "{broken");
  assert.equal(edits.get(), null);
});
