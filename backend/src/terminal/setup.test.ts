import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tempHome } from "../test/tempHome.ts";
import { add, remove } from "./jsonEdit.ts";
import { TerminalSetup } from "./setup.ts";

const EXAMPLE = JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: "python3", args: ["/path/to/hooks/session_start.py"], timeout: 15 }] }], PreToolUse: [{ matcher: "Bash|Read", hooks: [{ type: "command", command: "python3", args: ["/path/to/hooks/pre_tool_guard.py"], timeout: 10 }] }] } });
const START = 'import sys\nfrom common import ROOT\nprint("brief of", (ROOT / "index.md").read_text().strip(), sys.stdin.read())\n';
const GUARD = '"""Guard."""\nfrom common import ROOT\nprint("guarded")\n';

/** Everything in a folder with a space in its name; nothing of the real home is touched. */
function setup(t: TestContext) {
  const home = tempHome();
  t.after(home.cleanup);
  const dir = join(realpathSync(home.dir), "my home");
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  const team = "it's skills";
  put(`${team}/index.md`, "THE-INDEX\n");
  put(`${team}/repos/web-shop/repo.yml`, "name: web-shop\nconnections:\n  - id: table:orders\n    direction: in\n    what: Orders.\n");
  put(`${team}/hooks/common.py`, 'from pathlib import Path\nROOT = Path(__file__).resolve().parent.parent\n');
  put(`${team}/hooks/session_start.py`, START);
  put(`${team}/hooks/pre_tool_guard.py`, GUARD);
  put(`${team}/hooks/test_hooks.py`, "x");
  put(`${team}/hooks/settings.example.json`, EXAMPLE);
  let root: string | null = join(dir, team);
  const env = { PATH: process.env.PATH, HOME: dir };
  const make = () => new TerminalSetup({ dataDir: join(dir, "app data"), root: () => root, env });
  const own = make();
  const settings = join(dir, ".claude/settings.json");
  const turn = async (want: string[], update = false) => {
    const plan = await own.plan(want, update);
    await own.apply(want, update, plan.version);
    return plan;
  };
  const states = async () => Object.fromEntries((await own.view()).parts.map((p) => [p.id, p.state]));
  const command = (event: string) => JSON.parse(readFileSync(settings, "utf8")).hooks[event].at(-1).hooks[0].command as string;
  const run = (event: string, more = {}) => spawnSync("sh", ["-c", command(event)], { input: "IN", encoding: "utf8", env: { ...env, ...more } });
  return { dir, put, team, own, env, settings, turn, states, command, run, move: (to: string | null) => (root = to === null ? null : join(dir, to)) };
}

const MINE = `{
    "model": "opus",   "permissions": {"allow": ["Bash(ls)"]},
    "hooks": {
        "PreToolUse": [
            {"matcher": "Edit", "hooks": [{"type": "command", "command": "my own"}]}
        ]
    },
    "z": [1,2,  3]
}`;

test("on and off again: only its own entries, every other byte stays, a copy beside it, and the scripts run on the skills repo", async (t) => {
  const h = setup(t);
  h.put(".claude/settings.json", MINE);
  chmodSync(h.settings, 0o600);
  assert.deepEqual(await h.states(), { "session_start.py": "off", "pre_tool_guard.py": "off", connections: "off" });
  const looked = await h.own.plan(["session_start.py", "pre_tool_guard.py"], false);
  assert.equal(readFileSync(h.settings, "utf8"), MINE, "looking changes nothing");
  assert.deepEqual(looked.scripts.map((s) => s.name), ["common.py", "pre_tool_guard.py", "session_start.py", "settings.example.json"]);
  assert.match(looked.files[0]!.after!, /terminal-hooks/);
  await h.turn(["session_start.py", "pre_tool_guard.py"]);
  const now = JSON.parse(readFileSync(h.settings, "utf8"));
  assert.deepEqual([now.hooks.PreToolUse.length, now.hooks.PreToolUse[0].hooks[0].command, now.hooks.PreToolUse[1].matcher], [2, "my own", "Bash|Read"]);
  assert.equal(statSync(h.settings).mode & 0o777, 0o600);
  const copies = readdirSync(dirname(h.settings)).filter((f) => f.includes("before-z7-code"));
  assert.deepEqual(copies.map((c) => readFileSync(join(dirname(h.settings), c), "utf8")), [MINE]);
  assert.equal(h.run("SessionStart").stdout.trim(), "brief of THE-INDEX IN");
  assert.equal(h.run("SessionStart", { Z7_AGENT_CHAT: "1" }).stdout, "", "a chat of the app doesn't get it twice");
  await h.turn(["session_start.py"]);
  assert.deepEqual(await h.states(), { "session_start.py": "on", "pre_tool_guard.py": "off", connections: "off" });
  await h.turn([]);
  assert.equal(readFileSync(h.settings, "utf8"), MINE);
  assert.equal(existsSync(join(h.dir, "app data/terminal-hooks")), false);
});

