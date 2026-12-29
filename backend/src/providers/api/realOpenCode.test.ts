// The real OpenCode, in a home of its own, with a stand-in of a service: is it told in the right way? Skipped where it isn't installed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type ApiKind } from "../../../../shared/apiModels.ts";
import { openDb } from "../../db.ts";
import { MemorySecrets } from "../../lib/keychain.ts";
import { fakePrograms } from "../../test/fakePrograms.ts";
import { fakeService } from "../../test/fakeService.ts";
import { withInstalled } from "../install.ts";
import { givenFrom } from "../others/ownTools.ts";
import { OTHER_PROGRAMS } from "../others/programs.ts";
import type { OwnTool } from "../../tools/ownServer.ts";
import type { ProviderEvent, SessionOptions } from "../types.ts";
import { ApiConnections, KEY_VAR } from "./connections.ts";

const command = withInstalled(process.env, homedir()).split(":").map((d) => join(d, "opencode")).find((p) => existsSync(p));
const KEY = "sk-made-up-5678";
const JPEG = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==";

const ran: string[] = [];
const look: OwnTool = { name: "look", about: "A picture of a page", takes: { page: "Which" }, run: async ({ page }) => ({ text: `Saw ${page}`, jpeg: JPEG }) };
const change: OwnTool = { name: "workflows", about: "Runs one", changes: true, takes: { run: "Which" }, run: async ({ run }) => (ran.push(run!), `Ran ${run}`) };

test("with the real OpenCode: every kind of service answers, tools ask first, commands don't see the key, and failures end", { timeout: 180_000, skip: command === undefined && "OpenCode is not installed" }, async (t) => {
  const service = await fakeService(t);
  const api = new ApiConnections(openDb(":memory:"), new MemorySecrets());
  const real = OTHER_PROGRAMS.find((p) => p.id === "api")!;
  const s = fakePrograms(t, { api, programs: [{ ...real, command: command! }], env: { PATH: process.env.PATH, OPENAI_API_KEY: "sk-of-the-user" }, check: (_, { tool }) => ({ decision: tool.startsWith("mcp__") ? "allow" : "ask" }), tools: () => givenFrom("user", [look, change]), asksWithinMs: 5_000 });
  const make = async (name: string, kind: ApiKind, url = service.url, key: string | null = KEY) => (await api.save(null, { name, service: "other", kind, url, key }, [{ id: "small", context: 64_000 }, { id: "org/big" }])).id;
  const open = async (model: string, more: Partial<SessionOptions> = {}) => {
    const session = await s.others.openSession({ threadId: randomUUID(), nativeSessionId: "none", resume: false, cwd: s.work, title: "A chat", model: { model: `api:${model}`, effort: null }, mode: "auto-accept-edits", interactionMode: "default", repoSettings: false, ...more });
    t.after(() => session.close());
    return session;
  };
  const say = async (session: Awaited<ReturnType<typeof open>>, text: string) => {
    const events: ProviderEvent[] = [];
    await new Promise<void>((done) => {
      session.on("event", (e) => {
        events.push(e);
        if (e.type === "approval.requested") session.answer(e.requestId, true);
        if (e.type === "turn.done") done();
      });
      session.send({ turnId: randomUUID(), text });
    });
    const done = events.at(-1) as Extract<ProviderEvent, { type: "turn.done" }>;
    return { text: events.flatMap((e) => (e.type === "message.done" ? [e.text] : [])).join("\n"), asked: events.filter((e) => e.type === "approval.requested").length, done, id: events.flatMap((e) => (e.type === "session.ready" ? [e.nativeSessionId] : []))[0]! };
  };

  const work = await make("Work", "compatible");
  const one = await open(`${work}/org/big`);
  const r = await say(one, `RUN: echo key=[$${KEY_VAR}] > made; cat made`);
  assert.deepEqual([r.done.status, r.asked], ["completed", 1]);
  assert.match(r.text, /It said: key=\[\]/);
  assert.ok(service.heard.every((h) => h.headers.authorization === `Bearer ${KEY}`));
  assert.ok(service.heard.every((h) => h.body.model === "org/big"));

  const seen = await say(one, 'CALL: z7_look {"page":"/a"}');
  assert.deepEqual([seen.done.status, seen.asked], ["completed", 0]);
  assert.match(JSON.stringify(service.heard.at(-1)!.body.messages), /Saw \/a[^]*data:image\/jpeg;base64,/, "the model gets the picture");
  assert.ok(service.heard.some((h) => ["z7_look", "z7_workflows"].every((n) => h.body.tools?.some((x) => x.function?.name === n))));
  assert.match(JSON.stringify(service.heard.at(-1)!.body.messages), /# Tools of Z7 Code/);
  const changed = await say(one, 'CALL: z7_workflows {"run":"build"}');
  assert.deepEqual([changed.done.status, changed.asked, ran], ["completed", 1, ["build"]]);
  await one.close();
  const back = await say(await open(`${work}/org/big`, { resume: true, nativeSessionId: r.id }), "And now?");
  assert.equal(back.text, "Hello from the service");
  assert.match(JSON.stringify(service.heard.at(-1)!.body.messages), /RUN: echo key/, "it goes on with the same conversation");

  for (const [name, kind, url, header, text] of [
    ["Ant", "anthropic", service.url, "x-api-key", "Hello like Anthropic"],
    ["Goo", "google", `${service.url}beta`, "x-goog-api-key", "Hello like Google"],
    ["Ope", "openai", service.url, "authorization", "Hello like OpenAI"],
  ] as const) {
    assert.equal((await say(await open(`${await make(name, kind, url)}/small`), "Hi")).text, text);
    assert.match(String(service.heard.at(-1)!.headers[header]), new RegExp(`${KEY}$`), name);
  }

  const home = await make("Home", "compatible", service.url, null);
  assert.equal((await say(await open(`${home}/small`), "Hi")).text, "Hello from the service");
  assert.equal(service.heard.at(-1)!.headers.authorization, undefined, "without a key none is sent, also not the user's own");

  const why = async (model: string) => {
    const { done } = await say(await open(model), "Hi");
    return [done.status, done.failure?.message ?? ""] as const;
  };
  service.fails.set("small", [401, "Incorrect API key provided"]);
  assert.match((await why(`${work}/small`)).join(), /failed,The service did not take your API key/);
  service.fails.set("small", [400, "small does not support tools"]);
  assert.match((await why(`${work}/small`)).join(), /failed,This model can't use tools/);
  assert.match((await why(`${await make("Off", "compatible", "http://127.0.0.1:9/v1")}/small`)).join(), /failed,The service of this model can't be reached/);
});
