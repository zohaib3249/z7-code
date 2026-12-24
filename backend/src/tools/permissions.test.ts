import { test } from "node:test";
import assert from "node:assert/strict";
import { permissionPolicy, permissionResultFromDecision } from "./permissions.ts";

test("runtime mode + plan → Claude permission mode and bypass flag", () => {
  const table = [
    ["approval-required", "default", "default", false],
    ["auto-accept-edits", "default", "acceptEdits", false],
    ["full-access", "default", "bypassPermissions", true],
    ["approval-required", "plan", "default", false],
    ["auto-accept-edits", "plan", "default", false],
    ["full-access", "plan", "default", false], // plan wins: full access must not leak into planning
  ] as const;
  for (const [runtime, interaction, permissionMode, bypass] of table) {
    assert.deepEqual(permissionPolicy(runtime, interaction), { permissionMode, allowDangerouslySkipPermissions: bypass }, `${runtime} + ${interaction}`);
  }
});

test("an unknown stored mode asks for everything instead of getting full access", () => {
  assert.deepEqual(permissionPolicy("something-old" as never, "default"), { permissionMode: "default", allowDangerouslySkipPermissions: false });
});

const base = { toolName: "Bash", toolInput: { command: "ls" }, toolUseID: "toolu_1" };

test("accept → allow this call only", () => {
  const r = permissionResultFromDecision({ ...base, decision: "accept" });
  assert.deepEqual(r, { behavior: "allow", updatedInput: { command: "ls" }, toolUseID: "toolu_1", decisionClassification: "user_temporary" });
});

test("acceptForSession → suggestions are kept for this session only, never saved to a settings file", () => {
  const suggestions = [{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "ls:*" }], behavior: "allow", destination: "localSettings" }] as const;
  const r = permissionResultFromDecision({ ...base, decision: "acceptForSession", suggestions: [...suggestions] as never });
  assert.ok(r.behavior === "allow");
  assert.deepEqual(r.updatedPermissions, [{ ...suggestions[0], destination: "session" }]);
  const none = permissionResultFromDecision({ ...base, decision: "acceptForSession" });
  assert.ok(none.behavior === "allow");
  assert.deepEqual(none.updatedPermissions, [{ type: "addRules", rules: [{ toolName: "Bash" }], behavior: "allow", destination: "session" }]);
});

test("decline → deny with the user's words; cancel → deny and stop the turn", () => {
  const plain = permissionResultFromDecision({ ...base, decision: "decline" });
  assert.deepEqual(plain, { behavior: "deny", message: "User declined tool execution.", toolUseID: "toolu_1", decisionClassification: "user_reject" });
  const said = permissionResultFromDecision({ ...base, decision: "decline", feedback: "  use rg " });
  assert.ok(said.behavior === "deny");
  assert.equal(said.message, "The user declined this tool call and said:\nuse rg");
  const cancel = permissionResultFromDecision({ ...base, decision: "cancel" });
  assert.ok(cancel.behavior === "deny");
  assert.equal(cancel.interrupt, true);
});
