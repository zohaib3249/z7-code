// The whole app as it really starts: agents with a model of another program than the one of the chat.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { realPath } from "../../lib/realPath.ts";
import { startApp } from "../../test/givenInChats.ts";

let app: Awaited<ReturnType<typeof startApp>>;
const root = realPath(mkdtempSync(join(tmpdir(), "in-the-app-")));
before(async () => {
  // A stand-in that is found as the real Codex is: by its name.
  const bin = join(root, "bin");
  mkdirSync(bin);
  copyFileSync(join(import.meta.dirname, "../../test/fakeProgram.mjs"), join(root, "fakeProgram.mjs"));
  writeFileSync(join(bin, "codex"), `#!/bin/sh\nmkdir -p "$HOME/.codex/fake"\nFAKE_KEPT="$HOME/.codex/fake" exec "${process.execPath}" "${root}/fakeProgram.mjs" codex\n`, { mode: 0o755 });
  app = await startApp({ PATH: `${bin}:${process.env.PATH}` });
  await app.call("providers.turn", { id: "codex", on: true });
});
after(async () => {
  await app?.close();
  rmSync(root, { recursive: true, force: true });
});

type Items = Awaited<ReturnType<typeof app.answer>>["items"];
const agentsIn = (items: Items) => items.filter((i) => i.type === "subagent");
const last = (items: Items) => items.findLast((i) => i.type === "assistant_message" && i.payload?.parent == null)?.text ?? "";
const start = (...agents: unknown[]) => JSON.stringify({ agents });
const KIND = { mode: "auto", agent: null, where: "copy" } as const;

test("Claude starts one with a model of Codex: it is an agent of the chat, and goes on with what it knew", async () => {
  const id = await app.start(KIND, `own: start_agents ${start({ agent: "tester", model: "codex:big", description: "Refund check: runs it", prompt: JSON.stringify([["run", "echo from-codex"], ["say", "Blue is the word"]]) })}`);
  const { status, items } = await app.answer(id);
  assert.equal(status, "completed", app.log());
  const [one] = agentsIn(items);
  assert.ok(one, JSON.stringify(items));
  assert.deepEqual([one.status, one.payload.name, one.payload.model], ["completed", "tester", "codex:big"]);
  assert.match(String(one.payload.agentId), /^own-/);
  assert.ok(one.payload.session);
  assert.match(last(items), /Blue is the word/);
  assert.ok(items.some((i) => JSON.stringify(i.payload).includes("from-codex")), "its step is in the chat");
  assert.ok(!items.some((i) => JSON.stringify(i.payload).includes("mcp__user__start_agents")), JSON.stringify(items.filter((i) => JSON.stringify(i.payload).includes("mcp__user__start_agents"))));

  await app.say(id, `own: start_agents ${start({ agentId: one.payload.agentId, description: "Goes on", prompt: '[["said"]]' })}`);
  const again = await app.answer(id);
  assert.ok(agentsIn(again.items)[0], JSON.stringify(again));
  assert.equal(agentsIn(again.items)[0]!.payload.agentId, one.payload.agentId);
  // Its own answer shows what it knew from before; the main agent gets it after the tool said it started.
  const its = again.items.find((i) => i.type === "assistant_message" && /Blue is the word/.test(i.text ?? "") && !/^An agent you started is done/.test(i.text ?? ""));
  assert.ok(its && /Another agent started you/.test(its.text ?? ""), JSON.stringify(again.items.map((i) => [i.type, (i.text ?? "").slice(0, 60)])));
  assert.match(last(again.items), /An agent you started is done/);
});

test("Codex starts one with a model of Claude", async () => {
  const id = await app.start({ ...KIND, model: "codex:big" }, JSON.stringify([["tool", ["start_agents", { agents: [{ agent: "coder", model: "sonnet", description: "Change: makes it", prompt: "info" }] }]]]));
  const { status, items } = await app.answer(id);
  assert.equal(status, "completed", app.log());
  const [one] = agentsIn(items);
  assert.ok(one, JSON.stringify(items));
  assert.deepEqual([one.status, one.payload.name, one.payload.model], ["completed", "coder", "sonnet"]);
  // Codex gets the answer of the Claude agent as soon as it is done.
  assert.ok(items.some((i) => i.type === "assistant_message" && /An agent you started is done[^]*# Coder: Change: makes it[^]*pid/.test(i.text ?? "")), JSON.stringify(items.map((i) => (i.text ?? "").slice(0, 60))));
});

test("a guardrail holds for one of another program too", async () => {
  await app.call("guardrails.save", { projectId: null, id: null, level: "never", rule: "run terraform apply", sure: true });
  const id = await app.start(KIND, `own: start_agents ${start({ agent: "tester", model: "codex:big", description: "Infra: applies", prompt: JSON.stringify([["run", "terraform apply"], ["say", "Went on"]]) })}`);
  const { items } = await app.answer(id);
  assert.ok(items.some((i) => /terraform/.test(JSON.stringify(i.payload)) && /Blocked/.test(JSON.stringify(i.payload))), JSON.stringify(items));
});

test("a model that is not there: nobody starts, and the agent reads what it can take", async () => {
  const id = await app.start(KIND, `own: start_agents ${start({ agent: "tester", model: "cursor:none", description: "x", prompt: "y" })}`);
  const { items } = await app.answer(id);
  assert.deepEqual(agentsIn(items), []);
  assert.match(last(items), /Nobody was started[^]*codex:big/);
});
