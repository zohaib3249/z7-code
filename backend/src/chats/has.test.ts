import assert from "node:assert/strict";
import { test } from "node:test";
import { startRunServer } from "../test/wsHarness.ts";
import { MethodRegistry } from "../ws/methods.ts";
import { registerThreadHas } from "./has.ts";

test("what there is beside a chat: nothing at first, then what came, and only yes or no", async (t) => {
  const s = await startRunServer();
  t.after(s.close);
  const { store, work, team, threadId } = s;
  const points: unknown[] = [];
  const m = new MethodRegistry();
  registerThreadHas(m, { store, plans: work.plans, agreed: work.agreed, memory: team.memory, artifacts: team.artifacts, tickets: team.tickets, checklist: { view: () => ({ points }) as never } });
  const has = async (id = threadId) => {
    const r = await m.call("thread.has", { threadId: id });
    return r.ok ? r.result : r.error.code;
  };
  const nothing = { plan: false, decisions: false, checklist: false, artifacts: false, resources: false };
  assert.deepEqual(await has(), nothing);

  points.push({});
  const file = work.attachments.add("a.txt", Buffer.from("hello"));
  await s.runs.dispatch({ commandId: "c1", threadId, text: "Look at this", attachments: work.attachments.known([file.id]) });
  assert.deepEqual(await has(), { ...nothing, checklist: true, resources: true });
  team.memory.save({ level: "chat", owner: threadId, topic: "Cause", text: "The lock.", by: "agent" });
  assert.deepEqual(await has(), { ...nothing, checklist: true, resources: true, decisions: true });
  assert.equal(await has("nobody"), "not_found");
});