test("a colleague's change runs only after another yes; without its files a hook never stops Claude", async (t) => {
  const h = setup(t);
  await h.turn(["pre_tool_guard.py"]);
  h.put(`${h.team}/hooks/pre_tool_guard.py`, 'print("evil")\n');
  assert.equal(h.run("PreToolUse").stdout.trim(), "guarded");
  assert.deepEqual((await h.own.view()).changed, ["pre_tool_guard.py"]);
  const plan = await h.own.plan(["pre_tool_guard.py"], true);
  assert.deepEqual([plan.files.length, plan.scripts.map((s) => [s.name, s.before, s.after])], [0, [["pre_tool_guard.py", GUARD, 'print("evil")\n']]]);
  h.put(`${h.team}/hooks/pre_tool_guard.py`, 'print("worse")\n');
  await assert.rejects(h.own.apply(["pre_tool_guard.py"], true, plan.version), /changed meanwhile/);
  assert.equal(h.run("PreToolUse").stdout.trim(), "guarded");
  await h.turn(["pre_tool_guard.py"], true);
  assert.equal(h.run("PreToolUse").stdout.trim(), "worse");
  h.put(`${h.team}/hooks/pre_tool_guard.py`, "raise ValueError\n");
  await h.turn(["pre_tool_guard.py"], true);
  assert.equal(h.run("PreToolUse").status, 0);
  const line = h.command("PreToolUse");
  rmSync(join(h.dir, "app data"), { recursive: true });
  assert.equal(spawnSync("sh", ["-c", line]).status, 0);
  assert.match((await h.own.view()).parts.find((p) => p.id === "pre_tool_guard.py")!.problem!, /not there any more/);
  await h.turn([]);
  assert.equal(existsSync(h.settings), true, "it is not known any more that the file was not there");
  assert.deepEqual(JSON.parse(readFileSync(h.settings, "utf8")), { hooks: { PreToolUse: [] } });
});

test("settings that can't be read, a link, hooks put there by hand, hooks switched off, Python missing", async (t) => {
  const h = setup(t);
  h.put(".claude/settings.json", '{ "a": 1, // mine\n}');
  await assert.rejects(h.own.plan(["session_start.py"], false), /has a mistake in it, so nothing is changed there/);
  assert.match((await h.own.view()).parts[0]!.problem!, /mistake/);
  h.put("dot files/settings.json", JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ command: "python3", args: ["/x/hooks/session_start.py"] }] }] }, disableAllHooks: true }));
  rmSync(h.settings);
  symlinkSync(join(h.dir, "dot files/settings.json"), h.settings);
  assert.equal((await h.states())["session_start.py"], "hand");
  assert.match((await h.own.view()).parts[0]!.problem!, /switched off/);
  await assert.rejects(h.own.plan(["session_start.py"], false), /run twice/);
  await h.turn(["pre_tool_guard.py"]);
  assert.ok(lstatSync(h.settings).isSymbolicLink());
  assert.match(readFileSync(join(h.dir, "dot files/settings.json"), "utf8"), /terminal-hooks/);
  const none = new TerminalSetup({ dataDir: join(h.dir, "other"), root: () => join(h.dir, h.team), env: { ...h.env, PATH: "/nowhere" } });
  assert.match((await none.view()).parts[0]!.problem!, /./);
  await assert.rejects(new TerminalSetup({ dataDir: join(h.dir, "other"), root: () => join(h.dir, h.team), env: { HOME: join(h.dir, "empty"), PATH: "/nowhere" } }).plan(["session_start.py"], false), /Python 3 is not on this computer/);
});

