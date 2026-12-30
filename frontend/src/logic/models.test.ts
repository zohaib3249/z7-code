import assert from "node:assert/strict";
import { test } from "node:test";
import { bareModel, modelId, providerOf, type ModelOption } from "../../../shared/providers.ts";
import { bestEffort, modelName, modelWords, offered, onlyClaude } from "./models.ts";

const model = (id: string, label: string, efforts: string[] = []): ModelOption => ({ id, label, provider: providerOf(id), efforts });

test("a model says which program it belongs to, and Claude's keep the names they had", () => {
  assert.equal(providerOf("opus"), "claude");
  assert.equal(providerOf(modelId("cursor", "gpt-5.5")), "cursor");
  assert.equal(bareModel(modelId("opencode", "openrouter/x:free")), "openrouter/x:free");
  // Bedrock's names have a colon too.
  assert.equal(providerOf("us.anthropic.claude-opus-5-v1:0"), "claude");
  assert.equal(providerOf("constructor:x"), "claude");
});

test("models are found by every word, and an effort goes along only where it exists", () => {
  const all = [model("opus", "Opus (latest)", ["low", "high"]), model("claude-haiku-4-5", "Haiku 4.5")];
  assert.deepEqual(offered(all, "hai 4").map((m) => m.id), ["claude-haiku-4-5"]);
  assert.equal(offered(all, "").length, 2);
  assert.equal(bestEffort(all[0]!, "high"), "high");
  assert.equal(bestEffort(all[1]!, "high"), null);
  assert.equal(modelName(all[0], "opus"), "Opus");
  assert.equal(modelName(undefined, "cursor:old"), "old");
  assert.equal(modelName(undefined, "api:ollama-1f9372/org/big"), "org/big");
});

test("a hidden model can't be picked, but the one a chat has stays in the list", () => {
  const all = [model("cursor:a", "A"), { ...model("cursor:b", "B"), hidden: true as const }];
  assert.deepEqual(offered(all, "").map((m) => m.label), ["A"]);
  assert.deepEqual(offered(all, "", "cursor:b").map((m) => m.label), ["A", "B"]);
});

test("where only Claude can work, the picker says why", () => {
  assert.equal(onlyClaude(null, "auto"), null);
  assert.equal(onlyClaude(null, null), null);
  assert.match(onlyClaude(null, "plan")!.why, /Only Claude works in Detail/);
  assert.equal(onlyClaude("Steps run", "auto")!.why, "Steps run");
});

test("who does it and with which model, also from the names Claude Code counts with", () => {
  const providers = [{ id: "claude", models: [{ id: "opus", label: "Opus (latest)" }, { id: "claude-opus-5-5", label: "Opus 5.5" }] }, { id: "codex", models: [{ id: "codex:gpt-5.5", label: "GPT-5.5" }] }] as unknown as Parameters<typeof modelWords>[0];
  assert.equal(modelWords(providers, "opus"), "Claude · Opus");
  assert.equal(modelWords(providers, "claude-opus-5-5-20260901[1m]"), "Claude · Opus 5.5");
  assert.equal(modelWords(providers, "codex:gpt-5.5"), "Codex · GPT-5.5");
  assert.equal(modelWords([], "cursor:auto"), "Cursor · auto");
  assert.equal(modelWords([], "api:mine/llama"), "llama");
});
