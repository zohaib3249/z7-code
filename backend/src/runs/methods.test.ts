import { test } from "node:test";
import assert from "node:assert/strict";
import type { ServerMsg } from "../../../shared/protocol.ts";
import { startRunServer, TestClient } from "../test/wsHarness.ts";

test("thread.send over a socket: started, queued, replayed after a new connection; bad params in plain words", async () => {
  const s = await startRunServer();
  try {
    let n = 0;
    const call = async (c: TestClient, params: unknown) => {
      const id = `r${++n}`;
      c.send({ t: "req", id, method: "thread.send", params });
      return c.waitFor((m): m is Extract<ServerMsg, { t: "res" }> => m.t === "res" && m.id === id);
    };
    const a = await TestClient.open(s.url());
    const first = await call(a, { commandId: "k1", threadId: s.threadId, text: "one" });
    assert.ok(first.ok);
    const { runId } = first.result as { runId: string };
    assert.deepEqual(first.result, { kind: "started", runId });
    const second = await call(a, { commandId: "k2", threadId: s.threadId, text: "two" });
    assert.ok(second.ok && (second.result as { kind: string; position: number }).kind === "queued" && (second.result as { position: number }).position === 1);
    a.close();
    const b = await TestClient.open(s.url());
    const again = await call(b, { commandId: "k1", threadId: s.threadId, text: "one" });
    assert.deepEqual(again.ok && again.result, { kind: "replayed", runId });
    assert.equal(s.store.getSnapshot(s.threadId)!.runs.length, 2);

    for (const bad of [null, {}, { commandId: "", threadId: s.threadId, text: "x" }, { commandId: 1, threadId: s.threadId, text: "x" }, { commandId: "k", threadId: s.threadId }]) {
      const r = await call(b, bad);
      assert.ok(!r.ok && r.error.code === "bad_request" && /send it again/.test(r.error.message), JSON.stringify(bad));
    }
    const empty = await call(b, { commandId: "k3", threadId: s.threadId, text: " " });
    assert.ok(!empty.ok && /Type a message/.test(empty.error.message));
    b.close();
  } finally {
    await s.close();
  }
});
