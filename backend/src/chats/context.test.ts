// How much a chat has in view, and making it shorter, in the chat itself.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ContextSaid } from "../../../shared/context.ts";
import { RunManager } from "../runs/RunManager.ts";
import { until } from "../test/fakeClaude.ts";
import { FakeProvider, type FakeSession } from "../test/fakeProvider.ts";
import { newStore, seedThread } from "../test/fixtures.ts";
import { ChatContexts, knownWindows } from "./context.ts";

function setup(t: TestContext, model: string, { shortenAt = null as number | null } = {}) {
  const deps = newStore();
  const provider = new FakeProvider();
  const dir = mkdtempSync(join(tmpdir(), "z7-context-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const threadId = seedThread(deps.store, { worktreePath: dir, model }).id;
  let said: ContextSaid | null = null;
  const contexts: ChatContexts = new ChatContexts(deps.store, async () => said, () => shortenAt);
  const m = new RunManager({ db: deps.db, store: deps.store, stream: deps.stream, provider, retryMs: 5, answered: (id) => void contexts.keep(id), tooLong: (id) => contexts.isTooLong(id) });
  t.after(() => m.shutdown());
  let n = 0;
  const send = async (text: string) => (await m.dispatch({ commandId: `c${++n}`, threadId, text })).runId;
  const ended = (id: string) => until(() => deps.store.getRun(id)!.completedAt !== null, "the end", 2000);
  const gets = async (): Promise<FakeSession> => {
    await until(() => provider.sessions.some((s) => !s.closed && s.current), "a message", 2000);
    return provider.sessions.find((x) => !x.closed && x.current)!;
  };
  const notices = () => deps.store.getSnapshot(threadId, { window: false })!.items.filter((i) => i.type === "notice").map((i) => i.text!);
  return { ...deps, contexts, threadId, send, ended, gets, notices, provider, says: (s: ContextSaid) => (said = s) };
}

test("Claude: /compact goes to it bare, and what it says is kept", async (t) => {
  const s = setup(t, "opus");
  const empty = await s.send("/compact");
  await s.ended(empty);
  assert.match(s.notices().join(), /nothing to make shorter yet/);
  const a = await s.send("one");
  s.says({ used: 48_000, size: 1_000_000, shortensAt: 967_000, parts: [{ name: "Skills", tokens: 8_000 }, { name: "The chat", tokens: 40_000 }], whole: true });
  (await s.gets()).complete("1");
  await s.ended(a);
  await until(() => s.contexts.last(s.threadId)?.said === true, "what it said is kept", 2000);
  const { used, size, shortensAt, parts } = s.contexts.last(s.threadId)!;
  assert.deepEqual({ used, size, shortensAt, parts }, { used: 48_000, size: 1_000_000, shortensAt: 967_000, parts: [{ name: "The chat", tokens: 40_000 }, { name: "Skills", tokens: 8_000 }] });
  const b = await s.send("/compact");
  const got = await s.gets();
  assert.equal(got.current!.text, "/compact");
  got.end({ status: "completed" });
  await s.ended(b);
});

test("a program without a way of its own starts anew with a summary, by hand and by itself", async (t) => {
  const s = setup(t, "cursor:grok[context=256k]", { shortenAt: 100_000 });
  s.says({ used: null, size: 256_000, shortensAt: null, parts: [{ name: "Skills", tokens: 10 }], whole: false });
  const a = await s.send("the word is plum");
  (await s.gets()).complete("noted ".repeat(100));
  await s.ended(a);
  const now = (await s.contexts.of(s.threadId))!;
  assert.deepEqual([now.said, now.size, now.shortensAt, now.parts.map((p) => p.name)], [false, 256_000, 100_000, ["Answers", "Skills", "Your messages"]]);

  const b = await s.send("/compact");
  await s.ended(b);
  assert.equal(s.store.getRun(b)!.status, "completed");
  assert.match(s.notices().at(-1)!, /^This chat is shorter now\. Cursor goes on with a short summary/);
  assert.equal(s.contexts.last(s.threadId), null);
  const c = await s.send("which word?");
  const again = await s.gets();
  assert.match(again.current!.text, /earlier_conversation[^]*plum[^]*which word\?$/);
  assert.equal(again.opts.resume, false);
  s.says({ used: 120_000, size: 256_000, shortensAt: null, parts: [], whole: false });
  again.complete("plum");
  await s.ended(c);
  assert.equal(s.notices().length, 1, "it was there before, and that it got a summary was said");
  await until(() => (s.contexts.last(s.threadId)?.used ?? 0) === 120_000, "kept", 2000);

  const d = await s.send("and now?");
  const third = await s.gets();
  assert.match(third.current!.text, /earlier_conversation[^]*and now\?$/);
  third.complete("still plum");
  await s.ended(d);
  assert.match(s.notices().at(-1)!, /^The chat got long, so it was made shorter\./);
});

test("the app's own count is fitted to the number of the program, the rest is the program's; the window is remembered", async (t) => {
  const s = setup(t, "codex:big");
  s.says({ used: 20_000, size: 272_000, shortensAt: null, parts: [{ name: "Skills", tokens: 1_000 }], whole: false });
  const a = await s.send("x".repeat(400));
  (await s.gets()).complete("y".repeat(800));
  await s.ended(a);
  assert.deepEqual((await s.contexts.of(s.threadId))!.parts, [
    { name: "Codex’s own instructions, tools and the rest", tokens: 18_700 },
    { name: "Skills", tokens: 1_000 },
    { name: "Answers", tokens: 200 },
    { name: "Your messages", tokens: 100 },
  ]);
  assert.deepEqual([...knownWindows(s.store)], [["codex:big", 272_000]]);
  s.says({ used: 130, size: 272_000, shortensAt: null, parts: [{ name: "Skills", tokens: 1_000 }], whole: false });
  const small = (await s.contexts.of(s.threadId))!;
  assert.ok(Math.abs(small.parts.reduce((n, p) => n + p.tokens, 0) - 130) <= 2);
});
