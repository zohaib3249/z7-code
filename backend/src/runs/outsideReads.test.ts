import { test } from "node:test";
import assert from "node:assert/strict";
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { rulesHome } from "../test/rulesRepo.ts";
import { Asks, type AskEvent } from "./asks.ts";

test("a chat in a repo reads its own folder without a card, and asks before it reads anywhere else", (t) => {
  const { dir, put, db, team, store, project } = rulesHome(t);
  put("private.csv", "x");
  const root = project.rootPath;
  symlinkSync(dir, join(root, "way-out"));
  for (const [interactionMode, runtimeMode] of [["plan", "approval-required"], ["default", "auto-accept-edits"]] as const) {
    const thread = store.createThread({ projectId: project.id, model: "m", runtimeMode, interactionMode, workspaceKind: "existing", worktreePath: root });
    const asks = new Asks({ db, store, team });
    const card = (tool: string, input: Record<string, unknown>) => asks.look(thread.id, { type: "approval.requested", requestId: "r", tool, input, cwd: root, helper: null, blockedPath: null } as unknown as AskEvent, null) !== null;
    assert.deepEqual([card("Read", { file_path: join(root, "a.py") }), card("Grep", { pattern: "x" }), card("Grep", { pattern: "x", path: "src" }), card("Glob", { pattern: "**/*.py" })], [false, false, false, false], interactionMode);
    assert.deepEqual([card("Read", { file_path: join(dir, "private.csv") }), card("Read", { file_path: join(root, "way-out/private.csv") }), card("Grep", { pattern: "x", path: ".." }), card("Glob", { pattern: "*", path: dir }), card("Glob", { pattern: "../*" }), card("Glob", { pattern: "../../*", path: "src" })], Array(6).fill(true), interactionMode);
  }
});
