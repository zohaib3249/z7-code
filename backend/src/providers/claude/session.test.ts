// The real Agent SDK and real child processes, with a fake Claude Code executable (test/fakeClaudeCli.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ask, FAKE_CLAUDE, isAlive, reply, sessionOptions, until } from "../../test/fakeClaude.ts";
import type { ProviderEvent } from "../types.ts";
import { ProviderStartError } from "../errors.ts";
import { ClaudeProvider } from "./provider.ts";
import { ClaudeSession, type ClaudeSessionDeps } from "./session.ts";

const deps = (patch: Partial<ClaudeSessionDeps> = {}, env: Record<string, string> = {}): ClaudeSessionDeps => ({
  env: { ...process.env, ...env },
  managedMcp: false,
  executable: FAKE_CLAUDE,
  ...patch,
});
/** Wait until it is gone; if it isn't, fail and don't leave it behind. */
async function goneOrKill(pid: number): Promise<void> {
  try {
    await until(() => !isAlive(pid), `process ${pid} to be gone`, 2000);
  } finally {
    if (isAlive(pid)) process.kill(pid, "SIGKILL");
  }
}
const startFailure = (kind: string) => (e: unknown) => e instanceof ProviderStartError && e.failure.kind === kind && e.failure.message.length > 0;

test("two messages run as two turns in one process", async () => {
  const pids: number[] = [];
  const s = await ClaudeSession.open(sessionOptions(), deps({ onSpawn: (pid) => pids.push(pid) }));
  try {
    const first = JSON.parse(await reply(s, "info"));
    const second = JSON.parse(await reply(s, "info"));
    assert.deepEqual([first.pid, first.turns], [s.pid, 1]);
    assert.deepEqual([second.pid, second.turns], [s.pid, 2]);
    assert.deepEqual(pids, [s.pid]);
    assert.equal(isAlive(s.pid!), true, "the process waits for the next message");
  } finally {
    await s.close();
  }
});

test("turn.done carries the id we sent; the result of a turn Claude started itself does not end ours", async () => {
  const s = await ClaudeSession.open(sessionOptions(), deps());
  try {
    const order: string[] = [];
    s.on("event", (e) => {
      if (e.type === "message.done") order.push(e.text);
      if (e.type === "turn.done") order.push(`done ${e.turnId}`);
    });
    const turnId = crypto.randomUUID();
    s.send({ turnId, text: "stray" });
    await until(() => order.includes(`done ${turnId}`), "the end");
    assert.deepEqual(order, ["mine", `done ${turnId}`]);
  } finally {
    await s.close();
  }
});

test("a failure of the whole session names no message: the turn fails with its reason when the process ends", async () => {
  const s = await ClaudeSession.open(sessionOptions(), deps());
  try {
    const done = (await ask(s, "fatal")).at(-1)!;
    assert.ok(done.type === "turn.done" && done.failure?.kind === "conversation_not_found");
  } finally {
    await s.close();
  }
});

test("a second send while a turn runs is a bug and throws", async () => {
  const s = await ClaudeSession.open(sessionOptions(), deps());
  try {
    s.send({ turnId: crypto.randomUUID(), text: "hang" });
    assert.throws(() => s.send({ turnId: crypto.randomUUID(), text: "x" }), /already running/);
  } finally {
    await s.close();
  }
});

test("close: process and everything it started are gone when it resolves; no turn.done is made up", async () => {
  const s = await ClaudeSession.open(sessionOptions(), deps());
  const events: ProviderEvent[] = [];
  let exits = 0;
  s.on("exit", () => (exits += 1));
  s.on("event", (e) => events.push(e));
  const grandchild = Number(await reply(s, "grandchild"));
  assert.equal(isAlive(grandchild), true);
  events.length = 0;
  s.send({ turnId: crypto.randomUUID(), text: "hang" });
  const pid = s.pid!;
  await s.close();
  await s.close();
  assert.equal(isAlive(pid), false);
  await goneOrKill(grandchild);
  assert.equal(events.some((e) => e.type === "turn.done"), false);
  assert.equal(exits, 1);
  assert.throws(() => s.send({ turnId: crypto.randomUUID(), text: "x" }), /ended/);
});

test("a kill reaches a command that runs in its own process group", async () => {
  const s = await ClaudeSession.open(sessionOptions(), deps({ killAfterMs: 100 }, { FAKE_CLAUDE_BOOT: "ignore-eof" }));
  const command = Number(await reply(s, "grandchild"));
  await s.close();
  assert.equal(isAlive(s.pid!), false);
  await goneOrKill(command);
});

test("close kills a process that ignores the polite request", async () => {
  const s = await ClaudeSession.open(sessionOptions(), deps({ killAfterMs: 100 }, { FAKE_CLAUDE_BOOT: "ignore-eof" }));
  const pid = s.pid!;
  const started = Date.now();
  await s.close();
  assert.equal(isAlive(pid), false);
  assert.ok(Date.now() - started < 1500, "our own limit applies, not the SDK's longer one");
});

