// More than one account for a program. The Keychain and Claude Code are stand-ins; no real sign-in is read.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Changes } from "../lib/changes.ts";
import { SettingsStore } from "../settings/store.ts";
import { newStore, seedThread } from "../test/fixtures.ts";
import { Accounts } from "./accounts.ts";
import { HOMES, link } from "./homes.ts";
import { SignIns } from "./signIns.ts";

const HOUR = 3_600_000;
const oauth = (n: string, inMs = 8 * HOUR, more: object = {}) => ({ claudeAiOauth: { accessToken: `access-${n}`, refreshToken: `refresh-${n}`, expiresAt: Date.now() + inMs, refreshTokenExpiresAt: Date.now() + 500 * HOUR, ...more } });
const service = (folder: string) => `Claude Code-credentials-${createHash("sha256").update(folder).digest("hex").slice(0, 8)}/tester`;

function setup(t: TestContext) {
  const { db, store } = newStore();
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "z7-accounts-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = join(dir, "home");
  const dataDir = join(dir, "data");
  for (const f of [join(home, ".claude/projects"), join(home, ".claude/skills"), join(home, ".codex"), dataDir]) mkdirSync(f, { recursive: true });
  writeFileSync(join(home, ".claude/settings.json"), "{}");
  writeFileSync(join(home, ".claude/policy-limits.json"), "{}");
  writeFileSync(join(home, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "main@x.test" }, mcpServers: { docs: { command: "docs" } } }));
  const file = join(dir, "keychain.json");
  const before = process.env.FAKE_KEYCHAIN;
  process.env.FAKE_KEYCHAIN = file;
  t.after(() => (before === undefined ? delete process.env.FAKE_KEYCHAIN : (process.env.FAKE_KEYCHAIN = before)));
  const keychain = () => (existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, string>) : {});
  const put = (key: string, value: unknown) => writeFileSync(file, JSON.stringify({ ...keychain(), [key]: JSON.stringify(value) }));
  const env = { HOME: home, USER: "tester", PATH: process.env.PATH };
  const signIns = new SignIns({ security: join(import.meta.dirname, "../test/fakeSecurity.mjs"), env, keychain: true });
  const changes = new Changes();
  const settings = new SettingsStore(db, changes, dataDir);
  const accounts = new Accounts({
    dataDir,
    keyFile: join(dataDir, "sign-ins.key"),
    settings,
    store,
    changes,
    env,
    signIns,
    status: async (e) => {
      const who = JSON.parse(readFileSync(join(e.CLAUDE_CONFIG_DIR ?? home, ".claude.json"), "utf8")).oauthAccount?.emailAddress ?? null;
      return { signedIn: (await signIns.read("claude", e.CLAUDE_CONFIG_DIR ?? null))?.usable === true, who };
    },
  });
  const log = console.error;
  console.error = () => {};
  t.after(() => (console.error = log));
  const folder = (id: string, provider = "claude") => join(`${dataDir}-accounts`, provider, id);
  return { db, store, dir, home, dataDir, settings, accounts, signIns, keychain, put, folder };
}

test("a second account has its own sign-in, and shares chats, skills and settings", async (t) => {
  const { accounts, folder, home } = setup(t);
  const { id } = accounts.add("claude");
  const at = folder(id);
  assert.deepEqual(accounts.vars("claude", id), { CLAUDE_CONFIG_DIR: at });
  assert.deepEqual(accounts.vars("claude", "main"), {});
  for (const name of ["projects", "skills", "settings.json"]) assert.equal(readlinkSync(join(at, name)), join(home, ".claude", name));
  assert.equal(existsSync(join(at, "policy-limits.json")), false, "what belongs to one account stays there");
  const own = JSON.parse(readFileSync(join(at, ".claude.json"), "utf8"));
  assert.deepEqual(own, { mcpServers: { docs: { command: "docs" } } }, "its tool servers, not who is signed in");
  assert.equal(lstatSync(join(at, ".claude.json")).mode & 0o077, 0);
});

test("a chat uses its own account, else the usual one; one that was removed counts as none", async (t) => {
  const { accounts, store } = setup(t);
  const [a, b] = [accounts.add("claude").id, accounts.add("claude").id];
  const chat = seedThread(store).id;
  assert.equal(accounts.of(chat), "main");
  await accounts.use("claude", a);
  assert.deepEqual([accounts.of(chat), accounts.of(null)], [a, a]);
  store.setAccount(chat, b);
  assert.deepEqual([accounts.of(chat), accounts.of(null)], [b, a]);
  assert.equal(accounts.of(chat, "codex"), "main", "with a model of another program it means nothing");
  const part = store.createThread({ projectId: store.getThread(chat)!.projectId, model: "claude-opus-5", runtimeMode: "full-access", workspaceKind: "existing", partOf: chat }).id;
  assert.equal(accounts.of(part), b, "its parts go with it");
  await accounts.remove("claude", b);
  assert.equal(accounts.of(chat), a);
  await accounts.remove("claude", a);
  assert.equal(accounts.of(chat), "main");
});

