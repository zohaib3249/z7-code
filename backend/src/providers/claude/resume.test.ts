import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FAKE_CLAUDE, reply, sessionOptions } from "../../test/fakeClaude.ts";
import { tempHome } from "../../test/tempHome.ts";
import { ClaudeProvider } from "./provider.ts";
import { resumePoint, type StoredMessage } from "./resume.ts";
import type { ClaudeSession } from "./session.ts";

const user = (uuid: string, content: unknown, more = {}): StoredMessage => ({ type: "user", uuid, message: { role: "user", content }, ...more });
const claude = (uuid: string, text = "ok"): StoredMessage => ({ type: "assistant", uuid, message: { role: "assistant", content: [{ type: "text", text }] } });
const half = (uuid: string): StoredMessage => ({ type: "assistant", uuid, message: { role: "assistant", content: [{ type: "thinking", thinking: "", signature: "x" }] } });
const stopped = (uuid: string) => user(uuid, [{ type: "text", text: "[Request interrupted by user]" }]);
const stoppedInTool = (uuid: string) => user(uuid, "[Request interrupted by user for tool use]");
const refused = (uuid: string) => user(uuid, [{ type: "tool_result", is_error: true, content: "The user doesn't want to proceed with this tool use. The tool use was rejected." }]);

test("resumePoint: before the trailing interrupted rows, else the end", () => {
  const cases: [string, StoredMessage[], string | undefined][] = [
    ["empty history", [], undefined],
    ["a finished answer", [user("u1", "hi"), claude("a1")], undefined],
    ["an unanswered message", [user("u1", "hi")], undefined],
    ["stopped mid-answer", [user("u1", "hi"), claude("a1"), stopped("x")], "a1"],
    ["stopped twice", [user("u1", "hi"), claude("a1"), stopped("x"), stopped("y")], "a1"],
    ["stopped in a tool", [user("u1", "hi"), claude("a1"), refused("r"), stoppedInTool("x")], "a1"],
    ["a refused tool that did not stop the answer", [claude("a1"), refused("r")], undefined],
    ["a refused tool before a plain stop belongs to the history", [claude("a1"), refused("r"), stopped("x")], "r"],
    ["an old stop with an answer after it", [claude("a1"), stopped("x"), user("u2", "go"), claude("a2")], undefined],
    ["the user typed about it", [claude("a1"), user("u2", "why [Request interrupted by user]?")], undefined],
    ["a message sent during the answer can't be resumed at", [claude("a1"), user("q", "also", { isQueuedCommand: true }), stopped("x")], "a1"],
    ["stopped while it was still thinking", [user("u1", "hi"), claude("a1"), half("t"), stopped("x")], "a1"],
    ["the same after a tool", [claude("a1"), user("r1", [{ type: "tool_result", content: "42" }]), half("t"), stopped("x")], "r1"],
    ["a half thought without a stop is Claude Code's own matter", [claude("a1"), half("t")], undefined],
    ["nothing before the stop", [stopped("x")], undefined],
  ];
  for (const [name, messages, want] of cases) assert.equal(resumePoint(messages), want, name);
});

test("reopening a chat reads Claude's stored history and tells Claude where to go on", async () => {
  const home = tempHome();
  const before = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = home.dir; // never the real ~/.claude
  try {
    const cwd = realpathSync(home.dir);
    const id = randomUUID();
    const [q, a, x] = [randomUUID(), randomUUID(), randomUUID()];
    const row = (m: StoredMessage, parentUuid: string | null) => JSON.stringify({ ...m, parentUuid, sessionId: id, cwd, isSidechain: false, userType: "external", version: "2.1.321", timestamp: new Date().toISOString() });
    const folder = join(home.dir, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, `${id}.jsonl`), [row(user(q, "hi"), null), row(claude(a), q), row(stopped(x), a)].join("\n") + "\n");
    const provider = new ClaudeProvider({ executable: FAKE_CLAUDE });
    const info = async (resume: boolean) => {
      const s = await provider.openSession(sessionOptions({ cwd, nativeSessionId: id, resume }));
      try {
        return JSON.parse(await reply(s as ClaudeSession, "info")) as { resumed: string | null; resumeAt: string | null };
      } finally {
        await s.close();
      }
    };
    const resumed = await info(true);
    assert.deepEqual([resumed.resumed, resumed.resumeAt], [id, a]);
    assert.equal((await info(false)).resumeAt, null);
    const [tool, result, thought, end] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const call: StoredMessage = { type: "assistant", uuid: tool, message: { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "Bash", input: {} }] } };
    const file = join(folder, `${id}.jsonl`);
    writeFileSync(file, [row(user(q, "hi"), null), row(call, q), row(user(result, [{ type: "tool_result", tool_use_id: "t1", content: "42" }]), tool), row(half(thought), result), row(stopped(end), thought)].join("\n") + "\n");
    assert.equal((await info(true)).resumeAt, result);
    process.env.FAKE_CLAUDE_NO_POINT = result;
    assert.equal((await info(true)).resumeAt, null);
  } finally {
    if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = before;
    delete process.env.FAKE_CLAUDE_NO_POINT;
    home.cleanup();
  }
});
