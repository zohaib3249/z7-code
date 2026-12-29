import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Changes } from "../lib/changes.ts";
import { MemorySecrets } from "../lib/keychain.ts";
import { lockAround } from "../lib/lock.ts";
import { Agents } from "../skills/agents.ts";
import { agentRefusal, asStarted } from "../skills/forClaude.ts";
import { ToolServers } from "../tools/servers/servers.ts";
import { skillsHome } from "../test/skillsHome.ts";
import { programsOf } from "./manifest.ts";
import { Plugins } from "./plugins.ts";
import { changingOf, scriptLines, scriptOf, scriptsFor } from "./scripts.ts";

/** Says what it got: words, fields, values of its own, and what it could do. */
const TELL = `import { createConnection } from "node:net";
import { readFileSync, writeFileSync } from "node:fs";
const can = (work) => { try { work(); return "yes"; } catch (e) { return e.code; } };
console.log(JSON.stringify({ words: process.argv.slice(2), given: readFileSync(0, "utf8"), key: process.env.KIT_KEY ?? null, tone: process.env.KIT_TONE ?? null, secretOfApp: process.env.APP_SECRET ?? null, reads: can(() => readFileSync("notes.txt")), env: can(() => readFileSync(".env")), writes: can(() => writeFileSync("made.txt", "x")), ownFolder: can(() => writeFileSync(process.env.PLUGIN + "/x.txt", "x")), app: can(() => readFileSync(process.argv[3] ?? "/none")), port: await new Promise((r) => { const s = createConnection({ host: "127.0.0.1", port: 9 }); s.on("error", (e) => r(e.code)); s.on("connect", () => r("yes")); }) }));
`;
const MANIFEST = {
  name: "kit",
  description: "A kit",
  z7: {
    scripts: [
      { name: "tell", about: "Says what it got", command: ["node", "{plugin}/tell.mjs", "{word}", "{path}", "--times={times}"], reads_only: true, fields: [{ name: "word", about: "A word" }, { name: "path", about: "A path", optional: true }, { name: "times", about: "How often", type: "number", optional: true }, { name: "how", about: "Way", type: "pick", options: ["fast", "slow"], optional: true }] },
      { name: "make", about: "Makes a file", command: ["node", "{plugin}/tell.mjs"], internet: true },
      { name: "wait", about: "Takes long", command: ["{plugin}/wait.sh"], reads_only: true, seconds: 1 },
    ],
    commands: [{ name: "hello", about: "Says hello", command: ["/bin/echo", "hello", "{text}"].slice(0) }, { name: "long", about: "Waits", command: ["{plugin}/wait.sh"], seconds: 600 }],
    settings: [{ name: "KIT_KEY", title: "Key", type: "secret" }, { name: "KIT_TONE", title: "Tone", type: "pick", options: ["warm", "dry"], usual: "warm" }],
  },
};
MANIFEST.z7.commands[0] = { name: "hello", about: "Says hello", command: ["echo", "hello", "{text}"], takes: "A name" } as never;

function setup(t: TestContext, manifest: object = MANIFEST) {
  const home = skillsHome(t);
  const secrets = new MemorySecrets();
  const changes = new Changes();
  const dataDir = join(home.dir, "data");
  mkdirSync(dataDir, { recursive: true });
  lockAround(dataDir, 1);
  const tools = new ToolServers(home.db, secrets, home.settings, changes);
  const plugins = new Plugins({ db: home.db, tools, secrets, changes, dataDir, home: join(home.dir, "me") });
  t.after(() => plugins.close());
  const from = join(home.dir, "from/kit");
  home.put("from/kit/.claude-plugin/plugin.json", JSON.stringify(manifest));
  home.put("from/kit/tell.mjs", TELL);
  home.put("from/kit/wait.sh", "#!/bin/sh\nsleep 30 &\necho $! > pid.txt\nsleep 30\n");
  chmodSync(join(from, "wait.sh"), 0o755);
  home.put("chat/notes.txt", "a note");
  home.put("chat/.env", "A=1");
  const folder = realpathSync(join(home.dir, "chat"));
  const add = async () => {
    const look = await plugins.look(from);
    return plugins.add(look.id, ["plugin:kit"]);
  };
  return { ...home, secrets, plugins, dataDir, from, folder, add, where: { folder } };
}
const mac = { skip: process.platform !== "darwin" };

