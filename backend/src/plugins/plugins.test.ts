import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { Changes } from "../lib/changes.ts";
import { MemorySecrets } from "../lib/keychain.ts";
import { RepoMap } from "../rules/repoMap.ts";
import { skillsHome } from "../test/skillsHome.ts";
import { SkillFiles } from "../skills/skillFiles.ts";
import { pickedText } from "../skills/picked.ts";
import { soloSkills } from "../skills/solo.ts";
import { ToolServers } from "../tools/servers/servers.ts";
import { nameOf, pasted, toFields, toolsIn } from "./mcpText.ts";
import { Plugins } from "./plugins.ts";
import { pointsAt } from "./source.ts";

const skill = (about: string, body = "Do it.") => `---\nname: x\ndescription: ${about}\n---\n\n${body}\n`;

function setup(t: TestContext) {
  const home = skillsHome(t);
  const secrets = new MemorySecrets();
  const changes = new Changes();
  const dataDir = join(home.dir, "data");
  mkdirSync(dataDir, { recursive: true });
  const tools = new ToolServers(home.db, secrets, home.settings, changes);
  const plugins = new Plugins({ db: home.db, tools, secrets, changes, dataDir, home: join(home.dir, "me"), protocols: "file" });
  t.after(() => plugins.close());
  const skills = new SkillFiles(home.places, new RepoMap(home.places), plugins);
  home.put("from/kit/.claude-plugin/plugin.json", JSON.stringify({ name: "kit", description: "A kit", version: "1.2.0", hooks: "./hooks.json" }));
  home.put("from/kit/skills/draw/SKILL.md", skill("Drawing", "Run ${CLAUDE_PLUGIN_ROOT}/bin/draw.sh and data/list.txt"));
  home.put("from/kit/shared/list.txt", "one");
  symlinkSync("../../shared", join(home.dir, "from/kit/skills/draw/data"));
  symlinkSync(join(home.dir, "outside"), join(home.dir, "from/kit/skills/draw/away"));
  home.put("outside/private.txt", "no");
  home.put("from/kit/commands/ship.md", "---\ndescription: Ship it\nallowed-tools: Bash(*)\n---\n\nShip $ARGUMENTS\n");
  home.put("from/kit/.mcp.json", JSON.stringify({ mcpServers: { boards: { command: "${CLAUDE_PLUGIN_ROOT}/bin/boards", args: ["--fast"], env: { BOARDS_KEY: "${NOT_SET_ANYWHERE}", LEVEL: "2" } } } }));
  return { ...home, tools, secrets, plugins, skills, dataDir };
}

test("a plugin from a folder: its skills, commands and tools are here, what starts by itself is not, and all goes with it", async (t) => {
  const { plugins, skills, tools, dir, dataDir } = setup(t);
  const look = await plugins.look(join(dir, "from/kit"));
  assert.deepEqual(look.items.map((i) => [i.key, i.skills, i.tools, i.here]), [["plugin:kit", ["draw", "ship"], ["boards"], false], ["skill:draw", ["draw"], [], false]]);
  assert.match(look.items[0]!.left.join(), /hooks/);

  const said = await plugins.add(look.id, ["plugin:kit"]);
  assert.deepEqual(said.added, ["kit"]);
  assert.match(said.notes.join(" "), /BOARDS_KEY from you/);
  assert.match(said.notes.join(" "), /kit is off, because it runs programs/);
  assert.deepEqual([plugins.list().plugins[0]!.on, skills.used(null).length, tools.forChat("any", null).length], [false, 0, 0], "nothing of it runs before the user says so");
  plugins.turn("kit", true);
  const root = join(dataDir, "plugins/kit");
  assert.equal(readFileSync(join(root, "skills/draw/data/list.txt"), "utf8"), "one", "a link inside the plugin comes along");
  assert.equal(existsSync(join(root, "skills/draw/away")), false, "one that leads out does not");

  const used = skills.used(null).map((s) => [s.name, s.plugin]);
  assert.deepEqual(used, [["draw", "kit"], ["ship", "kit"]]);
  const given = readFileSync(join(skills.plugin(null, join(dir, "copies"))!, "skills/draw/SKILL.md"), "utf8");
  assert.ok(given.includes(`Run ${root}/bin/draw.sh`));
  assert.doesNotMatch(readFileSync(join(root, "skills/ship/SKILL.md"), "utf8"), /ARGUMENTS|allowed-tools/);

  const [server] = tools.list().servers;
  assert.deepEqual([server!.name, server!.on, server!.command, server!.plugin], ["boards", false, `${root}/bin/boards`, "kit"]);
  assert.deepEqual(await tools.missing(server!.id), ["BOARDS_KEY"]);
  const { id, on: _, tested: __, plugin: ___, ...fields } = server!;
  await tools.save(id, { ...fields, values: fields.values.map((v) => (v.name === "BOARDS_KEY" ? { ...v, value: "abc" } : v)) });
  assert.equal(tools.forChat("any", null).length, 1, "filled in: it is on");

  plugins.turn("kit", false);
  assert.deepEqual([skills.used(null).length, tools.forChat("any", null).length], [0, 0]);
  plugins.turn("kit", true);
  await plugins.remove("kit");
  assert.deepEqual([skills.used(null).length, tools.list().servers.length, existsSync(root)], [0, 0, false]);
});

