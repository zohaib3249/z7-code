// The page's client against the real server, with a hand-driven Claude.
import { test } from "node:test";
import assert from "node:assert/strict";
import { until } from "../../../backend/src/test/fakeClaude.ts";
import { startRunServer } from "../../../backend/src/test/wsHarness.ts";
import { WsClient, type SocketLike } from "./socket.ts";
import { ThreadStore } from "./threadStore.ts";

const onWake = () => () => {};
const texts = (store: ThreadStore) => store.getState().data?.items.map((i) => i.text);
const shows = (store: ThreadStore, want: string[]) => until(() => JSON.stringify(texts(store)) === JSON.stringify(want), `${JSON.stringify(want)}, have ${JSON.stringify(texts(store))}`, 3000);

test("the server restarts mid-answer of the page: it reconnects by itself, no text lost or doubled", async () => {
  const s = await startRunServer();
  const client = new WsClient({ url: `ws://127.0.0.1:${s.server.port}/ws`, onWake });
  let second: Awaited<ReturnType<typeof s.start>> | undefined;
  try {
    const store = new ThreadStore(client, s.threadId);
    assert.equal((await client.request("thread.send", { commandId: "k", threadId: s.threadId, text: "hi" })).kind, "started");
    const claude = await s.provider.answering("hi");
    claude.say("Hel");
    await shows(store, ["hi", "Hel"]);

    await s.server.close(); // only the network side; the run lives on
    await until(() => client.status === "reconnecting", "the loss to show");
    claude.say("lo wor");
    const waiting = client.request("thread.send", { commandId: "k2", threadId: s.threadId, text: "more" });
    second = await s.start(s.server.port);
    await shows(store, ["hi", "Hello wor", "more"]);
    assert.equal((await waiting).kind, "queued");
    claude.say("ld");
    await shows(store, ["hi", "Hello world", "more"]);
    claude.complete("Hello world");
    (await s.provider.answering("more")).complete("Yes", "m2");
    await shows(store, ["hi", "Hello world", "more", "Yes"]);
    await until(() => store.getState().data!.runs.every((r) => r.status === "completed"), "both runs to end");
  } finally {
    client.close();
    await second?.close();
    await s.close();
  }
});

test("the reply to a send is lost with the connection: it is sent again and still makes one run", async () => {
  const s = await startRunServer();
  let cut = true;
  const client = new WsClient({
    url: `ws://127.0.0.1:${s.server.port}/ws`,
    onWake,
    createSocket: (url) => {
      const ws = new WebSocket(url);
      const wrap: SocketLike = { onmessage: null, onclose: null, onerror: null, send: (d) => ws.send(d), close: () => ws.close() };
      ws.onmessage = (e) => {
        if (cut && (JSON.parse(String(e.data)) as { t: string }).t === "res") {
          cut = false;
          ws.close();
          return;
        }
        wrap.onmessage?.({ data: e.data });
      };
      ws.onclose = (e) => wrap.onclose?.({ code: e.code });
      return wrap;
    },
  });
  try {
    const result = await client.request("thread.send", { commandId: "k", threadId: s.threadId, text: "hi" });
    assert.equal(cut, false);
    const { runs } = s.store.getSnapshot(s.threadId)!;
    assert.deepEqual([result, runs.length], [{ kind: "replayed", runId: runs[0]!.id }, 1]);
  } finally {
    client.close();
    await s.close();
  }
});
