// LIVE: three short real Claude calls on this computer's login. Run by hand: pnpm -C frontend live:e2e
// Page client → real server → real Claude. The connection drops mid-answer and comes back; then Claude
// must remember, first in the same process, then in a new one.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { ClaudeProvider } from "../../backend/src/providers/claude/provider.ts";
import { RunManager } from "../../backend/src/runs/RunManager.ts";
import { startServer } from "../../backend/src/server.ts";
import { createTeam } from "../../backend/src/team.ts";
import { createWork } from "../../backend/src/workspace/work.ts";
import { until } from "../../backend/src/test/fakeClaude.ts";
import { newStore, seedThread } from "../../backend/src/test/fixtures.ts";
import { liveRepo } from "../../backend/src/test/liveRepo.ts";
import type { MethodParams } from "../../shared/protocol.ts";
import { WsClient, type SocketLike } from "../src/rpc/socket.ts";
import { ThreadStore } from "../src/rpc/threadStore.ts";

const COUNT = 200;
const WAIT_MS = 120_000;
const repo = liveRepo();
const { db, bus, store, stream } = newStore();
const team = createTeam({ db, store, dataDir: repo.dir });
const work = createWork({ db, store, team, dataDir: repo.dir, ghPath: "/nope/gh" });
const newManager = () => new RunManager({ db, store, stream, provider: new ClaudeProvider() });
let runs = newManager();
let server = await startServer({ db, bus, store, stream, runs, team, work }, { port: 0 });
const threadId = seedThread(store, { worktreePath: repo.dir, model: process.env.Z7_LIVE_MODEL ?? "haiku", runtimeMode: "approval-required" }).id;

let raw: WebSocket | undefined;
let offline = false;
const connect = () =>
  new WsClient({
    url: `ws://127.0.0.1:${server.port}/ws`,
    onWake: () => () => {},
    createSocket: (url) => {
      const ws = new WebSocket(offline ? "ws://127.0.0.1:1/" : url);
      raw = ws;
      return ws as unknown as SocketLike;
    },
  });
const answer = (s: ThreadStore, runId: string) => s.getState().data?.items.filter((i) => i.runId === runId && i.type === "assistant_message").map((i) => i.text ?? "").join("") ?? "";
const ended = async (s: ThreadStore, runId: string) => {
  await until(() => !!s.getState().data?.runs.find((r) => r.id === runId)?.completedAt, "Claude to finish", WAIT_MS);
  const run = s.getState().data!.runs.find((r) => r.id === runId)!;
  assert.equal(run.status, "completed", run.errorText ?? "");
};
const childProcesses = () => {
  try {
    return execFileSync("pgrep", ["-P", String(process.pid)], { encoding: "utf8" }).trim().split("\n").filter(Boolean);
  } catch {
    return []; // pgrep found none
  }
};

const clients: WsClient[] = [];
const page = () => {
  const client = connect();
  clients.push(client);
  return { client, chat: new ThreadStore(client, threadId) };
};
const send = async ({ client }: ReturnType<typeof page>, params: MethodParams<"thread.send">) => {
  const sent = await client.request("thread.send", params);
  assert.ok("runId" in sent, "nothing was asked, so this is a new message");
  return sent;
};
try {
  const a = page();
  const first = await send(a, {
    commandId: crypto.randomUUID(),
    threadId,
    text: `Remember the code word "maple". Then write the numbers 1 to ${COUNT}, separated by single spaces, all of them, nothing else. Use no tools.`,
  });
  await until(() => answer(a.chat, first.runId).length > 20, "the first words", WAIT_MS);

  // Everything the page shows from here on; and what Claude really sent, taken at the source.
  const shown: string[] = [];
  a.chat.onChange(() => shown.push(answer(a.chat, first.runId)));
  let missed = 0;
  bus.on("delta", (d) => {
    if (offline) missed += d.text.length;
  });
  offline = true;
  raw!.close();
  await until(() => a.client.status === "reconnecting", "the drop");
  const before = answer(a.chat, first.runId);
  await until(() => missed > 40, "Claude to go on without the page", 20_000);
  offline = false;
  await until(() => a.client.status === "open" && a.chat.getState().status === "live", "the reconnect", 20_000);
  const back = answer(a.chat, first.runId);
  const midAnswer = store.getRun(first.runId)!.status === "running";
  const b = page(); // a new tab, opened during or after the answer
  await ended(a.chat, first.runId);
  await ended(b.chat, first.runId);

  const final = store.getSnapshot(threadId)!.items.filter((i) => i.type === "assistant_message").map((i) => i.text).join("");
  assert.equal(answer(a.chat, first.runId), final);
  assert.equal(answer(b.chat, first.runId), final);
  for (const text of shown) assert.ok(final.startsWith(text), `the page showed text that is not in the answer: …${text.slice(-60)}`);
  assert.deepEqual([...final.matchAll(/\d+/g)].map((m) => Number(m[0])), Array.from({ length: COUNT }, (_, i) => i + 1), "each number once, in order");
  assert.ok(back.length > before.length, "the reconnect brought what was missed");
  console.log("1. dropped mid-answer:", { shownAtDrop: before.length, writtenWhileAway: missed, shownAfterReconnect: back.length, stillAnsweringThen: midAnswer, final: final.length });

  const second = await send(a, { commandId: crypto.randomUUID(), threadId, text: "What was the code word? Answer with that word only." });
  await ended(a.chat, second.runId);
  assert.match(answer(a.chat, second.runId), /maple/i);
  console.log("2. same process remembers:", answer(a.chat, second.runId));

  // The whole back end goes away and comes back: Claude's process is new and has to resume.
  await server.close();
  await runs.shutdown();
  assert.deepEqual(childProcesses(), [], "Claude's process is gone");
  runs = newManager();
  server = await startServer({ db, bus, store, stream, runs, team, work }, { port: server.port });
  const third = await send(a, { commandId: crypto.randomUUID(), threadId, text: "Once more: the code word? That word only." });
  await ended(a.chat, third.runId);
  assert.match(answer(a.chat, third.runId), /maple/i);
  console.log("3. new process remembers:", answer(a.chat, third.runId));
} finally {
  for (const c of clients) c.close();
  await server.close();
  await runs.shutdown();
  repo.cleanup();
  console.log("Claude processes left:", childProcesses().length);
}