test("a list of plugins in a repo: one inside it, and one that lies in a repo of its own at a commit", async (t) => {
  const { plugins, put, dir, skills } = setup(t);
  const repo = (name: string) => {
    const at = join(dir, name);
    const run = (...args: string[]) => execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@b.c", ...args], { cwd: at, encoding: "utf8" }).trim();
    run("init", "-q");
    run("add", "-A");
    run("commit", "-qm", "x");
    return { url: `file://${at}`, sha: run("rev-parse", "HEAD") };
  };
  put("other/tool/skills/far/SKILL.md", skill("Far away"));
  const other = repo("other");
  put("market/.claude-plugin/marketplace.json", JSON.stringify({ name: "m", plugins: [{ name: "near", source: "./near", description: "Near" }, { name: "far", description: "Far", source: { source: "git-subdir", url: other.url, path: "tool", sha: other.sha } }, { name: "odd", source: { source: "npm", package: "x" } }, { name: "out", source: "../outside" }] }));
  put("market/near/skills/close/SKILL.md", skill("Close by"));
  const market = repo("market");
  const look = await plugins.look(`${market.url}.git`).catch((e: Error) => e.message);
  assert.equal(typeof look, "string", "only addresses people use are taken as a repo");
  const at = await plugins.look(join(dir, "market"));
  assert.deepEqual(at.items.map((i) => [i.key, i.skills]), [["plugin:near", ["close"]], ["plugin:far", null], ["skill:close", ["close"]]]);
  await plugins.add(at.id, ["plugin:near", "plugin:far"]);
  assert.deepEqual(skills.used(null).map((s) => s.name), ["close", "far"]);

  // Added again it is the newer one, and there is still one of it.
  put("market/near/skills/close/SKILL.md", skill("Closer"));
  await plugins.renew("near");
  assert.equal(skills.used(null).find((s) => s.name === "close")!.description, "Closer");
  assert.equal(plugins.list().plugins.length, 2);
  await assert.rejects(plugins.add("old", ["x"]), /Look again/);
});

test("what the user's Claude Code has is offered, without the keys of its tools, until it is here", async (t) => {
  const { plugins, put, dir, tools, secrets } = setup(t);
  put("me/.claude/plugins/installed_plugins.json", JSON.stringify({ version: 2, plugins: { "kit@m": [{ scope: "user", installPath: join(dir, "from/kit") }], "gone@m": [{ installPath: "/nowhere" }] } }));
  put("me/.claude/skills/notes/SKILL.md", skill("Notes"));
  put("me/.claude.json", JSON.stringify({ mcpServers: { linear: { type: "http", url: "https://mcp.linear.app/mcp", headers: { Authorization: "Bearer very-private" } }, dig: { command: "dig-mcp", env: { DIG_PATH: "/opt/dig/bin", DIG_MODE: "", } } } }));
  assert.deepEqual(plugins.list().found.map((f) => f.key), ["plugin:kit", "skill:notes", "tool:linear", "tool:dig"]);
  await plugins.addFound("skill:notes");
  const said = await plugins.addFound("tool:linear");
  assert.match(said.notes.join(), /needs Authorization/);
  const linear = tools.list().servers.find((s) => s.name === "linear");
  assert.deepEqual([said.fill, await tools.needs()], [[linear!.id], { [linear!.id]: ["Authorization"] }]);
  // A path is no key, and what is empty there is not needed.
  assert.deepEqual((await plugins.addFound("tool:dig")).fill, []);
  const dig = tools.list().servers.find((s) => s.name === "dig")!;
  assert.deepEqual([dig.on, dig.values], [true, [{ name: "DIG_PATH", secret: false, value: "/opt/dig/bin" }]]);
  assert.equal(linear!.on, false);
  assert.equal(await secrets.get(`tool:${linear!.id}:Authorization`), null);
  assert.doesNotMatch(JSON.stringify([said, plugins.list(), tools.list()]), /very-private/);
  assert.deepEqual(plugins.list().found.map((f) => f.key), ["plugin:kit"]);
});

