// One Claude account at several places of a computer. The Keychain and Claude are stand-ins; no real sign-in is read.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Changes } from "../lib/changes.ts";
import { sharedOf } from "../lib/lock.ts";
import { SettingsStore } from "../settings/store.ts";
import { newStore } from "../test/fixtures.ts";
import { Accounts } from "./accounts.ts";
import { SignIns } from "./signIns.ts";

const HOUR = 3_600_000;
const oauth = (n: string, inMs = 8 * HOUR) => ({ claudeAiOauth: { accessToken: `access-${n}`, refreshToken: `refresh-${n}`, expiresAt: Date.now() + inMs, refreshTokenExpiresAt: Date.now() + 500 * HOUR } });
const EMPTIED = { claudeAiOauth: { accessToken: "", refreshToken: "", expiresAt: 0 } };
const MAIN = "Claude Code-credentials/tester";
const who = (n: string, company = "alone") => ({ oauthAccount: { accountUuid: n, organizationUuid: company, emailAddress: `${n}@x.test` } });

function setup(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "z7-everywhere-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = join(dir, "home");
  mkdirSync(join(home, ".claude"), { recursive: true });
  const main = (as: object) => writeFileSync(join(home, ".claude.json"), JSON.stringify(as));
  main(who("someone-else"));
  const file = join(dir, "keychain.json");
  const before = process.env.FAKE_KEYCHAIN;
  process.env.FAKE_KEYCHAIN = file;
  t.after(() => (before === undefined ? delete process.env.FAKE_KEYCHAIN : (process.env.FAKE_KEYCHAIN = before)));
  const all = () => (existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, string>) : {});
  const put = (key: string, value: unknown) => writeFileSync(file, JSON.stringify({ ...all(), [key]: JSON.stringify(value) }));
  const get = (key: string) => (JSON.parse(all()[key] ?? "{}") as { claudeAiOauth?: { refreshToken: string } }).claudeAiOauth?.refreshToken ?? null;
  const env = { HOME: home, USER: "tester", PATH: process.env.PATH };
  const log = console.error;
  console.error = () => {};
  t.after(() => (console.error = log));
  /** A copy of the app with an account in it. */
  const app = (name: string, as: object = who("me")) => {
    const { db, store } = newStore();
    const dataDir = join(dir, name);
    mkdirSync(dataDir, { recursive: true });
    const signIns = new SignIns({ security: join(import.meta.dirname, "../test/fakeSecurity.mjs"), env, keychain: true });
    const changes = new Changes();
    const accounts = new Accounts({ dataDir, keyFile: join(dataDir, "sign-ins.key"), settings: new SettingsStore(db, changes, dataDir), store, changes, env, signIns, settlesMs: 20, status: async (e) => ({ signedIn: (await signIns.read("claude", e.CLAUDE_CONFIG_DIR ?? null))?.usable === true, who: null }) });
    const { id } = accounts.add("claude");
    const folder = join(`${dataDir}-accounts`, "claude", id);
    writeFileSync(join(folder, ".claude.json"), JSON.stringify(as));
    const key = `Claude Code-credentials-${createHash("sha256").update(folder).digest("hex").slice(0, 8)}/tester`;
    accounts.start();
    accounts.stop();
    return { accounts, id, key, folder, state: () => accounts.list("claude")!.find((a) => a.id === id)!.state };
  };
  return { home, main, put, get, app, all };
}

test("a sign-in made new at one place comes to all others of the same account, also in a second copy of the app", async (t) => {
  const { home, main, put, get, app } = setup(t);
  const [a, b, other, company] = [app("a"), app("b"), app("c", who("you")), app("d", who("me", "company"))];
  mkdirSync(join(home, ".claude-accounts"));
  writeFileSync(join(home, ".claude-accounts/mine.json"), JSON.stringify(who("me")));
  main(who("me"));
  for (const key of [MAIN, a.key, other.key, company.key, "claude-account:mine/tester"]) put(key, oauth("old", HOUR));
  put(b.key, { ...oauth("new"), mcpOAuth: { docs: "kept" } });
  await a.accounts.ready("claude", a.id);
  assert.deepEqual([MAIN, a.key, b.key, "claude-account:mine/tester"].map(get), Array(4).fill("refresh-new"));
  assert.deepEqual([other.key, company.key].map(get), ["refresh-old", "refresh-old"], "another person, and the same one in a company");
});

test("a place Claude emptied gets the good one back and stays signed in; one the user signed out stays so", async (t) => {
  const { main, put, get, app, all } = setup(t);
  const [a, b] = [app("a"), app("b")];
  main(who("me"));
  put(a.key, EMPTIED);
  put(b.key, oauth("good"));
  await a.accounts.look("claude", a.id);
  assert.deepEqual([get(a.key), a.state()], ["refresh-good", "ready"]);
  assert.equal(MAIN in all(), false, "nobody is signed in there");
  // The computer's own comes back from the copy, but only of the same account.
  put(MAIN, oauth("good"));
  await a.accounts.keep("claude", "main");
  for (const key of [a.key, b.key]) put(key, EMPTIED);
  await a.accounts.keep("claude", a.id);
  put(MAIN, EMPTIED);
  main(who("you"));
  await a.accounts.ready("claude", "main");
  assert.equal(get(MAIN), "");
  main(who("me"));
  await a.accounts.ready("claude", "main");
  assert.equal(get(MAIN), "refresh-good");
});

test("what Claude refuses everywhere is tried once and then asks to sign in", async (t) => {
  const { put, get, app } = setup(t);
  const a = app("a");
  put(a.key, oauth("dead", -HOUR));
  await a.accounts.keep("claude", a.id);
  let asked = 0;
  a.accounts.tryOut = async () => {
    asked += 1;
    put(a.key, EMPTIED);
  };
  await a.accounts.ready("claude", a.id);
  await a.accounts.ready("claude", a.id);
  await a.accounts.look("claude", a.id);
  assert.ok(asked <= 2, `asked ${asked} times`);
  const before = asked;
  await a.accounts.ready("claude", a.id);
  assert.deepEqual([asked, get(a.key), a.state()], [before, "", "signed-out"]);
});

test("two chats and two copies of the app that start at once make it new only once", async (t) => {
  const { put, get, app } = setup(t);
  const [a, b] = [app("a"), app("b")];
  for (const { key } of [a, b]) put(key, oauth("one", -HOUR));
  let asked = 0;
  for (const { accounts, key } of [a, b])
    accounts.tryOut = async () => {
      asked += 1;
      const had = get(key);
      await new Promise((r) => setTimeout(r, 100));
      // Claude takes each one only once.
      put(key, had === "refresh-one" && asked === 1 ? oauth("two") : EMPTIED);
    };
  await Promise.all([a.accounts.ready("claude", a.id), a.accounts.ready("claude", a.id), b.accounts.ready("claude", b.id)]);
  assert.deepEqual([asked, get(a.key), get(b.key)], [1, "refresh-two", "refresh-two"]);
});

test("while someone signs in with another account nothing is copied, and a list of places that is broken does no harm", async (t) => {
  const { home, main, put, get, app } = setup(t);
  const a = app("a");
  main(who("me"));
  put(a.key, oauth("mine", HOUR));
  put(MAIN, oauth("yours"));
  const going = a.accounts.ready("claude", a.id);
  // The sign-in was there first; now it says whose it is.
  setTimeout(() => main(who("you")), 5);
  await going;
  assert.equal(get(a.key), "refresh-mine");
  writeFileSync(join(sharedOf(home), "places.json"), "{");
  await a.accounts.ready("claude", a.id);
  assert.equal(get(a.key), "refresh-mine");
});
