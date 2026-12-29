import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tempHome } from "../test/tempHome.ts";
import { Keychain } from "./keychain.ts";
import { OLD_NAME } from "./oldName.ts";

const FAKE = fileURLToPath(new URL("../test/fakeSecurity.mjs", import.meta.url));

test("a token is kept, read, replaced and removed, and never stands on a command line", async (t) => {
  chmodSync(FAKE, 0o755);
  const home = tempHome();
  const file = join(home.dir, "keychain.json");
  process.env.FAKE_KEYCHAIN = file;
  t.after(() => {
    delete process.env.FAKE_KEYCHAIN;
    home.cleanup();
  });
  const k = new Keychain(FAKE);
  assert.equal(await k.get("jira"), null);
  await k.remove("jira");
  const token = `ATATT3x "quotes" $HOME ü=`;
  await k.set("jira", token);
  await k.set("tool:1:KEY", "other");
  assert.equal(await k.get("jira"), token);
  await k.set("jira", "second");
  assert.equal(await k.get("jira"), "second");
  const lines = readFileSync(`${file}.log`, "utf8");
  for (const v of [token, "second"]) assert.ok(!lines.includes(v) && !lines.includes(Buffer.from(v).toString("base64")));
  await k.remove("jira");
  assert.deepEqual([await k.get("jira"), await k.get("tool:1:KEY")], [null, "other"]);

  writeFileSync(`${file}.locked`, "");
  await assert.rejects(k.set("jira", "x"), /Unlock it/);
  await assert.rejects(k.get("jira"), /Unlock it/);
  await assert.rejects(k.remove("jira"), /Unlock it/);
  rmSync(`${file}.locked`);
  await assert.rejects(k.set("jira", "x".repeat(3000)), /too long/);
  await assert.rejects(k.set("a b\nc", "x"), /not a name/);
  await assert.rejects(new Keychain("/nope/security").get("jira"), /this computer has none/);
});

test("with a key file the Keychain only holds sealed values; older ones move over at the first look, nothing is lost", async (t) => {
  chmodSync(FAKE, 0o755);
  const home = tempHome();
  const file = join(home.dir, "keychain.json");
  const keyFile = join(home.dir, "sign-ins.key");
  process.env.FAKE_KEYCHAIN = file;
  t.after(() => {
    delete process.env.FAKE_KEYCHAIN;
    home.cleanup();
  });
  const kept = () => JSON.parse(readFileSync(file, "utf8")) as Record<string, string>;
  const word = (value: string) => Buffer.from(value).toString("base64");
  const old = new Keychain(FAKE);
  for (const [name, value] of [["jira", "old-token"], ["slack", "slack-token"], ["google", "g"]] as const) await old.set(name, value);

  const k = new Keychain(FAKE, keyFile);
  assert.equal(await k.get("nothing"), null);
  assert.equal(existsSync(keyFile), false, "no key as long as there is nothing to seal");
  assert.deepEqual([await k.get("jira"), await k.get("slack")], ["old-token", "slack-token"]);
  assert.equal(statSync(keyFile).mode & 0o777, 0o600);
  assert.deepEqual([await old.get("jira"), await old.get("google")], [null, "g"], "what is moved is gone where anybody can read it");
  assert.ok(!Object.entries(kept()).some(([n, v]) => n.endsWith("/jira") && v.includes(word("old-token"))));
  assert.doesNotMatch(readFileSync(`${file}.log`, "utf8"), /old-token|slack-token/);
  assert.equal(await new Keychain(FAKE, keyFile).get("jira"), "old-token", "after a restart");
  const long = "ü".repeat(1400);
  await k.set("jira", long);
  assert.equal(await k.get("jira"), long);

  // An open copy left behind by a start that was cut off.
  await old.set("slack", "slack-token");
  assert.equal(await new Keychain(FAKE, keyFile).get("slack"), "slack-token");
  assert.equal(await old.get("slack"), null);

  // A second Z7 Code with its own folder has its own entries.
  const second = new Keychain(FAKE, join(home.dir, "second.key"));
  await second.set("jira", "second");
  assert.deepEqual([await second.get("jira"), await k.get("jira")], ["second", long]);

  // The Keychain is locked in the middle: the value stays where it is.
  writeFileSync(`${file}.locked`, "");
  await assert.rejects(k.get("google"), /Unlock it/);
  rmSync(`${file}.locked`);
  assert.equal(await k.get("google"), "g");
  await k.remove("google");
  assert.deepEqual([await k.get("google"), await old.get("google")], [null, null]);

  const all = kept();
  const at = Object.keys(all).find((n) => n.endsWith("/slack"))!;
  writeFileSync(file, JSON.stringify({ ...all, [at]: all[Object.keys(all).find((n) => n.endsWith("/jira"))!] }));
  await assert.rejects(k.get("slack"), /Sign in again/, "one entry put in place of another is not taken");
  writeFileSync(keyFile, "short");
  await assert.rejects(k.get("jira"), /damaged/);
});

test("sign-ins from before the app got its name move over, and are taken away with the new ones", async (t) => {
  chmodSync(FAKE, 0o755);
  const home = tempHome();
  const file = join(home.dir, "keychain.json");
  process.env.FAKE_KEYCHAIN = file;
  t.after(() => {
    delete process.env.FAKE_KEYCHAIN;
    home.cleanup();
  });
  const k = new Keychain(FAKE, join(home.dir, "sign-ins.key"));
  await k.set("jira", "sealed");
  await k.set("slack", "gone soon");
  const kept = () => JSON.parse(readFileSync(file, "utf8")) as Record<string, string>;
  const asBefore = Object.fromEntries(Object.entries(kept()).map(([n, v]) => [n.replace("z7-code", OLD_NAME), v]));
  writeFileSync(file, JSON.stringify({ ...asBefore, [`${OLD_NAME}/google`]: Buffer.from("open").toString("base64") }));
  assert.deepEqual([await k.get("jira"), await k.get("google")], ["sealed", "open"]);
  await k.remove("slack");
  assert.deepEqual(Object.keys(kept()).filter((n) => n.startsWith(OLD_NAME)), []);
  assert.deepEqual([await k.get("jira"), await k.get("google"), await k.get("slack")], ["sealed", "open", null]);
});

test("where there is no Keychain a file holds them, sealed the same way", async (t) => {
  const home = tempHome();
  t.after(() => home.cleanup());
  const [keyFile, file] = [join(home.dir, "sign-ins.key"), join(home.dir, "saved.json")];
  const k = new Keychain("/nope/security", keyFile, file);
  assert.equal(await k.get("jira"), null);
  await k.set("jira", "a-token");
  await k.set("slack", "other");
  assert.equal(await new Keychain("/nope/security", keyFile, file).get("jira"), "a-token");
  const text = readFileSync(file, "utf8");
  assert.ok(!text.includes("a-token") && !text.includes(Buffer.from("a-token").toString("base64")));
  assert.equal(statSync(file).mode & 0o777, 0o600);
  await k.remove("jira");
  assert.deepEqual([await k.get("jira"), await k.get("slack")], [null, "other"]);
});
