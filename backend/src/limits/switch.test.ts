import assert from "node:assert/strict";
import { test } from "node:test";
import type { ModelOption } from "../../../shared/providers.ts";
import { fitOf, goOnWith, roomOf, roomsText, type Rooms } from "./room.ts";
import { LimitSwitch } from "./switch.ts";

const m = (id: string, provider: ModelOption["provider"], label = id): ModelOption => ({ id, label, provider, efforts: [] });
const MODELS = [m("claude-opus-4-8", "claude", "Opus"), m("codex:gpt-5.5", "codex", "GPT-5.5"), m("codex:gpt-5.5-mini", "codex", "GPT-5.5 mini"), m("cursor:composer", "cursor", "Composer"), m("api:x", "api", "X")];

test("the fullest limit counts", () => {
  assert.deepEqual(roomOf([{ id: "a", name: "5-hour limit", percent: 40, resetsAt: null, at: "" }, { id: "b", name: "Weekly limit", percent: 91, resetsAt: null, at: "" }, { id: "c", name: "x", percent: null, resetsAt: null, at: "" }]), { percent: 91, name: "Weekly limit", resetsAt: null });
  assert.equal(roomOf([]), null);
});

test("what a model is good at, by its name", () => {
  assert.match(fitOf(m("claude-opus-4-8", "claude", "Opus")), /hardest/);
  assert.match(fitOf(m("codex:gpt-5.5-mini", "codex", "GPT-5.5 mini")), /quick/);
  assert.match(fitOf(m("codex:gpt-5.5", "codex", "GPT-5.5")), /coding and tests/);
});

test("it goes on with the strongest model of a program that has room, never a used-up one or the user's own API", () => {
  const rooms: Rooms = { claude: { percent: 100, name: "5-hour limit", resetsAt: null }, codex: { percent: 20, name: "5-hour limit", resetsAt: null } };
  assert.equal(goOnWith(MODELS, rooms, "claude", null)?.id, "codex:gpt-5.5");
  assert.equal(goOnWith(MODELS, { ...rooms, codex: { percent: 97, name: "Weekly limit", resetsAt: null } }, "claude", null)?.id, "cursor:composer");
  // The user's pick while it has room, also of their own API.
  assert.equal(goOnWith(MODELS, rooms, "claude", "cursor:composer")?.id, "cursor:composer");
  assert.equal(goOnWith(MODELS, rooms, "claude", "api:x")?.id, "api:x");
  assert.equal(goOnWith(MODELS.filter((x) => x.provider === "claude"), rooms, "claude", null), null);
});

test("the agent is told what each plan has left", () => {
  const text = roomsText({ claude: { percent: 96, name: "5-hour limit", resetsAt: null }, codex: { percent: 10, name: "Weekly limit", resetsAt: null } }, MODELS);
  assert.match(text, /Claude: 96% of its 5-hour limit used \(used up, don't pick it\)/);
  assert.match(text, /Codex: 10% of its weekly limit used \(room left\)/);
  assert.match(text, /Cursor: not known/);
});

test("a Claude chat switches at the limit only when the user set it so", async () => {
  let setting: "wait" | "ask" | "switch" = "ask";
  const set: string[] = [];
  const sw = new LimitSwitch({ settings: { get: () => ({ atClaudeLimit: setting, limitModel: null }) }, model: (id) => (id === "c" ? "claude-opus-4-8" : "codex:gpt-5.5"), models: { usable: () => MODELS }, rooms: () => ({}), setModel: async (id, model) => void set.push(`${id}:${model}`) });
  assert.equal(await sw.atLimit("c"), null);
  assert.deepEqual(sw.offered("c"), { model: "codex:gpt-5.5", label: "Codex GPT-5.5" });
  assert.equal(sw.offered("x"), null, "one of another program has no Claude limit");
  setting = "switch";
  assert.equal(await sw.atLimit("c"), "Codex GPT-5.5");
  assert.deepEqual(set, ["c:codex:gpt-5.5"]);
  setting = "wait";
  assert.equal(sw.offered("c"), null);
});

test("plan_limits says every limit of every program, fresh, and what is not known", async () => {
  const { planLimitsText } = await import("./tool.ts");
  const now = Date.parse("2027-01-02T10:00:00Z");
  const asked: string[] = [];
  const text = await planLimitsText({
    programs: () => ["claude", "codex", "cursor"],
    of: async (id, fresh) => {
      asked.push(`${id}:${fresh}`);
      if (id === "claude") return { windows: [{ id: "five_hour", name: "5-hour limit", percent: 97, resetsAt: "2027-01-02T10:30:00Z", at: "" }, { id: "seven_day", name: "Weekly limit", percent: 41, resetsAt: null, at: "" }], problem: null };
      if (id === "codex") return { windows: [{ id: "w", name: "Weekly limit", percent: 12, resetsAt: null, at: "" }], problem: null };
      return { windows: [], problem: null };
    },
    models: () => MODELS,
    now: () => now,
  }, true);
  assert.deepEqual(asked, ["claude:true", "codex:true", "cursor:true"]);
  assert.match(text, /## Claude: used up, don't pick it\n- 5-hour limit: 97% used, starts anew in 30 min/);
  assert.match(text, /- Weekly limit: 41% used/);
  assert.match(text, /## Codex\n- Weekly limit: 12% used\n- model codex:gpt-5\.5: good for coding and tests/);
  assert.match(text, /## Cursor: it doesn't say how much is used/);
});
