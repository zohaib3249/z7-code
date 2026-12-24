// A run belongs to the server: closing the tab changes nothing for it.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { OpenThreadSnapshot, ServerMsg } from "../../../shared/protocol.ts";
import { until } from "../test/fakeClaude.ts";
import { startRunServer, TestClient } from "../test/wsHarness.ts";

type Frame<T extends ServerMsg["t"]> = Extract<ServerMsg, { t: T }>;
const is = <T extends ServerMsg["t"]>(t: T) => (m: ServerMsg): m is Frame<T> => m.t === t;

test("the only tab closes mid-answer: the answer goes on, a waiting message is answered too, and both ways back show it all", async () => {
  const s = await startRunServer();
  try {
    const tab = await TestClient.open(s.url());
    tab.send({ t: "sub", id: "a", topic: "thread", threadId: s.threadId });
    await tab.waitFor(is("synced"));
    const first = await s.runs.dispatch({ commandId: "c1", threadId: s.threadId, text: "one" });
    await s.runs.dispatch({ commandId: "c2", threadId: s.threadId, text: "two" });
    const claude = await s.provider.answering("one");
    claude.say("Hel");
    await tab.waitFor(is("delta"));
    const cursor = Math.max(...tab.frames.map((m) => ("seq" in m ? m.seq : 0)));
    tab.close();
    await tab.waitClosed();
    await until(() => s.bus.listenerCount("delta") === 0, "the server to notice", 2000);

    assert.equal(claude.closed, false);
    claude.say("lo wor");
    claude.complete("Hello world");
    (await s.provider.answering("two")).say("Sec", "m2");
    assert.equal(s.store.getRun(first.runId)!.status, "completed");

    const back = await TestClient.open(s.url());
    back.send({ t: "sub", id: "resume", topic: "thread", threadId: s.threadId, afterSeq: cursor });
    await back.waitFor(is("synced"));
    const items = back.frames.filter(is("event")).flatMap(({ event: e }) => (e.type === "item.upserted" ? [e.payload] : []));
    assert.equal(items.find((i) => i.nativeId === "m1:text:0")!.text, "Hello world");
    assert.ok(back.frames.filter(is("event")).some(({ event: e }) => e.type === "run.upserted" && e.payload.id === first.runId && e.payload.status === "completed"));
    assert.deepEqual(back.frames.filter(is("delta")).map((d) => [d.offset, d.chunk]), [[0, "Sec"]]);

    const other = await TestClient.open(s.url());
    other.send({ t: "sub", id: "fresh", topic: "thread", threadId: s.threadId });
    const snap = (await other.waitFor(is("snapshot"))).data as OpenThreadSnapshot;
    assert.deepEqual(snap.items.map((i) => i.text), ["one", "Hello world", "two", ""]);
    assert.deepEqual(snap.streaming.map((x) => x.text), ["Sec"]);
    back.close();
    other.close();
  } finally {
    await s.close();
  }
});