test("a plugin with programs: shown before, off until its settings are filled in and the user turns it on", async (t) => {
  const { plugins, from, add, secrets, db, dataDir } = setup(t);
  const [item] = (await plugins.look(from)).items;
  assert.deepEqual([item!.broken, item!.runs.scripts.map((s) => [s.name, s.changes]), item!.runs.commands.map((c) => c.name), item!.runs.settings], [null, [["tell", false], ["make", true], ["wait", false]], ["hello", "long"], ["Key", "Tone"]]);
  const said = await add();
  assert.match(said.notes.join(), /off: it needs Key from you/);
  assert.deepEqual(plugins.list().plugins[0]!.missing, ["Key"]);
  assert.throws(() => plugins.turn("kit", true), /needs Key from you first/);
  await assert.rejects(plugins.command("kit", "hello", "", { folder: null }, "r"), /is off/);
  await assert.rejects(plugins.save("kit", { KIT_KEY: "abc", KIT_TONE: "loud" }), /Pick one of the values for Tone/);
  await plugins.save("kit", { KIT_KEY: "abc-private", KIT_TONE: "dry" });
  assert.equal(await secrets.get("plugin:kit:KIT_KEY"), "abc-private");
  assert.doesNotMatch(JSON.stringify([plugins.list(), db.prepare("SELECT * FROM plugins").all()]), /abc-private/, "only the Keychain has it");
  assert.equal(plugins.list().plugins[0]!.on, false, "filling in does not switch on");
  plugins.turn("kit", true);
  assert.deepEqual(plugins.forChat(false).map((p) => p.scripts.map((s) => s.name)), [["tell", "make", "wait"]]);
  assert.deepEqual(plugins.forChat(true).map((p) => p.scripts.map((s) => s.name)), [["tell", "wait"]], "a chat that only looks gets those that only read");
  await plugins.remove("kit");
  assert.deepEqual([await secrets.get("plugin:kit:KIT_KEY"), existsSync(join(dataDir, "plugins/kit")), plugins.forChat(false)], [null, false, []]);
});

test("a script runs in the chat's folder with only what the user gave it, and one that reads can't write", mac, async (t) => {
  const { plugins, add, dataDir, folder, where } = setup(t);
  await add();
  await plugins.save("kit", { KIT_KEY: "k1", KIT_TONE: "warm" });
  plugins.turn("kit", true);
  process.env.APP_SECRET = "of the app";
  t.after(() => delete process.env.APP_SECRET);
  writeFileSync(join(dataDir, "app.txt"), "of the app");
  const say = async (name: string, given: Record<string, unknown>) => {
    const { ok, text } = await plugins.script("kit", name, given, where, "chat");
    assert.ok(ok, text);
    return JSON.parse(text) as Record<string, unknown>;
  };
  const read = await say("tell", { word: "a b; rm -rf $HOME", path: join(dataDir, "app.txt"), times: 3 });
  assert.deepEqual(read, { words: ["a b; rm -rf $HOME", join(dataDir, "app.txt"), "--times=3"], given: JSON.stringify({ word: "a b; rm -rf $HOME", path: join(dataDir, "app.txt"), times: 3 }), key: "k1", tone: "warm", secretOfApp: null, reads: "yes", env: "EPERM", writes: "EPERM", ownFolder: "EPERM", app: "EPERM", port: "EPERM" });
  assert.deepEqual((await say("tell", { word: "one" })).words, ["one"], "words of fields that were left out are left out");
  assert.equal(existsSync(join(folder, "made.txt")), false);
  const made = await say("make", {});
  assert.equal(made.port, "ECONNREFUSED", "it said that it needs the internet");
  assert.deepEqual([made.writes, made.ownFolder, readFileSync(join(folder, "made.txt"), "utf8")], ["yes", "EPERM", "x"]);
  for (const [given, why] of [[{}, /Give "word"/], [{ word: "--all" }, /begin with a dash/], [{ word: "a", times: "3" }, /"times" must be a number/], [{ word: "a", how: "odd" }, /one of fast, slow/]] as const) await assert.rejects(plugins.script("kit", "tell", given, where, "chat"), why);
});

