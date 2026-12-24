import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROTOCOL_VERSION } from "../../../shared/protocol.ts";
import { ticketFolderOf } from "../jira/tickets.ts";
import { until } from "../test/fakeClaude.ts";
import { startRunServer, TestClient } from "../test/wsHarness.ts";

async function setup() {
  const s = await startRunServer();
  const c = await TestClient.open(`ws://127.0.0.1:${s.server.port}/ws?v=${PROTOCOL_VERSION}`);
  let n = 0;
  const ask = async (method: string, params: unknown) => {
    const id = `q${++n}`;
    c.send({ t: "req", id, method, params } as never);
    const m = (await c.waitFor((f) => "id" in f && f.id === id)) as { t: string; result?: unknown; error?: { code: string; message: string } };
    return m;
  };
  return { ...s, ask, close: async () => { c.close(); await s.close(); } };
}

test("rename: spaces are tidied, an empty or very long name is refused", async (t) => {
  const s = await setup();
  t.after(s.close);
  await s.ask("thread.rename", { threadId: s.threadId, title: "  Fix \n the   cart " });
  assert.equal(s.store.getThread(s.threadId)!.title, "Fix the cart");
  for (const title of [" ", "x".repeat(201)]) assert.ok((await s.ask("thread.rename", { threadId: s.threadId, title })).error, title);
  assert.equal(s.store.getThread(s.threadId)!.title, "Fix the cart");
});

for (const [name, method, params] of [["archive", "thread.archive", { archived: true }], ["delete", "thread.delete", {}]] as const) {
  test(`${name} while Claude works: it is stopped first, the waiting message is not sent, twice is fine`, async (t) => {
    const s = await setup();
    t.after(s.close);
    const { threadId } = s;
    const ticketFiles = ticketFolderOf(join(tmpdir(), "z7-no-data"), threadId);
    mkdirSync(ticketFiles, { recursive: true });
    t.after(() => rmSync(ticketFiles, { recursive: true, force: true }));
    await s.ask("thread.send", { commandId: "a", threadId, text: "one" });
    await until(() => s.provider.sessions.length === 1, "the first answer");
    await s.ask("thread.send", { commandId: "b", threadId, text: "two" });
    const [first, second] = await Promise.all([s.ask(method, { threadId, ...params }), s.ask(method, { threadId, ...params })]);
    assert.deepEqual([first.error, second.error], [undefined, undefined]);
    assert.deepEqual(s.db.prepare("SELECT status FROM runs ORDER BY ordinal").all().map((r) => r.status), ["interrupted", "cancelled"]);
    assert.equal(s.provider.sessions[0]!.closed, true);
    assert.equal(existsSync(ticketFiles), name === "archive", "the files of its ticket go with the chat");
    const chat = s.store.getThread(threadId);
    assert.equal(name === "delete" ? chat : typeof chat!.archivedAt, name === "delete" ? null : "string");
    assert.ok((await s.ask("thread.send", { commandId: "c", threadId, text: "three" })).error);
    if (name === "archive") {
      await s.ask(method, { threadId, archived: false });
      assert.equal((await s.ask("thread.send", { commandId: "d", threadId, text: "four" })).error, undefined);
    }
  });
}
