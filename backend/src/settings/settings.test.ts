import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AppError } from "../lib/errors.ts";
import { Changes } from "../lib/changes.ts";
import { newStore, seedThread } from "../test/fixtures.ts";
import { tempHome } from "../test/tempHome.ts";
import { startTestServer, TestClient } from "../test/wsHarness.ts";
import { SettingsStore } from "./store.ts";
import type { Settings } from "./types.ts";

function setup(t: TestContext) {
  const { db, store } = newStore();
  const home = tempHome();
  const dir = realpathSync(home.dir);
  t.after(home.cleanup);
  const changes = new Changes();
  const told: string[] = [];
  changes.listen((w) => told.push(w));
  const settings = new SettingsStore(db, changes, join(dir, "data"));
  const refused = (patch: Partial<Record<keyof Settings, unknown>>, words: RegExp, code = "bad_request") =>
    assert.throws(() => settings.update(patch as Partial<Settings>), (e) => e instanceof AppError && e.code === code && words.test(e.message));
  return { db, store, dir, told, settings, refused };
}

test("defaults, a change is kept and told, and a second store reads it", (t) => {
  const { db, dir, told, settings } = setup(t);
  assert.deepEqual([settings.get().minutesPerChat, settings.get().stopAtFiveHours, settings.get().stopAtWeek], [30, null, null]);
  assert.equal(settings.get().copiesFolder, join(dir, "data/worktrees"));
  settings.update({ stopAtWeek: 75, startMode: "plan", hiddenAccounts: ["a", "a", "b"] });
  assert.deepEqual(told, ["settings"]);
  const again = new SettingsStore(db, new Changes(), join(dir, "data")).get();
  assert.deepEqual([again.stopAtWeek, again.startMode, again.hiddenAccounts], [75, "plan", ["a", "b"]]);
});

test("bad values are refused in plain words and change nothing, also not the good ones beside them", (t) => {
  const { told, settings, refused } = setup(t);
  for (const stopAtFiveHours of [0, -1, 101, 80.5, Number.NaN, "5"]) refused({ stopAtFiveHours }, /5-hour limit must be a whole number from 1 to 100/);
  refused({ dollarsPerChat: 5 } as never, /another version/);
  for (const agentsAtOnce of [0, 2.5, 21, "4"]) refused({ agentsAtOnce }, /whole number from 1 to 20/);
  refused({ minutesPerChat: 0 }, /from 1 to 1440/);
  refused({ startMode: "fast" }, /choices/);
  refused({ ownClaudeSettings: "yes" }, /on or off/);
  refused({ dropFlagged: "yes" }, /on or off/);
  refused({ hiddenAccounts: [1] }, /accounts/);
  refused({ constructor: 1 } as never, /another version/);
  refused({ minutesPerChat: 50, agentsAtOnce: 0 }, /whole number/);
  assert.equal(settings.get().minutesPerChat, 30);
  assert.deepEqual(told, []);
});

test("a stored value that can't be used falls back to the default", (t) => {
  const { db, settings } = setup(t);
  const put = db.prepare("INSERT INTO settings VALUES (?, ?, '')");
  put.run("agentsAtOnce", "999");
  put.run("startMode", "{broken");
  put.run("fromTheFuture", "1");
  assert.equal(settings.get().agentsAtOnce, 4);
  assert.equal(settings.get().startMode, "auto");
});

test("working folder: missing, made on request, a file, inside a repo, not writable, inside the copies", (t) => {
  const { dir, settings, refused } = setup(t);
  const work = join(dir, "Work");
  refused({ workingFolder: work }, /no folder/, "not_found");
  assert.equal(settings.update({ workingFolder: work }, true).settings.workingFolder, work);
  assert.ok(existsSync(work));
  writeFileSync(join(dir, "f"), "");
  refused({ workingFolder: join(dir, "f") }, /is a file/);
  refused({ workingFolder: "Work" }, /full path/);
  refused({ workingFolder: " " }, /Write the path/);
  mkdirSync(join(dir, "shop/.git"), { recursive: true });
  refused({ workingFolder: join(dir, "shop") }, /inside the repo/);
  refused({ workingFolder: join(dir, "shop/src/deep") }, /inside the repo/);
  mkdirSync(join(dir, "locked"));
  chmodSync(join(dir, "locked"), 0o500);
  refused({ workingFolder: join(dir, "locked") }, /not allowed to write/);
  assert.throws(() => settings.update({ copiesFolder: join(work, "copies") }, true), /separate/);
  assert.throws(() => settings.update({ copiesFolder: work }), /separate/);
});

