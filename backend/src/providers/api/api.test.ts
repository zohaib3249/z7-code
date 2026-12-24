// The user's own services for models, against a stand-in of such a service.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { type ApiFields, SERVICES } from "../../../../shared/apiModels.ts";
import { openDb } from "../../db.ts";
import { MemorySecrets } from "../../lib/keychain.ts";
import { fakeGitHub } from "../../test/fakeGitHub.ts";
import { fakePrograms } from "../../test/fakePrograms.ts";
import { fakeService } from "../../test/fakeService.ts";
import { MethodRegistry, PAGE_ONLY_MESSAGE } from "../../ws/methods.ts";
import { OTHER_PROGRAMS } from "../others/programs.ts";
import { ApiConnections, KEY_VAR } from "./connections.ts";
import { registerApiModelMethods } from "./methods.ts";
import { checkUrl, isNear, readModels } from "./service.ts";
import { apiFailure, apiGivesUp } from "./words.ts";

const KEY = "sk-very-secret-1234";
const setup = () => {
  const secrets = new MemorySecrets();
  const db = openDb(":memory:");
  const api = new ApiConnections(db, secrets);
  return { db, secrets, api };
};
const given = (more: Partial<ApiFields> = {}): ApiFields => ({ name: "Work", service: "other", kind: "compatible", url: "https://models.example.com/v1", key: KEY, ...more });
const says = (how: RegExp) => (err: Error) => how.test(err.message);

test("addresses: http only at home, no password in it, and what was pasted too much is cut off", () => {
  for (const s of SERVICES) if (s.url !== "") assert.equal(checkUrl(s.url), s.url, s.name);
  assert.equal(checkUrl(" https://api.openai.com/v1/chat/completions/ "), "https://api.openai.com/v1");
  assert.equal(checkUrl("http://localhost:11434"), "http://localhost:11434/v1");
  assert.equal(checkUrl("http://192.168.1.20:8000/v1/models"), "http://192.168.1.20:8000/v1");
  for (const url of ["http://api.example.com/v1", "http://8.8.8.8/v1", "http://169.254.169.254/v1", "http://10.0.0.1.example.com/v1", "http://172.32.0.1/v1"]) assert.throws(() => checkUrl(url), says(/Use https/), url);
  for (const url of ["", "localhost:11434", "file:///etc/passwd", "javascript:alert(1)"]) assert.throws(() => checkUrl(url), says(/full address/), url);
  assert.throws(() => checkUrl("https://me:pw@example.com/v1"), says(/password in it/));
  assert.throws(() => checkUrl("https://example.com/v1?key=1"), says(/Take out everything/));
  assert.ok(!checkUrl("https://example.com/{env:HOME}/v1").includes("{"));
  assert.deepEqual(["::1", "[fd12::1]", "mac.local", "172.16.0.1", "2001:db8::1", "example.com"].map(isNear), [true, true, true, true, false, false]);
});

test("lists of models are read in each way a service gives them, without what can't chat", () => {
  assert.deepEqual(readModels("compatible", { data: [{ id: "gpt-6" }, { id: "text-embedding-3-large" }, { id: "whisper-1" }, { id: "org/m", context_length: 64_000, top_provider: { max_completion_tokens: 8_000 } }] }), [{ id: "gpt-6" }, { id: "org/m", context: 64_000, output: 8_000 }]);
  assert.deepEqual(readModels("compatible", [{ id: "a", type: "chat" }, { id: "b", type: "image" }]), [{ id: "a" }]);
  assert.deepEqual(readModels("compatible", { models: [{ name: "qwen3:8b" }] }), [{ id: "qwen3:8b" }]);
  assert.deepEqual(readModels("anthropic", { data: [{ id: "claude-x", max_input_tokens: 200_000, max_tokens: 64_000 }] }), [{ id: "claude-x", context: 200_000, output: 64_000 }]);
  assert.deepEqual(readModels("google", { models: [{ name: "models/gemini-x", inputTokenLimit: 1_000_000, outputTokenLimit: 65_536, supportedGenerationMethods: ["generateContent"] }, { name: "models/aqa", supportedGenerationMethods: ["generateAnswer"] }] }), [{ id: "gemini-x", context: 1_000_000, output: 65_536 }]);
  assert.deepEqual(readModels("compatible", { data: [{ id: "{file:~/.ssh/id_rsa}" }, { id: "a b" }, { id: "" }, null] }), [], "nothing that the program would read as more than a name");
  for (const odd of [null, "x", { data: 1 }]) assert.deepEqual(readModels("compatible", odd), []);
});

