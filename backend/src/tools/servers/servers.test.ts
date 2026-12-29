import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { openDb } from "../../db.ts";
import { Changes } from "../../lib/changes.ts";
import { MemorySecrets } from "../../lib/keychain.ts";
import { SettingsStore } from "../../settings/store.ts";
import { tempHome } from "../../test/tempHome.ts";
import { listTools } from "./client.ts";
import { ToolServers } from "./servers.ts";
import type { ToolServerFields } from "./types.ts";

const FAKE = fileURLToPath(new URL("../../test/fakeToolServer.mjs", import.meta.url));
const program = (patch: Partial<ToolServerFields> = {}): ToolServerFields => ({ name: "notes", about: "When you need notes.", repos: null, agents: null, kind: "program", command: process.execPath, args: [FAKE], url: "", values: [], ...patch });

function setup(t: TestContext) {
  const home = tempHome();
  const db = openDb(join(home.dir, "db"));
  const secrets = new MemorySecrets();
  const changes = new Changes();
  const settings = new SettingsStore(db, changes, join(home.dir, "data"));
  t.after(() => {
    db.close();
    home.cleanup();
  });
  return { home, db, secrets, settings, servers: new ToolServers(db, secrets, settings, changes) };
}

test("a program: saved with its secret in the Keychain, really started, all its tools seen; nothing left running", async (t) => {
  const { db, secrets, servers } = setup(t);
  const saved = await servers.save(null, program({ name: "My Notes", values: [{ name: "WHO", secret: false, value: "me" }, { name: "API_KEY", secret: true, value: "very-secret-1" }] }));
  assert.deepEqual([saved.name, saved.on, saved.tested, saved.values[1]], ["my-notes", true, null, { name: "API_KEY", secret: true, value: null }]);
  assert.ok(!JSON.stringify(db.prepare("SELECT * FROM tool_servers").all()).includes("very-secret"));
  assert.deepEqual([...secrets.values.values()], ["very-secret-1"]);
  const { tested } = await servers.test(saved.id);
  assert.deepEqual([tested!.ok, tested!.message, tested!.tools], [true, "It works. 2 tools.", [{ name: "search_notes", about: "Finds notes." }, { name: "add_note", about: "Adds a note for me." }]]);

  // Keep the secret, change the rest: the old test no longer counts.
  const again = await servers.save(saved.id, { ...saved, about: "Other" });
  assert.deepEqual([again.tested, secrets.values.size], [null, 1]);
  assert.equal(((await servers.connection(saved.id)) as { env: Record<string, string> }).env.API_KEY, "very-secret-1");
  await servers.save(saved.id, { ...saved, values: [] });
  assert.equal(secrets.values.size, 0, "a value that was taken out leaves the Keychain");
  await servers.save(saved.id, program({ values: [{ name: "K", secret: true, value: "x" }] }));
  await servers.remove(saved.id);
  assert.deepEqual([servers.list().servers.length, secrets.values.size], [0, 0]);
  await servers.remove(saved.id);
  await assert.rejects(servers.test(saved.id), /not there any more/);
});

test("its uses in chats, with what went wrong; its tools stay known when it stops working", async (t) => {
  const { db, servers } = setup(t);
  const saved = await servers.save(null, program({ name: "my_notes" }));
  await servers.test(saved.id);
  servers.failed(saved.id, "It did not start.");
  const { tested } = servers.list().servers[0]!;
  assert.deepEqual([tested!.ok, tested!.message, tested!.tools.length], [false, "It did not start.", 2]);
  assert.deepEqual(servers.calls(saved.id), { calls: [], worked: 0, failed: 0 });
  db.exec("PRAGMA foreign_keys = OFF; INSERT INTO projects (id, title, root_path, created_at, updated_at) VALUES ('p', 'shop', '/x', 'a', 'a')");
  const columns = (db.prepare("PRAGMA table_info(threads)").all() as { name: string; notnull: number; dflt_value: string | null }[]).filter((c) => c.notnull && c.dflt_value === null && !["id", "title", "project_id"].includes(c.name)).map((c) => c.name);
  db.prepare(`INSERT INTO threads (id, title, project_id${columns.map((c) => `, ${c}`).join("")}) VALUES ('t', 'Look at notes', 'p'${columns.map(() => ", ''").join("")})`).run();
  const add = (n: number, tool: string, status: string, output: string | null) => db.prepare("INSERT INTO items (id, thread_id, position, type, status, payload_json, created_at, updated_at) VALUES (?, 't', ?, 'tool_call', ?, ?, ?, '')").run(`i${n}`, n, status, JSON.stringify({ tool, input: {}, output, truncated: false }), `2026-01-0${n}`);
  add(1, "mcp__my_notes__search_notes", "completed", "found");
  add(2, "mcp__my_notes__add_note", "failed", "<tool_use_error>No room left</tool_use_error>");
  add(3, "mcp__myxnotes__add_note", "failed", "of another one");
  const { calls, worked, failed } = servers.calls(saved.id);
  assert.deepEqual([worked, failed, calls.map((c) => [c.tool, c.state, c.problem, c.chat])], [1, 1, [["add_note", "failed", "No room left", "Look at notes"], ["search_notes", "worked", null, "Look at notes"]]]);
});

