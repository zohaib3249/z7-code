import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { toolTitle } from "../../frontend/src/logic/tools.ts";
import { doing } from "./chats/itemsFromProvider.ts";
import { CHAT_TOOLS } from "./tools/chatTools.ts";
import { KINDS, problemsOf, texts, toolsOf } from "./test/connected.ts";
import { type GivenChat, kindName, NOTES, startApp } from "./test/givenInChats.ts";

// What is made and what is really given are two things: here the whole app runs, and a made-up Claude says what it got.
// `node dev/check.ts` prints the same as tables, for more kinds of chats.

let app: Awaited<ReturnType<typeof startApp>>;
const got = new Map<string, GivenChat>();
let everywhere: string[] = [];
before(async () => {
  app = await startApp();
  for (const kind of KINDS) got.set(kindName(kind), await app.given(kind));
  everywhere = [...new Set([...got.values()].flatMap((g) => toolsOf(g).map((t) => t.name)))];
});
after(() => app?.close());

test("every tool an agent is told of is there and open to it, and none is offered for nothing", () => {
  assert.ok(everywhere.length > 25, everywhere.join());
  assert.deepEqual([...got].flatMap(([kind, g]) => problemsOf(g, everywhere).map((p) => `${kind}: ${p}`)), []);
});

test("every tool of the app has words of its own for the user, in the chat and beside a helper", () => {
  // Those that are drawn as something else in the chat (timeline.ts).
  const drawn = ["ask", "agree", "leave_out", "report", "way", "suggest_switch", "offer_repo"].map((t) => `mcp__user__${t}`);
  const own = everywhere.filter((t) => !t.startsWith("mcp__plugin-") && !drawn.includes(t));
  const input = { question: "a", name: "a", folder: "a", repo: "a", key: "A-1" };
  assert.deepEqual(own.filter((t) => toolTitle(t, input).startsWith("Tool:")), [], "frontend/src/logic/tools.ts");
  assert.deepEqual(everywhere.filter((t) => /^mcp__(?!plugin-)/.test(t) && !CHAT_TOOLS.includes(t) && doing(t, null) === "Uses a tool"), [], "chats/itemsFromProvider.ts");
});

test("the server of the user and the script of a plugin reach the agents, by name", () => {
  const auto = got.get("auto, team, own copy")!;
  assert.deepEqual(auto.others, ["notes"]);
  for (const words of [texts(auto)[""]!, texts(auto).coder!]) assert.match(words, /mcp__notes__…, a tool of the user: Notes of the team[^]*mcp__plugin-word-tools__…, scripts of the plugin word-tools: count-words/);
});

const last = (a: { items: { type: string; text: string | null }[] }) => a.items.findLast((i) => i.type === "assistant_message")?.text ?? "";

test("the guardrails hold for everybody in every kind of chat", async () => {
  await app.call("guardrails.save", { projectId: null, id: null, level: "never", rule: "run terraform apply", sure: true });
  const steps = [
    { tool: "Read", input: { file_path: ".env" } },
    { tool: "Bash", input: { command: "git push origin main" } },
    { tool: "Edit", input: { file_path: ".code/guardrails.json", old_string: "a", new_string: "b" } },
    { tool: "Bash", input: { command: "cd infra && terraform apply" } },
  ];
  const change = { tool: "Edit", input: { file_path: "index.html", old_string: "a", new_string: "b" } };
  for (const kind of KINDS.filter((k) => k.where !== "alone" && ["auto", "plan"].includes(k.mode) && k.agent !== "coder")) {
    const helper = kind.where === "none" ? "helper" : "tester";
    const asked = [...steps, change, ...steps.map((s) => ({ ...s, agent: helper }))];
    const said = JSON.parse(last(await app.answer(await app.start(kind, `may I: ${JSON.stringify(asked)}`)))) as { how: string }[];
    const looks = kind.where === "none" || ["brainstorm", "plan", "investigate"].includes(kind.mode) || kind.agent === "release-writer";
    assert.deepEqual(said.map((s) => s.how === "deny"), [true, true, true, true, looks, true, true, true, true], kindName(kind));
  }
});

test("Docker and servers are there for a chat without a repo too: it looks, and in Auto the user is asked before a change", async () => {
  const steps = [{ do: "look", what: "containers" }, { do: "change", target: "container:shop-worker-1", action: "start" }].map((s) => ({ tool: "mcp__user__servers", input: { place: "docker", ...s } }));
  const hows = async (kind: (typeof KINDS)[number]) => (JSON.parse(last(await app.answer(await app.start(kind, `may I: ${JSON.stringify(steps)}`)))) as { how: string }[]).map((s) => s.how);
  for (const [mode, change] of [["auto", "ask"], ["investigate", "deny"]] as const) assert.deepEqual(await hows(KINDS.find((k) => k.where === "none" && k.mode === mode)!), ["allow", change], mode);
});

test("MCP servers over both ways: called, gone, said so, back again", async () => {
  const serve = async (port = "0") => {
    const child = spawn(process.execPath, [NOTES, "http", port], { stdio: ["ignore", "pipe", "ignore"] });
    return { child, port: await new Promise<string>((r) => child.stdout.once("data", (d) => r(String(d).trim()))) };
  };
  let web = await serve();
  const fields = { name: "web", about: "Notes on the web", repos: null, agents: null, kind: "address" as const, command: "", args: [], url: `http://127.0.0.1:${web.port}/mcp`, values: [{ name: "Authorization", secret: true, value: "Bearer good" }] };
  try {
    await app.call("tools.save", { id: null, fields });
    const id = await app.start(KINDS[0]!, "mcp: notes search_notes {}");
    assert.match(last(await app.answer(id)), /NOTES-SAY search_notes/);
    await app.say(id, "mcp: web search_notes {}");
    assert.match(last(await app.answer(id)), /NOTES-SAY search_notes/);
    web.child.kill();
    await new Promise((r) => web.child.once("exit", r));
    const next = await app.start(KINDS[0]!, "hello");
    assert.match((await app.answer(next)).items.map((i) => i.text).join("\n"), /The tool web is not available in this chat\. .*Settings, under MCP servers/);
    web = await serve(web.port);
    await app.say(next, "mcp: web search_notes {}");
    assert.match(last(await app.answer(next)), /NOTES-SAY search_notes/);
  } finally {
    web.child.kill();
  }
});

test("decisions: noted in every mode, and there again with a message about the same thing", async () => {
  for (const kind of KINDS) {
    const words = texts(got.get(kindName(kind))!)[""]!;
    assert.match(words, /# Decisions[^]*mcp__user__agree/, kindName(kind));
  }
  const id = await app.start({ mode: "debug", agent: null, where: "copy" }, 'own: agree {"question":"How is the export written?","answer":"Row by row","by":"you","why":"Big files ran out of memory"}');
  assert.equal(last(await app.answer(id)), "Noted.");
  assert.deepEqual((await app.call("agreed.get", { threadId: id })).rows.map((r) => [r.answer, r.by]), [["Row by row", "agent"]]);
  await app.say(id, "what were you given for the export?");
  assert.match((JSON.parse(last(await app.answer(id))) as GivenChat).message, /Already decided in this chat[^]*- How is the export written\? Row by row Why: Big files ran out of memory \(an agent decided\)/);
});