test("asking for the list: the key goes along in the way of the service, and never to another address", async (t) => {
  const { api } = setup();
  const other = await fakeService(t);
  let status = 200;
  const s = await fakeService(t, () => (status === 302 ? { status, headers: { location: `${other.url}/models` }, json: {} } : status === 200 ? { json: { data: [{ id: "small" }] } } : { status, json: { error: { message: `Incorrect API key provided: ${KEY}` } } }));
  const ask = (more: Partial<ApiFields> = {}) => api.look(null, given({ url: s.url, ...more }));
  assert.deepEqual(await ask(), { models: [{ id: "small" }], says: null });
  assert.equal(s.heard.at(-1)!.headers.authorization, `Bearer ${KEY}`);
  await ask({ kind: "anthropic" });
  assert.deepEqual([s.heard.at(-1)!.headers["x-api-key"], s.heard.at(-1)!.headers.authorization], [KEY, undefined]);
  await ask({ kind: "google" });
  assert.deepEqual([s.heard.at(-1)!.headers["x-goog-api-key"], s.heard.at(-1)!.path.includes(KEY)], [KEY, false]);
  status = 302;
  await assert.rejects(ask(), says(/key is not sent there/));
  assert.equal(other.heard.length, 0);
  for (status of [401, 400]) await assert.rejects(ask(), (err: Error) => /did not take this API key/.test(err.message) && !err.message.includes(KEY));
  await assert.rejects(ask({ key: null }), says(/wants an API key/));
  status = 500;
  await assert.rejects(ask(), says(/has a problem right now/));
  await assert.rejects(ask({ url: "http://127.0.0.1:9/v1" }), says(/Nothing answers at http:\/\/127\.0\.0\.1:9\. Start the program/));
});

test("no list is no mistake, and an old Ollama is asked in its own way", async (t) => {
  const { api } = setup();
  const none = await fakeService(t, () => ({ status: 404, json: {} }));
  assert.match((await api.look(null, given({ url: none.url }))).says!, /Type their names yourself/);
  const old = await fakeService(t, ({ path }) => (path === "/api/tags" ? { json: { models: [{ name: "llama3:latest" }] } } : { status: 404, json: {} }));
  assert.deepEqual((await api.look(null, given({ url: old.url, service: "ollama", key: null }))).models, [{ id: "llama3:latest" }]);
  const page = await fakeService(t, () => ({ text: "<html>" }));
  await assert.rejects(api.look(null, given({ url: page.url })), says(/not a service for models/));
});

