import { test } from "node:test";
import assert from "node:assert/strict";
import { AppError } from "../lib/errors.ts";
import { newStore, seedThread } from "../test/fixtures.ts";

test("create project + thread → project.upserted then thread.upserted with increasing seq", () => {
  const { db, store, seen } = newStore();
  const project = store.createProject({ title: "Shop", rootPath: "/repos/shop" });
  const thread = store.createThread({
    projectId: project.id,
    model: "claude-opus-4-1",
    runtimeMode: "approval-required",
    workspaceKind: "new",
    agentSnapshot: { title: "Coder", tools: ["Read"] },
  });

  const rows = db.prepare("SELECT seq, type, entity_id, thread_id, project_id FROM events ORDER BY seq").all().map((r) => ({ ...r }));
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => r.type), ["project.upserted", "thread.upserted"]);
  assert.ok((rows[1]!.seq as number) > (rows[0]!.seq as number));
  assert.equal(rows[1]!.thread_id, thread.id);
  assert.equal(rows[1]!.project_id, project.id);
  assert.deepEqual(seen.map((e) => e.seq), rows.map((r) => r.seq));

  assert.equal(thread.title, "New chat");
  assert.equal(thread.runState, "idle");
  assert.equal(thread.interactionMode, "default");
  assert.equal(thread.worktreeState, "none");
  assert.equal(thread.claudeSessionReady, false);
  assert.deepEqual(thread.agentSnapshot, { title: "Coder", tools: ["Read"] });
  assert.deepEqual(store.getThread(thread.id), thread);
  // The full row, but of the agent only its name: the page needs no more.
  const payload = JSON.parse((db.prepare("SELECT payload_json FROM events WHERE type = 'thread.upserted'").get() as { payload_json: string }).payload_json);
  const page = { ...thread, agentSnapshot: { title: "Coder" } };
  assert.deepEqual(payload, page);
  assert.deepEqual(seen[1]!.payload, page);
  assert.deepEqual(store.getShellSnapshot().threads, [page]);
  assert.deepEqual(store.openSnapshot(thread.id)!.thread, page);
  // One from before has all of it stored.
  db.prepare("UPDATE events SET payload_json = ? WHERE type = 'thread.upserted'").run(JSON.stringify(thread));
  assert.deepEqual(store.shellEventsSince(0)[1]!.payload, page);
  assert.deepEqual(store.eventsSince(thread.id, 0)[0]!.payload, page);
});

test("list, rename, archive and unarchive threads", () => {
  const { store, seen } = newStore();
  const a = seedThread(store, { title: "A" });
  const b = seedThread(store, { projectId: a.projectId, title: "B" });
  assert.deepEqual(store.listThreads({ projectId: a.projectId }).map((t) => t.title).sort(), ["A", "B"]);

  const renamed = store.renameThread(a.id, "  Fix login  ");
  assert.equal(renamed.title, "Fix login");
  assert.equal(store.listThreads({ projectId: a.projectId })[0]!.id, a.id, "renamed thread is newest");

  store.setThreadArchived(b.id, true);
  assert.deepEqual(store.listThreads({ projectId: a.projectId }).map((t) => t.id), [a.id]);
  assert.equal(store.listThreads({ projectId: a.projectId, includeArchived: true }).length, 2);
  const back = store.setThreadArchived(b.id, false);
  assert.equal(back.archivedAt, null);

  const last = seen.at(-1)!;
  assert.equal(last.type, "thread.upserted");
  assert.equal(last.type === "thread.upserted" && last.payload.archivedAt, null);
});

test("list and rename projects", () => {
  const { store } = newStore();
  const p = store.createProject({ title: "zeta", rootPath: "/r/z" });
  store.createProject({ title: "Alpha", rootPath: "/r/a" });
  assert.deepEqual(store.listProjects().map((x) => x.title), ["Alpha", "zeta"]);
  assert.equal(store.renameProject(p.id, "Zeta").title, "Zeta");
});

test("plain errors: same folder twice, unknown project, unknown thread, empty names", () => {
  const { store, seen } = newStore();
  store.createProject({ title: "Shop", rootPath: "/repos/shop" });
  const before = seen.length;

  const isApp = (code: string) => (err: unknown) => err instanceof AppError && err.code === code;
  assert.throws(() => store.createProject({ title: "Again", rootPath: "/repos/shop" }), isApp("conflict"));
  assert.throws(
    () => store.createThread({ projectId: "nope", model: "m", runtimeMode: "full-access", workspaceKind: "new" }),
    isApp("not_found"),
  );
  assert.throws(() => store.renameThread("nope", "x"), isApp("not_found"));
  assert.throws(() => store.createProject({ title: " ", rootPath: "/x" }), isApp("bad_request"));
  assert.equal(seen.length, before, "failed writes emit nothing");
});

test("a settled chat keeps its place in time; putting it back or writing to it brings it up", () => {
  const { store } = newStore();
  const chat = seedThread(store);
  assert.equal(chat.settledAt, null);
  const settled = store.setThreadSettled(chat.id, true);
  assert.ok(settled.settledAt);
  assert.equal(settled.updatedAt, chat.updatedAt);
  assert.equal(store.setThreadSettled(chat.id, false).settledAt, null);
  store.setThreadSettled(chat.id, true);
  store.sendMessage({ commandId: "again", threadId: chat.id, text: "hi", status: "queued" });
  assert.equal(store.getThread(chat.id)?.settledAt, null);
  assert.throws(() => store.setThreadSettled("no-such-chat", true));
});