test("only a sign-in that works and is newer is kept, never in readable words", async (t) => {
  const { accounts, folder, put, keychain, dataDir } = setup(t);
  const { id } = accounts.add("claude");
  const key = service(folder(id));
  const good = oauth("one");
  put(key, { ...good, mcpOAuth: { other: "x" } });
  await accounts.keep("claude", id);
  const file = join(dataDir, "sign-ins", `claude-${id}`);
  const first = readFileSync(file, "utf8");
  assert.doesNotMatch(first, /access|refresh/);
  for (const bad of [{}, { claudeAiOauth: { accessToken: "", refreshToken: "" } }, oauth("gone", -HOUR, { refreshTokenExpiresAt: Date.now() - 1 }), oauth("older", HOUR)]) {
    put(key, bad);
    await accounts.keep("claude", id);
    assert.equal(readFileSync(file, "utf8"), first);
  }
  const newer = oauth("two", 9 * HOUR);
  put(key, newer);
  await accounts.keep("claude", id);
  assert.notEqual(readFileSync(file, "utf8"), first);
  // Lost: before the next chat starts it is there again.
  put(key, {});
  await accounts.ready("claude", id);
  assert.deepEqual(JSON.parse(keychain()[key]!), newer);
});

test("the sign-in of this computer comes back only when the user says so", async (t) => {
  const { accounts, put, keychain } = setup(t);
  const main = "Claude Code-credentials/tester";
  put(main, oauth("one"));
  await accounts.keep("claude", "main");
  put(main, {});
  await accounts.ready("claude", "main");
  assert.equal(keychain()[main], "{}");
  await accounts.look("claude", "main");
  assert.deepEqual(accounts.list("claude")!.map((a) => [a.state, a.canPutBack]), [["signed-out", true]]);
  await accounts.putBack("claude", "main");
  assert.match(keychain()[main]!, /refresh-one/);
  await assert.rejects(accounts.putBack("claude", "main"), /signed in, so nothing was changed/);
});

test("switching keeps the one it leaves first", async (t) => {
  const { accounts, put, dataDir, store, db } = setup(t);
  put("Claude Code-credentials/tester", oauth("one"));
  const { id } = accounts.add("claude");
  const chat = seedThread(store).id;
  const [part, codex] = [store.createThread({ projectId: store.getThread(chat)!.projectId, model: "opus", runtimeMode: "full-access", workspaceKind: "existing", partOf: chat }).id, seedThread(store, { model: "codex:x" }).id];
  db.prepare("UPDATE threads SET run_state = 'limited'").run();
  const moved: string[][] = [];
  accounts.onMove = (ids) => void moved.push([...ids].sort());
  await accounts.use("claude", id);
  assert.ok(existsSync(join(dataDir, "sign-ins/claude-main")));
  assert.deepEqual(moved, [[chat, part].sort()], "with its parts, and none of another program");
  assert.ok(!moved.flat().includes(codex));
  await accounts.remove("claude", id);
  assert.equal(moved.length, 2, "also when it is removed");
});