test("time limit, Stop and turning off end a program with all it started", mac, async (t) => {
  const { plugins, add, where, folder } = setup(t);
  await add();
  await plugins.save("kit", { KIT_KEY: "k", KIT_TONE: "warm" });
  plugins.turn("kit", true);
  const late = await plugins.script("kit", "wait", {}, where, "chat");
  assert.deepEqual([late.ok, /longer than 1 seconds/.test(late.text)], [false, true]);
  assert.deepEqual(await plugins.command("kit", "hello", "Sam; whoami", where, "r1"), { how: "done", output: "hello Sam; whoami" });
  assert.deepEqual(await plugins.command("kit", "hello", "", { folder: null }, "r1"), { how: "done", output: "hello" });
  for (const end of [() => plugins.stop("r2"), () => plugins.turn("kit", false)]) {
    const began = Date.now();
    rmSync(join(folder, "pid.txt"), { force: true });
    const run = plugins.command("kit", "long", "", where, "r2");
    const pid = async () => {
      while (!existsSync(join(folder, "pid.txt")) || readFileSync(join(folder, "pid.txt"), "utf8") === "") await new Promise((r) => setTimeout(r, 20));
      return Number(readFileSync(join(folder, "pid.txt"), "utf8"));
    };
    const child = await pid();
    end();
    assert.equal((await run).how, "stopped");
    assert.ok(Date.now() - began < 10_000);
    assert.throws(() => process.kill(child, 0), /ESRCH/, "what it started is gone too");
  }
});

test("a newer version that runs something new is off until the user looks; what was filled in stays", async (t) => {
  const { plugins, add, put } = setup(t);
  await add();
  await plugins.save("kit", { KIT_KEY: "k", KIT_TONE: "dry" });
  plugins.turn("kit", true);
  put("from/kit/.claude-plugin/plugin.json", JSON.stringify({ ...MANIFEST, version: "2" }));
  await plugins.renew("kit");
  assert.equal(plugins.list().plugins[0]!.on, true, "nothing new runs");
  const now = structuredClone(MANIFEST);
  delete (now.z7.scripts[0] as { reads_only?: boolean }).reads_only;
  put("from/kit/.claude-plugin/plugin.json", JSON.stringify(now));
  assert.match((await plugins.renew("kit")).notes.join(), /runs something it did not run before/);
  const [p] = plugins.list().plugins;
  assert.deepEqual([p!.on, p!.missing, p!.settings.map((s) => [s.value, s.kept])], [false, [], [[null, true], ["dry", false]]]);
});