test("close lets Claude save the conversation first", async () => {
  const dir = mkdtempSync(join(tmpdir(), "z7-test-"));
  try {
    const file = join(dir, "saved");
    const s = await ClaudeSession.open(sessionOptions(), deps({}, { FAKE_CLAUDE_SAVE: file }));
    await ask(s, "hello");
    await s.close();
    assert.equal(existsSync(file), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("process dies mid-answer → the turn fails with a plain message, then exit", async () => {
  const s = await ClaudeSession.open(sessionOptions(), deps());
  const order: string[] = [];
  s.on("exit", () => order.push("exit"));
  s.on("event", (e) => order.push(e.type));
  const events = await ask(s, "die");
  const done = events.at(-1)!;
  assert.ok(done.type === "turn.done" && done.status === "failed");
  assert.equal(done.failure?.kind, "provider_error");
  assert.doesNotMatch(done.failure!.message, /exit|code|process/i);
  await until(() => order.includes("exit"), "exit");
  assert.ok(order.indexOf("turn.done") < order.indexOf("exit"));
});

test("start-up failures reject open with a kind and leave no process", async () => {
  const pids: number[] = [];
  const onSpawn = (pid: number) => pids.push(pid);
  await assert.rejects(ClaudeSession.open(sessionOptions(), deps({ onSpawn }, { FAKE_CLAUDE_BOOT: "die" })), startFailure("startup"));
  await assert.rejects(ClaudeSession.open(sessionOptions({ resume: true }), deps({ onSpawn }, { FAKE_CLAUDE_BOOT: "not-found" })), startFailure("conversation_not_found"));
  await assert.rejects(ClaudeSession.open(sessionOptions(), deps({ onSpawn, bootTimeoutMs: 100 }, { FAKE_CLAUDE_BOOT: "hang" })), startFailure("startup"));
  assert.equal(pids.length, 3);
  for (const pid of pids) assert.equal(isAlive(pid), false);
  await assert.rejects(ClaudeSession.open(sessionOptions(), deps({ executable: "/nope/claude" })), startFailure("startup"));
});

test("a tool that needs permission waits for the user, through the real SDK callback", async () => {
  const s = await ClaudeSession.open(sessionOptions(), deps());
  try {
    for (const [allow, behavior] of [[true, "allow"], [false, "deny"]] as const) {
      const asked: ProviderEvent[] = [];
      const on = (e: ProviderEvent) => {
        if (e.type !== "approval.requested") return;
        asked.push(e);
        setTimeout(() => assert.equal(s.answer(e.requestId, allow), true), 20);
      };
      s.on("event", on);
      const got = JSON.parse(await reply(s, "tool"));
      s.off("event", on);
      assert.equal(got.behavior, behavior);
      assert.deepEqual(asked, [{ type: "approval.requested", requestId: "toolu_1", tool: "Bash", input: { command: "touch x" }, blockedPath: null, cwd: sessionOptions().cwd, helper: null }]);
      assert.equal(s.answer("toolu_1", true), false, "answered once");
    }
  } finally {
    await s.close();
  }
});

test("interrupt closes open requests and ends the turn; the process answers the next message", async () => {
  const s = await ClaudeSession.open(sessionOptions(), deps());
  try {
    const seen: string[] = [];
    s.on("event", (e) => {
      seen.push(e.type);
      if (e.type === "approval.requested") void s.interrupt();
    });
    await ask(s, "tool");
    assert.ok(seen.includes("approval.closed"));
    assert.equal(JSON.parse(await reply(s, "info")).pid, s.pid);
  } finally {
    await s.close();
  }
});

test("provider: Claude starts in the chat's folder with our session id, mode and env, not a parent session's", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "z7-test-")));
  const provider = new ClaudeProvider({ executable: FAKE_CLAUDE, env: { ...process.env, CLAUDECODE: "1", CLAUDE_CODE_ENTRYPOINT: "cli", ANTHROPIC_API_KEY: "test-key" } });
  const opts = sessionOptions({ mode: "auto-accept-edits", cwd: dir });
  const s = (await provider.openSession(opts)) as ClaudeSession;
  try {
    assert.deepEqual(JSON.parse(await reply(s, "env")), { parent: null, entry: "z7-code", key: "test-key", cwd: dir });
    const events = await ask(s, "hello");
    assert.deepEqual(events[0], { type: "session.ready", nativeSessionId: opts.nativeSessionId, model: "fake", permissionMode: "acceptEdits" });
    assert.equal(s.key, provider.sessionKey(opts));
  } finally {
    await s.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("calling off a start kills the process and rejects", async () => {
  const gone = new AbortController();
  let pid = 0;
  const opening = ClaudeSession.open(sessionOptions(), {
    env: { ...process.env, FAKE_CLAUDE_BOOT: "hang" },
    managedMcp: false,
    executable: FAKE_CLAUDE,
    signal: gone.signal,
    onSpawn: (p) => {
      pid = p;
      setTimeout(() => gone.abort(), 50);
    },
  });
  await assert.rejects(opening, ProviderStartError);
  assert.equal(isAlive(pid), false);
});

test("what is in its context, by what it is; and /compact makes it shorter", async () => {
  const o = sessionOptions();
  const instructions = `${"r".repeat(8_000)}\n\n# Skills\n${"s".repeat(4_000)}`;
  const s = await ClaudeSession.open({ ...o, skills: { ...o.skills, instructions } as NonNullable<typeof o.skills> }, deps());
  try {
    const said = (await s.context())!;
    assert.deepEqual([said.used, said.size, said.shortensAt, said.whole], [90_000, 1_000_000, 967_000, true]);
    const by = Object.fromEntries(said.parts.map((p) => [p.name, p.tokens]));
    assert.equal(by["Rules and instructions"], 2_001);
    assert.ok(by.Skills! > 2_000 && by["Claude Code’s own instructions"]! < 6_100);
    assert.deepEqual([by["Connected tools"], by["Your messages"], by["Steps and what they showed"]], [4_000, 6_000, 36_000]);
    assert.equal(said.parts.reduce((n, p) => n + p.tokens, 0), said.used);

    const notices: string[] = [];
    s.on("event", (e) => e.type === "notice" && notices.push(e.text));
    await reply(s, "/compact");
    assert.match(notices.at(-1)!, /^This chat is shorter now\. Claude goes on/);
    assert.equal((await s.context())!.used, 33_000);
  } finally {
    await s.close();
  }
  assert.equal(await s.context(), null);
});