test("what goes wrong with a program is said, without its secrets", async (t) => {
  const { secrets, servers } = setup(t);
  const tried = async (patch: Partial<ToolServerFields>) => {
    const s = await servers.save(null, program(patch));
    const { tested } = await servers.test(s.id);
    await servers.remove(s.id);
    assert.equal(tested!.ok, false);
    return tested!.message;
  };
  assert.match(await tried({ command: "no-such-program-x" }), /not on this computer/);
  const stopped = await tried({ values: [{ name: "MODE", secret: false, value: "stops" }, { name: "API_KEY", secret: true, value: "very-secret-1" }] });
  assert.match(stopped, /stopped before it answered.*no access with …/);
  assert.match(await tried({ values: [{ name: "WHO", secret: false, value: "${NOT_SET_ANYWHERE}" }] }), /NOT_SET_ANYWHERE.* has no value on this computer/);
  process.env.MADE_UP_TOKEN = "Zq7wLm2xKp9rTv4bNc8s";
  t.after(() => void delete process.env.MADE_UP_TOKEN);
  const said = await tried({ args: [FAKE, "--token", "${MADE_UP_TOKEN}"] });
  assert.match(said, /^\$\{MADE_UP_TOKEN\} puts a password or key into the command.*add it as a secret value/);
  assert.ok(!said.includes("Zq7w"));
  await assert.rejects(listTools({ type: "stdio", command: process.execPath, args: [FAKE], env: { MODE: "silent" } }, 300), /did not answer in time/);
  const s = await servers.save(null, program({ values: [{ name: "K", secret: true, value: "x" }] }));
  secrets.values.clear();
  assert.match((await servers.test(s.id)).tested!.message, /K is not in the Keychain any more/);
});

test("an address: both kinds of answer, a key that is wrong, a wrong page, nobody there", async (t) => {
  const { servers } = setup(t);
  const child = spawn(process.execPath, [FAKE, "http"], { stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => child.kill());
  const port = await new Promise<string>((r) => child.stdout.once("data", (d) => r(String(d).trim())));
  const s = await servers.save(null, { ...program(), kind: "address", url: `http://127.0.0.1:${port}/mcp`, values: [{ name: "Authorization", secret: true, value: "Bearer good" }] });
  assert.deepEqual([s.command, s.args], ["", []]);
  assert.equal((await servers.test(s.id)).tested!.message, "It works. 2 tools.");
  const again = async (patch: Partial<ToolServerFields>) => (await servers.test((await servers.save(s.id, { ...s, ...patch })).id)).tested!.message;
  assert.match(await again({ url: `http://127.0.0.1:${port}/other` }), /no tool server at this address/);
  assert.match(await again({ values: [{ name: "Authorization", secret: true, value: "Bearer bad" }] }), /wants you to sign in/);
  assert.match(await again({ url: "http://127.0.0.1:1/mcp" }), /can't be reached/);
});

test("on per repo and per agent; off is off; the short list comes from the team's file", async (t) => {
  const { home, settings, servers } = setup(t);
  const team = join(home.dir, "team");
  mkdirSync(join(team, "global"), { recursive: true });
  writeFileSync(join(team, "global", "MCP.md"), "# Tools\n\n## notes\nThe team's notes.\nAsk here first.\n\n## linear\nTickets of the other team.\n\n## Not a name!\nx\n");
  settings.update({ teamRepo: team });
  const s = await servers.save(null, program({ about: "", repos: ["p1"], agents: ["tester"] }));
  assert.deepEqual(servers.list().notSetUp, [{ name: "linear", about: "Tickets of the other team." }]);
  assert.deepEqual(servers.forChat("p1", "tester").map((x) => [x.name, x.about]), [["notes", "The team's notes. Ask here first."]]);
  assert.deepEqual([servers.forChat("p2", "tester"), servers.forChat("p1", "reviewer")], [[], []]);
  assert.equal(servers.forChat("p1", null).length, 1, "a chat without an agent may use what is on for the repo");
  const { version } = servers.forChat("p1", null)[0]!;
  servers.turn(s.id, false);
  assert.deepEqual(servers.forChat("p1", "tester"), []);
  servers.turn(s.id, true);
  assert.notEqual(servers.forChat("p1", null)[0]!.version, version, "another process");
});

test("fields that can't work, or would show a secret, are refused with what to do", async (t) => {
  const { servers } = setup(t);
  const no = (patch: Record<string, unknown>, why: RegExp) => assert.rejects(servers.save(null, { ...program(), ...patch }), why);
  await no({ name: "9" }, /short name/);
  await no({ name: "jira" }, /already used by the app/);
  await no({ name: "plugin-notes" }, /can't start with plugin-/);
  await no({ command: "npx notes" }, /only the program/);
  await no({ command: "" }, /program to start/);
  await no({ args: ["--key", `sk-${"a1".repeat(15)}`] }, /looks like a password or key/);
  await no({ args: ["--token", "abcd12345678"] }, /looks like a password or key/);
  await no({ kind: "address", url: "http://notes.example.com/mcp" }, /https/);
  await no({ kind: "address", url: "https://me:pw@notes.example.com/mcp" }, /password or key/);
  await no({ values: [{ name: "API KEY", secret: true, value: "x" }] }, /can't be the name/);
  await no({ values: [{ name: "K", secret: true, value: null }] }, /Fill in K/);
  await no({ values: [{ name: "K", secret: true, value: "x\ny" }] }, /line break/);
  await no({ values: [{ name: "K", secret: false, value: "a" }, { name: "k", secret: false, value: "b" }] }, /same name/);
  await no({ repos: "all" }, /Reload the page/);
  await servers.save(null, program());
  await no({}, /already a tool called notes/);
});