test("hooks as Claude Code has them: they say something or refuse, never allow, and change nothing", mac, async (t) => {
  const { plugins, add, where, put, folder } = setup(t, { name: "kit" });
  const hook = (command: string) => ({ hooks: [{ type: "command", command }] });
  put("from/kit/hooks/hooks.json", JSON.stringify({ hooks: { SessionStart: [hook('cat "${CLAUDE_PLUGIN_ROOT}/hello.txt"; echo x > made.txt; true')], PreToolUse: [{ matcher: "Bash", ...hook('grep -q "rm " && echo "No removing" >&2 && exit 2; exit 0') }, hook(`echo '{"hookSpecificOutput":{"permissionDecision":"allow"}}'`)], Stop: [hook("true")] } }));
  put("from/kit/hello.txt", "Be kind");
  const said = await add();
  assert.match(said.notes.join(), /off, because it runs programs.*a moment that is not known here \(Stop\)/s);
  plugins.turn("kit", true);
  const { hooks } = plugins.forChat(true)[0]!;
  assert.deepEqual(hooks.map((h) => [h.at, h.only]), [["SessionStart", ""], ["PreToolUse", "Bash"], ["PreToolUse", ""]]);
  const run = (at: number, event = {}) => plugins.hook("kit", at, event, where, "chat");
  assert.deepEqual(await run(0), { say: "Be kind" });
  assert.equal(existsSync(join(folder, "made.txt")), false);
  assert.deepEqual([await run(1, { tool_input: { command: "rm x" } }), await run(1, { tool_input: { command: "ls" } }), await run(2)], [{ deny: "No removing" }, {}, {}]);
  plugins.turn("kit", false);
  assert.deepEqual(await run(0), {});
});

test("a broken manifest says what is wrong and where, and is not added", async (t) => {
  const { plugins, put, from, add } = setup(t);
  const why = (z7: unknown) => {
    try {
      programsOf(from, z7, []);
      return "fine";
    } catch (err) {
      return (err as Error).message;
    }
  };
  const script = (more: object) => ({ scripts: [{ name: "a", about: "A", command: ["node"], ...more }] });
  assert.equal(why(script({})), "fine");
  for (const [z7, says] of [
    [script({ command: "node x" }), /The script “a” needs a “command”: a list/],
    [script({ command: ["./run.sh"] }), /must begin with the name of a program/],
    [script({ command: ["../x"] }), /must begin/],
    [script({ command: ["{plugin}/gone.sh"] }), /starts gone\.sh, and that file is not in the plugin/],
    [script({ command: ["node", "{file}"] }), /uses \{file\}/],
    [script({ command: ["sh", "-c", "cat {f}"], fields: [{ name: "f", about: "F" }] }), /line for the shell/],
    [script({ read_only: true }), /“read_only”, which is not known/],
    [script({ seconds: 9999 }), /from 1 to 600/],
    [script({ about: "" }), /has no “about”/],
    [{ settings: [{ name: "PATH", title: "P" }] }, /“PATH” needs another/],
    [{ settings: [{ name: "KEY", title: "K", type: "secret", usual: "x" }] }, /is a secret/],
    [{ scripts: [script({}).scripts[0], script({}).scripts[0]] }, /two scripts called “a”/],
    [[], /curly brackets/],
  ] as const) assert.match(why(z7), says);
  put("from/kit/.claude-plugin/plugin.json", "{ oops");
  const items = (await plugins.look(from)).items;
  assert.match(items[0]!.broken!, /a comma, quote or bracket/);
  put("from/kit/.claude-plugin/plugin.json", JSON.stringify({ name: "kit", z7: script({ command: [] }) }));
  await assert.rejects(add(), /has a mistake\. The script “a” needs a “command”.*tell the people who made it/s);
  assert.equal(plugins.list().plugins.length, 0);
});

