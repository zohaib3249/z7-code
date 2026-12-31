import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../db.ts";
import { createChatBus } from "./bus.ts";
import { ChatStore } from "./store.ts";
import type { ChatEvent, Project } from "./types.ts";

function setup() {
  const db = openDb(":memory:");
  const bus = createChatBus();
  const store = new ChatStore(db, bus);
  const seen: ChatEvent[] = [];
  bus.on("event", (e) => seen.push(e));
  return { db, bus, store, seen };
}

function insertProjectRow(db: ReturnType<typeof openDb>, id: string): Project {
  const now = new Date().toISOString();
  db.prepare("INSERT INTO projects (id, title, root_path, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").run(id, id, `/tmp/${id}`, now, now);
  return { id, title: id, rootPath: `/tmp/${id}`, defaultModel: null, settingsUse: null, settingsHash: null,
    setupFrom: null, createdAt: now, updatedAt: now, deletedAt: null };
}

const count = (db: ReturnType<typeof openDb>, table: string) =>
  (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

test("tx: a thrown error leaves no row, no event, and emits nothing", () => {
  const { db, store, seen } = setup();
  assert.throws(
    () =>
      store.tx(() => {
        insertProjectRow(db, "p1");
        throw new Error("boom");
      }),
    /boom/,
  );
  assert.equal(count(db, "projects"), 0);
  assert.equal(count(db, "events"), 0);
  assert.equal(seen.length, 0);
  assert.equal(db.isTransaction, false);
});

test("tx: an error while writing events also rolls back the state rows", () => {
  const { db, store, seen } = setup();
  assert.throws(() =>
    store.tx(() => {
      const p = insertProjectRow(db, "p1");
      // payload without an id makes the events insert fail (entity_id NOT NULL)
      return { result: p, events: [{ type: "project.upserted", projectId: p.id, payload: { ...p, id: undefined as unknown as string } }] };
    }),
  );
  assert.equal(count(db, "projects"), 0);
  assert.equal(count(db, "events"), 0);
  assert.equal(seen.length, 0);
});

test("tx: rows + events commit, then emit in seq order with committed data visible", () => {
  const { db, bus, store, seen } = setup();
  let visibleDuringEmit = -1;
  let inTxDuringEmit = true;
  bus.on("event", () => {
    visibleDuringEmit = count(db, "projects");
    inTxDuringEmit = db.isTransaction;
  });
  const result = store.tx(
    () => {
      const a = insertProjectRow(db, "a");
      const b = insertProjectRow(db, "b");
      return {
        result: "ok",
        events: [
          { type: "project.upserted", projectId: a.id, payload: a },
          { type: "project.upserted", projectId: b.id, payload: b },
        ],
      };
    },
    "cmd-1",
  );
  assert.equal(result, "ok");
  assert.deepEqual(seen.map((e) => e.type === "project.upserted" && e.payload.id), ["a", "b"]);
  assert.ok(seen[1]!.seq > seen[0]!.seq);
  assert.equal(visibleDuringEmit, 2);
  assert.equal(inTxDuringEmit, false);
  const rows = db.prepare("SELECT seq, project_id, entity_id, command_id FROM events ORDER BY seq").all();
  assert.deepEqual(rows.map((r) => ({ ...r })), [
    { seq: seen[0]!.seq, project_id: "a", entity_id: "a", command_id: "cmd-1" },
    { seq: seen[1]!.seq, project_id: "b", entity_id: "b", command_id: "cmd-1" },
  ]);
});

test("tx: a throwing listener does not stop other listeners or fail the committed write", () => {
  const { db, bus, store, seen } = setup();
  const orig = console.error;
  console.error = () => {};
  try {
    bus.prependListener("event", () => {
      throw new Error("listener bug");
    });
    store.tx(() => {
      const p = insertProjectRow(db, "p");
      return { result: p, events: [{ type: "project.upserted", projectId: p.id, payload: p }] };
    });
  } finally {
    console.error = orig;
  }
  assert.equal(seen.length, 1);
  assert.equal(count(db, "projects"), 1);
});

test("tx: nesting is refused and leaves the outer transaction to roll back", () => {
  const { db, store } = setup();
  assert.throws(() => store.tx(() => ({ result: store.tx(() => ({ result: 1, events: [] })), events: [] })), /cannot be nested/);
  assert.equal(db.isTransaction, false);
});
