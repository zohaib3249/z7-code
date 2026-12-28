import { test } from "node:test";
import assert from "node:assert/strict";
import { until } from "../../../backend/src/test/fakeClaude.ts";
import { seedThread } from "../../../backend/src/test/fixtures.ts";
import { startTestServer } from "../../../backend/src/test/wsHarness.ts";
import type { Project, ServerMsg, Thread } from "../../../shared/protocol.ts";
import { ShellStore } from "./shellStore.ts";
import { WsClient, type SubHandler } from "./socket.ts";

type SubFrame = Extract<ServerMsg, { sub: string }>;
const S = { sub: "s" };
const project = (id: string, deletedAt: string | null = null) => ({ id, title: id, deletedAt }) as Project;
const thread = (id: string, runState: Thread["runState"] = "idle") => ({ id, projectId: "p", title: id, runState }) as Thread;
const snapshot = (seq: number, projects: Project[] = [], threads: Thread[] = []): SubFrame => ({ t: "snapshot", ...S, seq, data: { projects, threads } });
const chat = (seq: number, t: Thread, type: "thread.upserted" | "thread.deleted" = "thread.upserted"): SubFrame => ({ t: "event", ...S, seq, event: { seq, type, threadId: t.id, payload: t } });
const repo = (seq: number, p: Project): SubFrame => ({ t: "event", ...S, seq, event: { seq, type: "project.upserted", projectId: p.id, payload: p } });
const synced = (seq: number): SubFrame => ({ t: "synced", ...S, seq });

function setup() {
  let handler!: SubHandler;
  const log = { starts: 0, closed: false };
  const begin = () => {
    log.starts += 1;
    handler.onStart("b1");
  };
  const store = new ShellStore({ subscribe: (_, h) => ((handler = h), { restart: begin, close: () => (log.closed = true) }) });
  let changes = 0;
  store.onChange(() => changes++);
  begin();
  changes = 0;
  return {
    store,
    log,
    begin,
    cursor: () => handler.cursor("b1"),
    get: (...frames: SubFrame[]) => frames.forEach((f) => handler.onFrame(f)),
    shown: () => [store.getState().data?.projects.map((p) => p.id), store.getState().data?.threads.map((t) => `${t.id} ${t.runState}`)],
    changes: () => changes,
  };
}

test("catch-up shows as one change, only when complete", () => {
  const s = setup();
  s.get(snapshot(5, [project("p")], [thread("a")]), chat(6, thread("a", "running")));
  assert.deepEqual([s.store.getState().status, s.store.getState().data, s.cursor(), s.changes()], ["loading", null, undefined, 0]);
  s.get(synced(6));
  assert.deepEqual([s.store.getState().status, s.shown(), s.cursor(), s.changes()], ["live", [["p"], ["a running"]], 6, 1]);
});

test("live: rows are added, changed and removed; other events only move the cursor", () => {
  const s = setup();
  s.get(snapshot(1, [project("p"), project("old")], [thread("a"), thread("b")]), synced(1));
  s.get(repo(2, project("new")), repo(3, project("old", "today")), chat(4, thread("c")), chat(5, thread("a", "waiting")), chat(6, thread("b"), "thread.deleted"));
  assert.deepEqual(s.shown(), [["p", "new"], ["a waiting", "c idle"]]);
  s.get({ t: "event", ...S, seq: 7, event: { seq: 7, type: "new.thing", payload: {} } as never });
  assert.deepEqual([s.cursor(), s.shown()[1]], [7, ["a waiting", "c idle"]]);
});

test("an event that is already in is skipped", () => {
  const s = setup();
  s.get(snapshot(5, [], [thread("a", "running")]), chat(4, thread("a", "failed")), synced(5), chat(5, thread("a", "failed")));
  assert.deepEqual(s.shown()[1], ["a running"]);
});

test("reconnect: the old list stays until what was missed is complete; a broken-off catch-up is thrown away", () => {
  const s = setup();
  s.get(snapshot(1, [], [thread("a")]), synced(1));
  s.begin();
  s.get(chat(2, thread("half")));
  s.begin();
  assert.deepEqual([s.store.getState().status, s.shown()[1], s.cursor()], ["syncing", ["a idle"], 1]);
  s.get(chat(2, thread("b")), synced(9));
  assert.deepEqual([s.store.getState().status, s.shown()[1], s.cursor()], ["live", ["a idle", "b idle"], 9]);
});

test("cut off for being slow: catch up again; a failed load keeps its message; close ends it", () => {
  const s = setup();
  s.get(snapshot(1), synced(1), { t: "sub-end", ...S, reason: "overflow" });
  assert.deepEqual([s.log.starts, s.store.getState().status], [2, "syncing"]);
  s.get({ t: "sub-end", ...S, reason: "error", message: "Reload." });
  assert.deepEqual([s.store.getState().status, s.store.getState().message], ["error", "Reload."]);
  s.store.close();
  assert.equal(s.log.closed, true);
});

test("real server: what changed while it was away shows after the reconnect", async () => {
  const s = await startTestServer();
  const client = new WsClient({ url: `ws://127.0.0.1:${s.server.port}/ws`, onWake: () => () => {} });
  let second: Awaited<ReturnType<typeof s.start>> | undefined;
  try {
    const first = seedThread(s.store, { title: "one" });
    const store = new ShellStore(client);
    const titles = () => store.getState().data?.threads.map((t) => t.title).sort().join();
    await until(() => titles() === "one", "the first list");
    await s.server.close();
    await until(() => client.status === "reconnecting", "the loss to show");
    s.store.renameThread(first.id, "uno");
    seedThread(s.store, { projectId: first.projectId, title: "two" });
    second = await s.start(s.server.port);
    await until(() => titles() === "two,uno", "the missed changes");
    assert.equal(store.getState().data!.projects.length, 1);
  } finally {
    client.close();
    await second?.close();
    await s.runs.shutdown();
  }
});