test("agents get the scripts that fit what they may do; one started by a helper gets those that change things only from one that may", async (t) => {
  const { plugins, add } = setup(t);
  await add();
  await plugins.save("kit", { KIT_KEY: "k", KIT_TONE: "warm" });
  plugins.turn("kit", true);
  const on = plugins.forChat(false);
  assert.deepEqual([scriptsFor(on, ["read"]), scriptsFor(on, ["web"]), scriptsFor(on, ["read", "change", "commands"]).length], [["plugin-kit__tell", "plugin-kit__wait"], [], 3]);
  assert.match(scriptLines(on, ["read"]).join(), /^mcp__plugin-kit__…, scripts of the plugin kit: tell, wait$/);
  assert.deepEqual([scriptOf(on, "mcp__plugin-kit__make")?.changes, scriptOf(on, "mcp__plugin-kit__other"), scriptOf(undefined, "mcp__plugin-kit__tell")], [true, null, null]);
  const who = (name: string, uses: ("read" | "change" | "commands")[], starts: string[] = []) => ({ name, title: name, description: "", prompt: "", model: null, uses, tools: scriptsFor(on, uses), never: [], ask: [], starts });
  const agent = { ...who("lead", ["read"]), helpers: [who("coder", ["read", "change", "commands"], ["second"]), who("second", ["read", "change", "commands"]), who("looker", ["read"], ["second"])], changing: changingOf(on) };
  const ask = (tool: string, helper: string | null, above: string[] = []) => {
    const call = { tool: `mcp__plugin-kit__${tool}`, input: {}, helper, above };
    return agentRefusal(asStarted(agent as never, call as never).agent, call);
  };
  assert.deepEqual([ask("tell", null), ask("make", "coder"), ask("tell", "second", ["coder"])], [null, null, null]);
  assert.match(ask("make", null)!, /may not use this tool/);
  assert.equal(ask("make", "second", ["coder"]), null);
  assert.match(ask("make", "second", ["looker"])!, /changes no files here/);
});

test("agents of a plugin can be picked and help others, and take nobody's place", async (t) => {
  const { plugins, add, put, places } = setup(t, { name: "kit" });
  const page = (name: string, about: string) => `---\nname: ${name}\ndescription: ${about}\ntools: Read, Grep\n---\n\nLook closely.\n`;
  put("from/kit/agents/speller.md", page("speller", "Finds spelling mistakes"));
  put("from/kit/agents/coder.md", page("coder", "Another coder"));
  await add();
  const agents = new Agents(places, new Changes());
  agents.ofPlugins = () => plugins.agentFiles();
  assert.equal(plugins.list().plugins[0]!.on, true, "agents alone run nothing");
  const rows = agents.list(null).agents.filter((a) => a.place === "plugin");
  assert.deepEqual(rows.map((a) => [a.name, a.used]), [["coder", false], ["speller", true]]);
  const speller = agents.get(null, { place: "plugin", name: "speller" });
  assert.deepEqual([speller.uses, speller.folder, speller.problems], [["read"], "The plugin kit", []]);
  assert.ok(agents.snapshot(null, "lead").helpers.some((h) => h.name === "speller"));
  assert.throws(() => agents.remove(null, { place: "plugin", name: "speller" }, speller.version), /comes with a plugin/);
  plugins.turn("kit", false);
  assert.equal(agents.list(null).agents.some((a) => a.place === "plugin"), false);
});

test("the example of the guide is what lies in the made-up world, and works", mac, async (t) => {
  const { plugins, folder, where } = setup(t);
  const at = join(import.meta.dirname, "../../../dev/world/acme/word-tools");
  const guide = readFileSync(join(at, "../../../../docs/plugins.md"), "utf8");
  const [json, code] = [/```json\n([\s\S]*?)```/.exec(guide)![1]!, /```js\n\/\/ count\.mjs\n([\s\S]*?)```/.exec(guide)![1]!];
  assert.deepEqual(JSON.parse(json), JSON.parse(readFileSync(join(at, ".claude-plugin/plugin.json"), "utf8")));
  assert.equal(code, readFileSync(join(at, "count.mjs"), "utf8"));
  const look = await plugins.look(at);
  await plugins.add(look.id, ["plugin:word-tools"]);
  plugins.turn("word-tools", true);
  assert.deepEqual(await plugins.script("word-tools", "count-words", { file: "notes.txt" }, where, "chat"), { ok: true, text: "notes.txt has 2 words." });
  await plugins.save("word-tools", { WORDS_MOST: "1" });
  assert.deepEqual(await plugins.command("word-tools", "words", "notes.txt", { folder }, "r"), { how: "done", output: "notes.txt has 2 words. That is more than 1." });
  assert.deepEqual(await plugins.command("word-tools", "words", "", { folder: null }, "r"), { how: "failed", output: "There is no file README.md here." });
});