test("saving: the key is only in the Keychain, and another address wants it typed again", async (t) => {
  const { api, secrets, db } = setup();
  const s = await fakeService(t);
  let told = 0;
  api.changed = () => (told += 1);
  const saved = await api.save(null, given({ url: s.url }), [{ id: "small", context: 8_192 }, { id: "org/big" }]);
  assert.deepEqual([saved.hasKey, saved.on, told, [...secrets.values.values()]], [true, true, 1, [KEY]]);
  assert.ok(!JSON.stringify([api.list(), db.prepare("SELECT * FROM api_connections").all()]).includes(KEY));
  assert.deepEqual(api.models(), [{ id: `api:${saved.id}/small`, label: "small · Work", provider: "api", efforts: [], context: 8_192 }, { id: `api:${saved.id}/org/big`, label: "org/big · Work", provider: "api", efforts: [] }]);

  assert.deepEqual((await api.look(saved.id, given({ url: s.url, key: null }))).models, [{ id: "small" }], "the saved key is used at its own address");
  const elsewhere = await fakeService(t);
  await assert.rejects(api.look(saved.id, given({ url: elsewhere.url, key: null })), says(/Type the API key again/));
  await assert.rejects(api.save(saved.id, given({ url: elsewhere.url, key: null }), saved.models), says(/Type the API key again/));
  assert.equal(elsewhere.heard.length, 0);
  assert.equal((await api.save(saved.id, given({ url: elsewhere.url, key: "sk-2" }), saved.models)).url, elsewhere.url);

  const tested = await api.test(saved.id);
  assert.deepEqual([tested.tested!.ok, tested.tested!.message], [true, "It works, but Work does not name org/big. Look at the names again."]);
  assert.equal(elsewhere.heard.at(-1)!.headers.authorization, "Bearer sk-2");
  secrets.values.clear();
  assert.match((await api.test(saved.id)).tested!.message, /not in the Keychain any more/);

  await assert.rejects(api.save(null, given({ name: " work " }), [{ id: "x" }]), says(/already one called/));
  await assert.rejects(api.save(null, given({ name: "O", service: "openai", key: "" }), [{ id: "x" }]), says(/Type the API key of O/));
  await assert.rejects(api.save(null, given({ name: "O", key: "a b" }), [{ id: "x" }]), says(/can't be an API key/));
  await assert.rejects(api.save(null, given({ name: "O" }), []), says(/at least one model/));
  await assert.rejects(api.save(null, given({ name: "O" }), [{ id: "{env:HOME}" }]), says(/can't be the name of a model/));
  await api.remove(saved.id);
  assert.deepEqual([api.list(), secrets.values.size], [[], 0]);
});

test("only the page may use any of it", async () => {
  const { api } = setup();
  const registry = new MethodRegistry();
  registerApiModelMethods(registry, api);
  for (const m of ["api.list", "api.models", "api.save", "api.test", "api.turn", "api.remove"]) assert.deepEqual(await registry.call(m, {}, false), { ok: false, error: { code: "bad_request", message: PAGE_ONLY_MESSAGE } }, m);
  assert.deepEqual(await registry.call("api.list", {}, true), { ok: true, result: { connections: [] } });
});

test("a chat's program gets one service and one key, in its environment only", async (t) => {
  const { api } = setup();
  const one = await api.save(null, given(), [{ id: "org/big", context: 8_192 }]);
  const two = await api.save(null, given({ name: "Home", service: "ollama", url: "http://localhost:11434", key: null }), [{ id: "qwen3:8b" }]);
  const { provider, vars } = await api.access(`${one.id}/org/big`);
  assert.deepEqual(vars, { [KEY_VAR]: KEY });
  assert.deepEqual(provider, { [one.id]: { npm: "@ai-sdk/openai-compatible", name: one.id, options: { baseURL: "https://models.example.com/v1", apiKey: `{env:${KEY_VAR}}` }, models: { "org/big": { limit: { context: 8_192, output: 2_048 } } } } });
  assert.deepEqual((await api.access(`${two.id}/qwen3:8b`)).vars, {});

  const real = OTHER_PROGRAMS.find((p) => p.id === "api")!;
  const env = real.env({ home: "/h", own: "/own", api: { provider, vars } });
  const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT!) as { enabled_providers: string[]; permission: Record<string, string> };
  assert.deepEqual([config.enabled_providers, config.permission["*"], config.permission.bash], [[one.id], "deny", "ask"]);
  assert.deepEqual([env.XDG_DATA_HOME, env.OPENCODE_CONFIG_CONTENT!.includes(KEY), JSON.stringify([real.args({ home: "/h", own: "/own" }), real.files!({ home: "/h", own: "/own" })]).includes(KEY)], ["/own/d", false, false]);

  const s = fakePrograms(t, { api, programs: [{ ...real, command: process.execPath, args: ({ home }) => [join(home, "../fakeProgram.mjs"), "acp"], keeps: ({ home }) => [join(home, ".fake")] }] });
  assert.deepEqual((await s.others.look("api")).models.map((m) => m.label), ["qwen3:8b · Home", "org/big · Work"]);
  const open = async (model: string) => {
    const session = await s.others.openSession({ threadId: randomUUID(), nativeSessionId: "none", resume: false, cwd: s.work, title: "A chat", model: { model, effort: null }, mode: "auto-accept-edits", interactionMode: "default", repoSettings: false });
    t.after(() => session.close());
    return session;
  };
  const session = await open(`api:${one.id}/org/big`);
  const text = await new Promise<string>((done) => {
    session.on("event", (e) => e.type === "message.done" && done(e.text));
    session.send({ turnId: "t", text: JSON.stringify([["with"], ["env", KEY_VAR]]) });
  });
  assert.equal(text, `${one.id}/org/big low${JSON.stringify(KEY)}`);

  const opts = { threadId: "t", nativeSessionId: "n", resume: false, cwd: s.work, title: "", model: { model: `api:${one.id}/org/big`, effort: null }, mode: "auto-accept-edits", interactionMode: "default", repoSettings: false } as const;
  const before = s.others.sessionKey(opts);
  assert.equal(s.others.sessionKey(opts), before);
  await api.save(one.id, given({ key: "sk-3" }), one.models);
  assert.notEqual(s.others.sessionKey(opts), before, "a program with the old key is not used again");
  await assert.rejects(open(`api:${one.id}/gone`), says(/gone is no longer in the list of Work/));
  api.turn(one.id, false);
  await assert.rejects(open(`api:${one.id}/org/big`), says(/Work is switched off/));
  assert.deepEqual(api.models().map((m) => m.label), ["qwen3:8b · Home"]);
  await api.remove(one.id);
  await assert.rejects(open(`api:${one.id}/org/big`), says(/was removed in Settings/));
  await api.remove(two.id);
  assert.deepEqual([(await s.others.look("api")).state, (await s.others.look("api")).says], ["broken", "Add a service for models or turn one on."]);
});

test("saved models can be picked right away, and a chat hears why when they are gone", async (t) => {
  const s = fakeGitHub(t);
  const api = new ApiConnections(s.db, new MemorySecrets());
  const service = await fakeService(t);
  const real = OTHER_PROGRAMS.find((p) => p.id === "api")!;
  const work = s.newWork({ apiModels: api, others: fakePrograms(t, { api, programs: [{ ...real, command: process.execPath }] }).others });
  t.after(() => work.stop());
  const { id } = await api.save(null, given({ url: service.url }), [{ id: "small", context: 64_000 }]);
  const model = `api:${id}/small`;
  await work.agentPrograms.check(model, null);
  const mine = (await work.agentPrograms.list()).find((p) => p.id === "api")!;
  assert.deepEqual([mine.on, mine.models.map((m) => [m.id, m.label, m.context])], [true, [[model, "small · Work", 64_000]]]);
  api.turn(id, false);
  await assert.rejects(work.agentPrograms.check(model, null), says(/Add a service for models or turn one on/));
  api.turn(id, true);
  await work.agentPrograms.check(model, null);
  await api.save(null, given({ name: "Second", url: service.url }), [{ id: "small" }]);
  await api.remove(id);
  await assert.rejects(work.agentPrograms.check(model, null), says(/^“small” is no longer among your API models/));
});

test("without OpenCode it says so, with the step to install it", async (t) => {
  const { api } = setup();
  const real = OTHER_PROGRAMS.find((p) => p.id === "api")!;
  const found = await fakePrograms(t, { api, programs: [{ ...real, command: "no-such-program" }] }).others.look("api");
  assert.deepEqual([found.state, /opencode\.ai/.test(found.command!)], ["missing", true]);
});

test("what went wrong is said in words, and trying again has an end", () => {
  const all: [string, number, RegExp][] = [
    ["Authentication required: provider authentication required", -32000, /did not take your API key/],
    ['Internal error: Insufficient credits {"errorName":"provider.quota","status":402}', -32603, /no credit is left/],
    ['registry.ollama.ai/library/gemma:2b does not support tools {"status":400}', -32603, /can't use tools/],
    [`model 'x' not found, try pulling it first {"status":404}`, -32603, /does not know this model/],
    ["max_tokens: 16000 > 4096, which is the maximum allowed number of output tokens", -32603, /shorter answers/],
    ["This model's maximum context length is 8192 tokens", -32603, /too long for this model/],
    ["something else", -32603, /could not answer/],
  ];
  for (const [said, code, how] of all) assert.match(apiFailure(said, code), how);
  const again = (attempt: number, type: string, message: string) => apiGivesUp({ "opencode/retry": { attempt, error: { type, message } } });
  assert.equal(again(3, "provider.transport", "ECONNREFUSED: Unable to connect."), null);
  assert.match(again(4, "provider.transport", "ECONNREFUSED: Unable to connect.")!, /can't be reached/);
  assert.equal(again(5, "provider.rate-limit", "Rate limit reached"), null);
  assert.match(again(6, "provider.rate-limit", "Rate limit reached")!, /limit is reached/);
  assert.deepEqual([apiGivesUp(undefined), apiGivesUp({ "opencode/retry": null })], [null, null]);
});