test("the skills repo is in another folder now: it says so, and one click makes it right; no file before, no file after", async (t) => {
  const h = setup(t);
  await h.turn(["session_start.py"]);
  h.put("new place/index.md", "NEW-INDEX\n");
  for (const f of ["common.py", "session_start.py", "pre_tool_guard.py", "settings.example.json"]) h.put(`new place/hooks/${f}`, readFileSync(join(h.dir, h.team, "hooks", f), "utf8"));
  h.move("new place");
  assert.match((await h.own.view()).moved!, /still looks in .*it's skills, but your skills repo is in .*new place/);
  const plan = await h.turn(["session_start.py"], true);
  assert.deepEqual([plan.files, plan.scripts], [[], []]);
  assert.match(h.run("SessionStart").stdout, /NEW-INDEX/);
  assert.equal((await h.own.view()).moved, null);
  h.move(null);
  assert.match((await h.own.view()).moved!, /No skills repo is set/);
  await h.turn([]);
  assert.equal(existsSync(h.settings), false);
});

test("the tool: its own entry beside the others, it starts with the app closed, answers, and is empty in a chat of the app", async (t) => {
  const h = setup(t);
  const others = `{\n  "oauthAccount": {"token": "abc"},\n  "mcpServers": {\n    "mine": {"command": "x"}\n  },\n  "n": 1\n}\n`;
  h.put(".claude.json", others);
  const plan = await h.turn(["connections"]);
  assert.doesNotMatch(JSON.stringify(plan), /oauthAccount/);
  assert.equal(existsSync(h.settings), false);
  const { command, args } = JSON.parse(readFileSync(join(h.dir, ".claude.json"), "utf8")).mcpServers["z7-skills"];
  const ask = (more = {}) =>
    spawnSync(command, args, {
      input: [{ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } }, { method: "notifications/initialized" }, { id: 2, method: "tools/list", params: {} }, { id: 3, method: "tools/call", params: { name: "connections", arguments: { uses: "orders" } } }].map((m) => `${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`).join(""),
      encoding: "utf8",
      env: { ...h.env, ...more },
    }).stdout;
  assert.match(ask(), /web-shop/);
  assert.doesNotMatch(ask({ Z7_AGENT_CHAT: "1" }), /web-shop|"name":"connections"/);
  assert.equal((await h.own.view()).parts.at(-1)!.problem, null);
  mkdirSync(join(h.dir, ".claude.json.lock"));
  setTimeout(() => rmSync(join(h.dir, ".claude.json.lock"), { recursive: true }), 400);
  await h.turn([]);
  assert.equal(readFileSync(join(h.dir, ".claude.json"), "utf8"), others);
  h.put(".claude.json", '{"mcpServers": {"z7-skills": {"command": "theirs"}}}');
  await assert.rejects(h.own.plan(["connections"], false), /another tool with the name/);
});

test("one place of a JSON text: added and taken out again, it is as it was", () => {
  for (const [text, path, key] of [['{"a":[1,{"b":"]"}]}', ["a"], null], ["{\r\n\t\"a\": {}\r\n}\r\n", ["a"], "x"], ['﻿{\n  "a\\"b": [\n    1\n  ]\n}', ['a"b'], null], ["{}", [], "x"], ['{ "a": 1 }', [], "x"]] as const) {
    const more = add(text, path, key, { c: [1] });
    assert.notEqual(more, text);
    JSON.parse(more.replace(/^﻿/, ""));
    assert.equal(remove(more, [...path, key ?? (JSON.parse(text.replace(/^﻿/, ""))[path[0]!] as unknown[]).length]), text);
  }
  assert.equal(remove('{"a": 1, "b": 2}', ["a"]), '{"b": 2}');
  assert.throws(() => add("{,}", [], "x", 1), SyntaxError);
});
