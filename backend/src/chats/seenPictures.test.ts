import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { Hono } from "hono";
import { MessageMapper } from "../providers/claude/mapMessages.ts";
import { newStore, seedThread } from "../test/fixtures.ts";
import { Attachments, registerAttachmentRoutes } from "./attachments.ts";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

test("what a tool gave back: pictures, names of tools, links and files are all there for the page", () => {
  const mapper = new MessageMapper();
  mapper.startTurn("t");
  const content = [
    { type: "text", text: "Taken" },
    { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
    { type: "tool_reference", tool_name: "mcp__web__shot" },
    { type: "resource", resource: { uri: "file:///a", text: "inside" } },
    { type: "resource_link", name: "Plan", uri: "https://example.com/plan" },
  ];
  mapper.map({ type: "assistant", user_message_uuid: "t", parent_tool_use_id: null, message: { id: "m", model: "x", content: [{ type: "tool_use", id: "c1", name: "mcp__web__shot", input: {} }] } } as unknown as SDKMessage);
  const events = mapper.map({ type: "user", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "c1", content }] } } as unknown as SDKMessage);
  assert.deepEqual(events.filter((e) => e.type === "tool.done"), [{ type: "tool.done", toolUseId: "c1", output: "Taken\n[image]\nmcp__web__shot\ninside\nPlan\nhttps://example.com/plan", isError: false, pictures: [{ data: "AAAA" }] }]);
});

test("a picture is kept once per chat and served; one from before comes from the very file that step read, and nothing else does", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "z7-seen-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { db, store } = newStore();
  const attachments = new Attachments(db, dir);
  const { id: threadId } = seedThread(store);
  const app = new Hono();
  registerAttachmentRoutes(app, attachments, store);

  const kept = attachments.addSeen("a.png", PNG, threadId)!;
  assert.deepEqual(attachments.addSeen("a.png", PNG, threadId), kept);
  assert.equal(attachments.addSeen("a.txt", Buffer.from("words"), threadId), null);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM attachments").get() as { n: number }).n, 1);
  const got = await app.request(`/api/attachments/${kept.id}`);
  assert.deepEqual([got.status, got.headers.get("content-type"), Buffer.from(await got.arrayBuffer()).equals(PNG)], [200, "image/png", true]);

  const { run } = store.sendMessage({ commandId: "c", threadId, text: "hi", status: "starting" });
  writeFileSync(join(dir, "old.png"), PNG);
  writeFileSync(join(dir, "secret.png"), "not a picture");
  const step = async (tool: string, file: string, output: string) => {
    const id = `${tool}-${file}-${output.length}`;
    store.upsertItem({ id, threadId, runId: run.id, type: "tool_call", status: "completed", payload: { tool, input: { file_path: join(dir, file) }, output, truncated: false } });
    return (await app.request(`/api/step-picture/${encodeURIComponent(id)}`)).status;
  };
  assert.deepEqual([await step("Read", "old.png", "[image]"), await step("Read", "secret.png", "[image]"), await step("Read", "gone.png", "[image]"), await step("Write", "old.png", "[image]"), await step("Read", "old.png", "refused")], [200, 404, 404, 404, 404]);
  assert.equal((await app.request("/api/step-picture/none")).status, 404);
  attachments.removeOf(threadId);
  assert.equal((await app.request(`/api/attachments/${kept.id}`)).status, 404);
});
