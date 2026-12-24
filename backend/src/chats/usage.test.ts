import { test } from "node:test";
import assert from "node:assert/strict";
import { newStore } from "../test/fixtures.ts";
import type { ModelTokens } from "../providers/types.ts";
import { threadUsage } from "./usage.ts";

const t = (model: string, input: number, output: number, dollars: number): ModelTokens => ({ model, input, output, cacheWritten: 0, cacheRead: input * 10, dollars });

test("tokens of the chat, of each session and of each helper; a session's counter goes on from answer to answer", () => {
  const { store } = newStore();
  const project = store.createProject({ title: "p", rootPath: "/p" });
  const { id } = store.createThread({ projectId: project.id, model: "m", runtimeMode: "full-access", workspaceKind: "existing", agentType: null, agentSnapshot: null });
  const answer = (session: string, totalUsage: ModelTokens[] | undefined, totalCostUsd: number | undefined, helper?: ModelTokens) => {
    const { run } = store.sendMessage({ commandId: crypto.randomUUID(), threadId: id, text: "x", status: "starting" });
    store.setRunStatus(run.id, "running", { claudeSessionId: session });
    if (helper) store.upsertItem({ id: `h${run.id}`, threadId: id, runId: run.id, type: "subagent", status: "completed", text: "", payload: { name: "planner", title: "Planner", task: "", prompt: "", result: "", lastAction: null, actions: 1, dollars: helper.dollars, tokens: [helper] } });
    store.setRunStatus(run.id, "completed", { ...(totalUsage ? { totalUsage } : {}), ...(totalCostUsd === undefined ? {} : { totalCostUsd }) });
    return store.getRun(run.id)!;
  };
  answer("a", [t("opus", 100, 10, 1)], 1);
  const second = answer("a", [t("opus", 150, 30, 1.5), t("haiku", 5, 1, 0.1)], 1.6, t("haiku", 5, 1, 0.1));
  assert.deepEqual(second.usage!.used, [t("opus", 50, 20, 0.5), t("haiku", 5, 1, 0.1)], "only what came on top");
  answer("b", [t("opus", 10, 1, 0.2)], 0.2);
  answer("b", undefined, undefined);

  const u = threadUsage(store, id);
  assert.deepEqual([u.total.input, u.total.output, u.total.tokens, u.total.dollars.toFixed(2), u.uncounted], [165, 32, 165 + 32 + 1650, "1.80", 1]);
  assert.deepEqual(u.sessions.map((s) => [s.id, s.answers, s.used.input]), [["b", 2, 10], ["a", 2, 155]]);
  assert.deepEqual(u.agents.map((a) => [a.name, a.times, a.used.input, a.used.dollars.toFixed(2)]), [[null, 4, 160, "1.70"], ["planner", 1, 5, "0.10"]]);
  assert.deepEqual(u.sessions[0]!.agents.map((a) => a.name), [null]);
  assert.deepEqual(u.models.map((m) => [m.model, m.input]), [["opus", 160], ["haiku", 5]]);
  assert.deepEqual(u.parts, []);
});
