import { test } from "node:test";
import assert from "node:assert/strict";
import { rulesHome } from "../test/rulesRepo.ts";

test("a model for helpers from Settings goes to every helper that names none, so Claude can't start them as its own", (t) => {
  const h = rulesHome(t);
  const thread = h.store.createThread({ projectId: h.project.id, model: "claude-sonnet-4-5", runtimeMode: "approval-required", workspaceKind: "existing", worktreePath: h.dir, title: "Work", mode: "auto", agentType: "lead", agentSnapshot: h.team.agents.snapshot(h.project.id, "lead") });
  const helpers = () => h.team.skillsFor(h.store.getThread(thread.id)!).agent?.helpers ?? [];
  assert.ok(helpers().length > 0, "the lead of the test rules has helpers");
  assert.ok(helpers().every((x) => x.model === null), "by default they work with the chat's model");
  h.team.settings.update({ helpersModel: "codex:gpt-5.5" });
  assert.ok(helpers().every((x) => x.model === "codex:gpt-5.5"), "now each of them runs on Codex");
  h.team.settings.update({ helpersModel: null });
  assert.ok(helpers().every((x) => x.model === null), "and back");
  assert.throws(() => h.team.settings.update({ helpersModel: "two words" }), /Pick a model/);
});
