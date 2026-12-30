import { test } from "node:test";
import assert from "node:assert/strict";
import { freeName, fullName, nameFromWork } from "../../../shared/agentNames.ts";
import { ProviderItems } from "./itemsFromProvider.ts";
import type { HelperPayload } from "./types.ts";

const started = (items: ProviderItems, toolUseId: string, input: object) => (items.apply({ type: "tool.started", toolUseId, name: "Agent", input: { subagent_type: "coder", prompt: "y", ...input } } as never).at(-1) as unknown as { item: { payload: HelperPayload } }).item.payload;

test("an agent is named after its work: by the one who starts it, else from what it is to do", () => {
  const named = (said: string) => Object.values(nameFromWork(said));
  assert.deepEqual(named("Refund fix: part refund keeps the sale going"), ["Refund fix", "Part refund keeps the sale going"]);
  assert.deepEqual(named("Agent 2: Parcels: show all of them"), ["Parcels", "Show all of them"]);
  const names = {
    "Part refund keeps the sale going": "Part refund",
    "Review split-parcel fixes": "Split-parcel fixes",
    "Steps 4, 5: void labels, retry button": "Void labels",
    "Step 1: per-carrier packing": "Per-carrier packing",
    "Investigate carriers, weights, parcel split": "Carriers",
    "Run real order scenarios via APIs": "Real order scenarios",
    "Agent 1: prove and fix refund bookings": "Refund bookings",
    Fix: "Fix",
    "Step 3": "Step 3",
    "": "",
  };
  assert.deepEqual(Object.fromEntries(Object.keys(names).map((said) => [said, nameFromWork(said).who])), names);
  assert.ok(nameFromWork("a".repeat(200)).who.length <= 28);
});

test("no two in a chat have the same name, and one that is woken keeps its own", () => {
  const items = new ProviderItems({ id: "r", threadId: "t" }, { titleOf: () => "Coder", people: [{ who: "Refund fix", agentId: "ag1" }, { agentId: "old", task: "Part refund keeps the sale going" }, { agentId: "old", task: "Resume it" }] });
  const say = (id: string, input: object) => fullName(started(items, id, input));
  assert.equal(say("1", { description: "Refund fix: once more" }), "Coder: Refund fix 2");
  assert.equal(say("2", { description: "refund fix: and again" }), "Coder: Refund fix 3");
  assert.equal(say("3", { description: "Parcels: now the tests", wakes: "ag1" }), "Coder: Refund fix");
  assert.equal(say("4", { description: "Go on", wakes: "old" }), "Coder: Part refund", "one that began without a name gets it from what it began with");
  assert.equal(say("5", { description: "" }), "Coder");
  assert.equal(freeName("A", new Set(["a", "A 2"])), "A 3");
});
