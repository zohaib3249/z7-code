import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../db.ts";
import { createChatBus } from "../chats/bus.ts";
import { ChatStore } from "../chats/store.ts";

const PROJ = "p1";
const THREAD = "t1";
const RUN = "r1";

function setup() {
  const db = openDb(":memory:");
  const bus = createChatBus();
  const store = new ChatStore(db, bus);
  const now = new Date().toISOString();
  db.prepare("INSERT INTO projects (id, title, root_path, created_at, updated_at) VALUES (?, 'P', '/tmp/p', ?, ?)").run(PROJ, now, now);
  db.prepare("INSERT INTO threads (id, project_id, title, model, effort, runtime_mode, interaction_mode, agent_type, run_state, workspace_kind, branch_is_temporary, next_run_ordinal, created_at, updated_at) VALUES (?, ?, 'Chat one', 'opus', '', 'auto', 'default', 'lead', 'idle', 'new', 0, 1, ?, ?)").run(THREAD, PROJ, now, now);
  db.prepare("INSERT INTO runs (id, thread_id, ordinal, user_item_id, status, model, requested_at) VALUES (?, ?, 1, 'u1', 'running', 'opus', ?)").run(RUN, THREAD, now);
  return { db, store };
}

const command = (id: string, input: Record<string, unknown>, status: "running" | "completed" = "running") => ({
  id, threadId: THREAD, runId: RUN, type: "command" as const, status,
  payload: { tool: "Bash", input, output: null, truncated: false },
});

test("runningBackgroundCommands: only running, only run_in_background, with the thread title", () => {
  const { store } = setup();
  store.upsertItem(command("c1", { command: "pnpm test", description: "Run the tests", run_in_background: true }));
  store.upsertItem(command("c2", { command: "ls", description: "List", run_in_background: false }));
  store.upsertItem(command("c3", { command: "npm run dev", description: "Dev server", run_in_background: true }, "completed"));
  store.upsertItem(command("c4", { command: "pnpm build", description: "Build", run_in_background: true }));
  const rows = store.runningBackgroundCommands();
  assert.deepEqual(rows.map((r) => r.item.id).sort(), ["c1", "c4"]);
  for (const r of rows) {
    assert.equal(r.threadId, THREAD);
    assert.equal(r.threadTitle, "Chat one");
  }
});

test("runningBackgroundCommands: deleted or archived chats are left out", () => {
  const { db, store } = setup();
  store.upsertItem(command("c1", { command: "pnpm test", run_in_background: true }));
  assert.equal(store.runningBackgroundCommands().length, 1);
  db.prepare("UPDATE threads SET archived_at = ? WHERE id = ?").run(new Date().toISOString(), THREAD);
  assert.equal(store.runningBackgroundCommands().length, 0);
  db.prepare("UPDATE threads SET archived_at = NULL, deleted_at = ? WHERE id = ?").run(new Date().toISOString(), THREAD);
  assert.equal(store.runningBackgroundCommands().length, 0);
});