test("moving the working folder and lowering a limit say what happens to what is there", (t) => {
  const { store, dir, settings } = setup(t);
  assert.deepEqual(settings.update({ workingFolder: join(dir, "A") }, true).notes, []);
  assert.match(settings.update({ workingFolder: join(dir, "B") }, true).notes.join(), /stay where they are/);
  for (const n of [1, 2, 3]) store.sendMessage({ commandId: `c${n}`, threadId: seedThread(store).id, text: "hi", status: "starting" });
  assert.match(settings.update({ agentsAtOnce: 2 }).notes.join(), /3 agents are working now.*fewer than 2/);
  assert.deepEqual(settings.update({ agentsAtOnce: 5 }).notes, []);
  assert.match(settings.update({ minutesPerChat: 1 }).notes.join(), /over the new limit/);
});

test("the team rules repo can be a link and must look like one", (t) => {
  const { dir, settings, refused } = setup(t);
  mkdirSync(join(dir, "rules/global"), { recursive: true });
  symlinkSync(join(dir, "rules"), join(dir, "link"));
  assert.equal(settings.update({ teamRepo: join(dir, "link") }).settings.teamRepo, join(dir, "link"));
  mkdirSync(join(dir, "other"));
  refused({ teamRepo: join(dir, "other") }, /does not look like a skills repo/);
  refused({ teamRepo: join(dir, "gone") }, /no folder/, "not_found");
  assert.equal(settings.update({ teamRepo: null }).settings.teamRepo, null);
});

test("two tabs: both are told, and one's change doesn't undo the other's", async (t) => {
  const s = await startTestServer();
  t.after(() => s.server.close());
  // As a browser does; a program without it may not change settings.
  const page = { origin: `http://127.0.0.1:${s.server.port}` };
  const a = await TestClient.open(s.url(), page);
  const b = await TestClient.open(s.url(), page);
  a.send({ t: "req", id: "1", method: "settings.update", params: { patch: { startMode: "code" } } });
  await b.waitFor((m) => m.t === "changed" && m.what === "settings");
  b.send({ t: "req", id: "1", method: "settings.update", params: { patch: { agentsAtOnce: 2 } } });
  await b.waitFor((m) => m.t === "res" && m.id === "1");
  a.send({ t: "req", id: "2", method: "settings.get", params: {} });
  const res = await a.waitFor((m) => m.t === "res" && m.id === "2");
  assert.ok(res.t === "res" && res.ok);
  const { settings } = res.result as { settings: Settings };
  assert.deepEqual([settings.startMode, settings.agentsAtOnce], ["auto", 2], "a mode from before is what it became");
  a.send({ t: "req", id: "3", method: "settings.update", params: { patch: null } });
  const bad = await a.waitFor((m) => m.t === "res" && m.id === "3");
  assert.ok(bad.t === "res" && !bad.ok);
  a.close();
  b.close();
});

test("saved messages: kept in order with a name each; what is missing or double is said", (t) => {
  const { settings, refused } = setup(t);
  settings.update({ savedMessages: [{ name: "  Write   tests ", text: "Write tests\nfor it" }, { name: "Ship", text: "Ship it" }] });
  assert.deepEqual(settings.get().savedMessages, [{ name: "Write tests", text: "Write tests\nfor it" }, { name: "Ship", text: "Ship it" }]);
  refused({ savedMessages: [{ name: " ", text: "x" }] }, /Give the message a name/);
  refused({ savedMessages: [{ name: "x", text: " " }] }, /Write the message/);
  refused({ savedMessages: [{ name: "Ship", text: "a" }, { name: "ship", text: "b" }] }, /already have a saved message called “ship”/);
  refused({ savedMessages: "x" }, /could not be read/);
  assert.equal(settings.get().savedMessages.length, 2);
});
