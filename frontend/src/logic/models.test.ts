import assert from "node:assert/strict";
import { test } from "node:test";
import { bareModel, modelId, providerOf, type ModelOption, type ProviderView } from "../../../shared/providers.ts";
import { bestEffort, modelChoices, modelName, modelWords, offered, heldFor, usualModel } from "./models.ts";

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

test("an agent can have a model of any program that is on; where it can't work, Claude answers", () => {
  const view = (id: string, on: boolean, models: ModelOption[], more = {}) => ({ id, on, state: "ready", models, ...more }) as unknown as ProviderView;
  const all = [view("claude", true, [model("opus", "Opus (latest)")]), view("codex", true, [model("codex:big", "Big"), { ...model("codex:old", "Old"), hidden: true as const }], { modes: ["auto"] }), view("cursor", false, [model("cursor:x", "X")])];
  assert.deepEqual(modelChoices(all, null).map((o) => o.label), ["Opus (latest)", "Codex · Big"]);
  assert.deepEqual(modelChoices(all, "codex:old").at(-1), { value: "codex:old", label: "Codex · Old" });
  assert.equal(modelChoices(all, "cursor:x").at(-1)!.label, "Cursor · X (can’t be used now)");
  assert.equal(modelChoices([], "codex:big")[0]!.label, "Codex · big", "not known yet");
  assert.deepEqual([usualModel(all, "codex:big", "auto"), usualModel(all, "codex:big", "plan"), usualModel(all, "cursor:x", "auto"), usualModel(all, "sonnet", "plan"), usualModel(all, null, "auto")], ["codex:big", "opus", "opus", "sonnet", "opus"]);
});

test("a hidden model can't be picked, but the one a chat has stays in the list", () => {
  const all = [model("cursor:a", "A"), { ...model("cursor:b", "B"), hidden: true as const }];
  assert.deepEqual(offered(all, "").map((m) => m.label), ["A"]);
  assert.deepEqual(offered(all, "", "cursor:b").map((m) => m.label), ["A", "B"]);
});

test("a program works in every way it names; where it can't, the picker says why and where the chat goes on", () => {
  const all = ["auto", "brainstorm", "plan", "investigate", "debug"] as const;
  assert.equal(heldFor({ id: "codex", modes: all }, "plan"), null);
  assert.equal(heldFor({ id: "codex", modes: undefined }, "plan"), null);
  assert.equal(heldFor({ id: "antigravity", modes: all.filter((m) => m !== "plan") }, null), null);
  const held = heldFor({ id: "antigravity", modes: all.filter((m) => m !== "plan") }, "plan")!;
  assert.match(held.why, /^Antigravity can't use the app's tools, so it can't show a plan in Detail/);
  assert.equal(held.instead, "investigate");
});

test("who does it and with which model, also from the names Claude Code counts with", () => {
  const providers = [{ id: "claude", models: [{ id: "opus", label: "Opus (latest)" }, { id: "claude-opus-5-5", label: "Opus 5.5" }] }, { id: "codex", models: [{ id: "codex:gpt-5.5", label: "GPT-5.5" }] }] as unknown as Parameters<typeof modelWords>[0];
  assert.equal(modelWords(providers, "opus"), "Claude · Opus");
  assert.equal(modelWords(providers, "claude-opus-5-5-20260901[1m]"), "Claude · Opus 5.5");
  assert.equal(modelWords(providers, "codex:gpt-5.5"), "Codex · GPT-5.5");
  assert.equal(modelWords([], "cursor:auto"), "Cursor · auto");
  assert.equal(modelWords([], "api:mine/llama"), "llama");
});