test("tool servers as they are written down elsewhere", () => {
  const one = (text: string) => Object.entries(pasted(text) ?? {}).map(([n, raw]) => toFields(n, raw, { env: {} }))[0]!;
  const json = one('{"mcpServers":{"My Files":{"command":"npx","args":["-y","@x/server-files","/tmp"],"env":{"API_KEY":"abc123","MODE":"fast","TOKEN":"<your token>"}}}}');
  assert.deepEqual([json.name, json.command, json.args], ["my-files", "npx", ["-y", "@x/server-files", "/tmp"]]);
  assert.deepEqual(json.values, [{ name: "API_KEY", value: "abc123", secret: true }, { name: "MODE", value: "fast", secret: false }, { name: "TOKEN", value: null, secret: true }]);
  assert.equal(one('"linear": {"url": "https://mcp.linear.app/mcp"}').url, "https://mcp.linear.app/mcp", "only the inner part");
  const added = one('claude mcp add --transport http --scope user -H "Authorization: Bearer abc" sentry https://mcp.sentry.dev/mcp');
  assert.deepEqual([added.name, added.url, added.values], ["sentry", "https://mcp.sentry.dev/mcp", [{ name: "Authorization", value: "Bearer abc", secret: true }]]);
  const local = one("claude mcp add airtable -e KEY=1a -- npx -y airtable-mcp-server --verbose");
  assert.deepEqual([local.name, local.command, local.args, local.values[0]!.name], ["airtable", "npx", ["-y", "airtable-mcp-server", "--verbose"], "KEY"]);
  assert.equal(one("npx -y @modelcontextprotocol/server-everything").name, "everything");
  assert.equal(pasted("anthropics/skills"), null);
  assert.deepEqual(["https://mcp.linear.app/mcp", "/opt/x/bin/files --all", "hello there"].map((x) => toolsIn(x).map((f) => [f.name, f.url || f.command, f.args])), [[["linear", "https://mcp.linear.app/mcp", []]], [["files", "/opt/x/bin/files", ["--all"]]], []]);
});

test("addresses of repos as people write them", () => {
  const at = (text: string) => {
    const p = pointsAt(text);
    return p?.kind === "repo" ? [p.remote.url, p.remote.ref, p.remote.path] : p?.path;
  };
  assert.deepEqual(at("anthropics/skills"), ["https://github.com/anthropics/skills.git", null, ""]);
  assert.deepEqual(at("https://github.com/anthropics/skills/tree/main/skills/pdf"), ["https://github.com/anthropics/skills.git", "main", "skills/pdf"]);
  assert.deepEqual(at("/plugin marketplace add obra/superpowers"), ["https://github.com/obra/superpowers.git", null, ""]);
  assert.deepEqual(at("npx skills add vercel-labs/agent-skills --skill x"), ["https://github.com/vercel-labs/agent-skills.git", null, ""]);
  assert.deepEqual(at("git@github.com:acme/kit.git"), ["git@github.com:acme/kit.git", null, ""]);
  assert.equal(at("/tmp/kit"), "/tmp/kit");
  assert.equal(at("https://mcp.linear.app/mcp"), undefined);
});

test("a skill named with / is opened first; other words with a / are only words", () => {
  const open = { draw: "open the skill z7:draw with the Skill tool" };
  assert.match(pickedText("/draw a cat", open), /^The user picked the skill draw .*open the skill z7:draw/);
  assert.match(pickedText("please\n/draw", open), /draw/);
  for (const text of ["see /draw/x", "a/draw", "/other", "/draw.ts", "/constructor"]) assert.equal(pickedText(text, open), "");
  assert.match(soloSkills("/copies/1", [{ name: "draw", description: "Drawing" }]), /\/copies\/1\/skills\/<name>\/SKILL\.md:\n- draw: Drawing/);
});

test("several plugins in one folder: each has only the skills its list names", async (t) => {
  const { put, dir, plugins } = setup(t);
  for (const name of ["one", "two", "three"]) put(`list/skills/${name}/SKILL.md`, skill(name));
  put("list/.claude-plugin/marketplace.json", JSON.stringify({ plugins: [{ name: "a", source: "./", strict: false, skills: ["./skills/one", "./skills/two"] }, { name: "b", source: "./", strict: false, skills: ["./skills/three"] }] }));
  const { items } = await plugins.look(join(dir, "list"));
  assert.deepEqual(items.filter((i) => i.kind === "plugin").map((i) => [i.title, i.skills]), [["a", ["one", "two"]], ["b", ["three"]]]);
});

test("a tool never gets a name that belongs to the scripts of plugins", () => {
  assert.deepEqual(["plugin-notes", "Plugin: plugin notes", "plugin", "9 lives"].map(nameOf), ["notes", "notes", "plugin", "lives"]);
});