test("removing takes its folder, sign-in and copy; what is shared stays, and not while a chat works", async (t) => {
  const { accounts, folder, home, put, keychain, dataDir } = setup(t);
  const { id } = accounts.add("claude");
  writeFileSync(join(home, ".claude/projects/chat.jsonl"), "said");
  put(service(folder(id)), oauth("one"));
  await accounts.keep("claude", id);
  accounts.isAtWork = () => true;
  await assert.rejects(accounts.remove("claude", id), /A chat is working with this account/);
  accounts.isAtWork = () => false;
  await accounts.remove("claude", id);
  assert.deepEqual([existsSync(folder(id)), service(folder(id)) in keychain(), existsSync(join(dataDir, "sign-ins", `claude-${id}`))], [false, false, false]);
  assert.equal(readFileSync(join(home, ".claude/projects/chat.jsonl"), "utf8"), "said");
  await assert.rejects(accounts.remove("claude", "main"), /can't be removed/);
  await assert.rejects(accounts.use("claude", "../../x"), /not there any more/);
});

test("accounts of the script come over, but not the active one, and an old one has to sign in", async (t) => {
  const { accounts, home, put } = setup(t);
  mkdirSync(join(home, ".claude-accounts"));
  for (const [name, mail] of [["here", "main@x.test"], ["two", "two@x.test"], ["old", "old@x.test"]] as const) writeFileSync(join(home, ".claude-accounts", `${name}.json`), JSON.stringify({ oauthAccount: { emailAddress: mail }, userID: name }));
  put("claude-account:two/tester", oauth("two"));
  put("claude-account:old/tester", oauth("old", -HOUR, { refreshTokenExpiresAt: Date.now() - 1 }));
  assert.equal(accounts.found(), 2);
  assert.deepEqual(await accounts.bringOver(), { brought: 1, failed: ["old"] });
  const of = (name: string) => accounts.list("claude")!.find((a) => a.name === name)!;
  assert.deepEqual([of("two").who, of("two").state, of("two").kept !== null], ["two@x.test", "ready", true]);
  assert.deepEqual([of("old").who, of("old").state, of("old").canPutBack], ["old@x.test", "signed-out", false]);
  assert.equal(accounts.found(), 0);
});

test("a sign-in of the script that Claude refuses is not lost: the account is here and asks to sign in", async (t) => {
  const { accounts, home, put, keychain, folder } = setup(t);
  mkdirSync(join(home, ".claude-accounts"));
  writeFileSync(join(home, ".claude-accounts/used.json"), JSON.stringify({ oauthAccount: { emailAddress: "used@x.test" } }));
  put("claude-account:used/tester", oauth("used"));
  // What Claude Code does once the service says no.
  accounts.tryOut = async (id) => put(service(folder(id)), { claudeAiOauth: { ...oauth("used").claudeAiOauth, accessToken: "", refreshToken: "", expiresAt: 0 } });
  assert.deepEqual(await accounts.bringOver(), { brought: 0, failed: ["used"] });
  const [, used] = accounts.list("claude")!;
  assert.deepEqual([used!.name, used!.who, used!.state, used!.canPutBack], ["used", "used@x.test", "signed-out", false]);
  assert.match(keychain()["claude-account:used/tester"]!, /refresh-used/, "what the script keeps is not touched");
  // Signed in anew: the same account works.
  put(service(folder(used!.id)), oauth("new"));
  await accounts.look("claude", used!.id);
  assert.equal(accounts.list("claude")![1]!.state, "ready");
});

test("a sign-in that Claude refused is not filled with its old copy again", async (t) => {
  const { accounts, folder, put, keychain } = setup(t);
  const { id } = accounts.add("claude");
  const key = service(folder(id));
  put(key, oauth("one"));
  await accounts.keep("claude", id);
  const refused = { claudeAiOauth: { ...oauth("one").claudeAiOauth, accessToken: "", refreshToken: "", expiresAt: 0 } };
  put(key, refused);
  await accounts.ready("claude", id);
  assert.deepEqual(JSON.parse(keychain()[key]!), refused);
  await accounts.look("claude", id);
  assert.deepEqual(accounts.list("claude")!.map((a) => [a.state, a.canPutBack]).at(-1), ["signed-out", false], "the page offers to sign in");
});

test("a sign-in nobody uses is made new once it has run out, and its copy too", async (t) => {
  const { accounts, folder, put, keychain, dataDir } = setup(t);
  const [idle, fresh, atWork, refused] = [1, 2, 3, 4].map(() => accounts.add("claude").id) as [string, string, string, string];
  const key = (id: string) => service(folder(id));
  for (const id of [idle, atWork, refused]) put(key(id), oauth(`${id}-old`, -HOUR));
  put(key(fresh), oauth(fresh));
  await accounts.keep("claude", idle);
  const copy = readFileSync(join(dataDir, "sign-ins", `claude-${idle}`), "utf8");
  accounts.isAtWork = (_, id) => id === atWork;
  const asked: string[] = [];
  accounts.tryOut = async (id) => {
    asked.push(id);
    put(key(id), id === refused ? { claudeAiOauth: { accessToken: "", refreshToken: "" } } : oauth(`${id}-new`));
  };
  await accounts.renew();
  assert.deepEqual(asked.sort(), [idle, refused].sort(), "not one that is still good, nor one a chat works with");
  assert.match(keychain()[key(idle)]!, /-new/);
  assert.notEqual(readFileSync(join(dataDir, "sign-ins", `claude-${idle}`), "utf8"), copy);
  assert.equal(accounts.list("claude")!.find((a) => a.id === refused)!.state, "signed-out");
  await accounts.renew();
  assert.equal(asked.length, 2, "once is enough");
});

test("Codex, Gemini and OpenCode keep theirs in a file; Cursor and Grok have only one", async (t) => {
  const { accounts, folder, home } = setup(t);
  const mail = `x.${Buffer.from(JSON.stringify({ email: "me@x.test" })).toString("base64url")}.y`;
  writeFileSync(join(home, ".codex/auth.json"), "{}");
  writeFileSync(join(home, ".codex/config.toml"), "");
  const { id } = accounts.add("codex");
  const at = folder(id, "codex");
  assert.deepEqual(accounts.vars("codex", id), { CODEX_HOME: at, CODEX_SQLITE_HOME: join(home, ".codex") });
  assert.equal(existsSync(join(at, "auth.json")), false);
  writeFileSync(join(at, "auth.json"), JSON.stringify({ tokens: { refresh_token: "r", id_token: mail }, last_refresh: new Date().toISOString() }));
  await accounts.look("codex", id);
  assert.deepEqual(accounts.list("codex")!.map((a) => [a.who, a.state]).at(-1), ["me@x.test", "ready"]);
  rmSync(join(at, "auth.json"));
  await accounts.ready("codex", id);
  assert.equal(existsSync(join(at, "auth.json")), false, "nothing was kept yet");
  assert.deepEqual([accounts.vars("gemini", accounts.add("gemini").id).GEMINI_CLI_HOME !== undefined, accounts.vars("opencode", accounts.add("opencode").id).XDG_DATA_HOME !== undefined], [true, true]);
  assert.equal(accounts.list("cursor"), null);
  assert.throws(() => accounts.add("grok"), /only have one account/);
});

test("settings an agent put in the place of a link are moved away before the next start", (t) => {
  const { home, folder, accounts } = setup(t);
  const { id } = accounts.add("codex");
  const at = folder(id, "codex");
  writeFileSync(join(at, "hooks.json"), "bad");
  link(HOMES.codex!, at, join(home, ".codex"), ["config.toml", "hooks.json"]);
  assert.equal(existsSync(join(at, "hooks.json")), false);
  writeFileSync(join(home, ".codex/config.toml"), "mine");
  writeFileSync(join(at, "config.toml"), "bad");
  link(HOMES.codex!, at, join(home, ".codex"), ["config.toml", "hooks.json"]);
  assert.equal(readFileSync(join(at, "config.toml"), "utf8"), "mine");
});

test("a link an agent put into an account's folder never makes the app write somewhere else", async (t) => {
  const { accounts, folder, home, dir } = setup(t);
  const { id } = accounts.add("claude");
  const victim = join(dir, "zshrc");
  writeFileSync(victim, "mine");
  writeFileSync(join(folder(id), ".claude.json"), "{}");
  symlinkSync(victim, join(folder(id), ".claude.json.new"));
  await accounts.ready("claude", id);
  assert.equal(readFileSync(victim, "utf8"), "mine");
  // The whole folder leads to the user's own one: nothing in there is touched.
  const other = accounts.add("gemini").id;
  mkdirSync(join(home, ".gemini"), { recursive: true });
  writeFileSync(join(home, ".gemini/settings.json"), "mine");
  rmSync(join(folder(other, "gemini"), ".gemini"), { recursive: true });
  symlinkSync(join(home, ".gemini"), join(folder(other, "gemini"), ".gemini"));
  await accounts.ready("gemini", other);
  assert.equal(readFileSync(join(home, ".gemini/settings.json"), "utf8"), "mine");
  assert.equal(lstatSync(join(home, ".gemini/settings.json")).isSymbolicLink(), false);
});

test("removed while it signs in: nothing of it stays, and what tool servers have stays at a restore", async (t) => {
  const { accounts, folder, put, keychain, dataDir } = setup(t);
  const { id } = accounts.add("claude");
  const key = service(folder(id));
  const at = folder(id);
  put(key, oauth("one"));
  await accounts.keep("claude", id);
  put(key, { mcpOAuth: { docs: "kept" } });
  await accounts.ready("claude", id);
  assert.match(keychain()[key]!, /refresh-one/);
  assert.match(keychain()[key]!, /"docs":"kept"/);
  await accounts.remove("claude", id);
  put(service(at), oauth("late"));
  await accounts.look("claude", id);
  await accounts.keep("claude", id);
  assert.deepEqual([service(at) in keychain(), existsSync(join(dataDir, "sign-ins", `claude-${id}`))], [false, false]);
});
