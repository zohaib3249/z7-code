import { test } from "node:test";
import assert from "node:assert/strict";
import { fullName, newAgentName } from "../../../shared/agentNames.ts";
import { ProviderItems } from "./itemsFromProvider.ts";
import type { HelperPayload } from "./types.ts";

const started = (items: ProviderItems, toolUseId: string, input: object) => (items.apply({ type: "tool.started", toolUseId, name: "Agent", input: { subagent_type: "coder", description: "x", prompt: "y", ...input } } as never).at(-1) as unknown as { item: { payload: HelperPayload } }).item.payload;

test("each agent of a chat has its own name, and keeps it when it is woken", () => {
  const items = new ProviderItems({ id: "r", threadId: "t" }, { titleOf: () => "Coder", people: [{ who: newAgentName("t", new Set()), agentId: "ag1" }, { agentId: "old" }] });
  const [a, b, woken, old] = [started(items, "1", {}), started(items, "2", {}), started(items, "3", { wakes: "ag1" }), started(items, "4", { wakes: "old" })];
  assert.equal(new Set([newAgentName("t", new Set()), a.who, b.who]).size, 3);
  assert.equal(woken.who, newAgentName("t", new Set()));
  assert.equal(fullName(a), `Coder: ${a.who}`);
  assert.equal(fullName(old), "Coder", "one from before has none");
});

test("there is always one more name", () => {
  const taken = new Set<string>();
  for (let i = 0; i < 100; i += 1) taken.add(newAgentName("chat", taken));
  assert.equal(taken.size, 100);
});
