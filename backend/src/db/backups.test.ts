import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { createChatBus } from "../chats/bus.ts";
import { ChatStore } from "../chats/store.ts";
import { Changes } from "../lib/changes.ts";
import { seedThread } from "../test/fixtures.ts";
import { Backups, openWithBackups } from "./backups.ts";

function home(t: TestContext) {
  const dataDir = realpathSync(mkdtempSync(join(tmpdir(), "z7-backups-")));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const folder = join(dataDir, "backups");
  let at = new Date(2026, 5, 1, 12);
  let db: DatabaseSync | null = null;
  const h = {
    dataDir, folder,
    file: join(dataDir, "z7.db"),
    day: (n: number, hour = 12) => (at = new Date(2026, 5, n, hour)),
    /** As the app starts. */
    open: () => {
      db = openWithBackups(dataDir, at);
      const store = new ChatStore(db, createChatBus());
      return { db, store, backups: new Backups({ db, dataDir, changes: new Changes(), now: () => at }), titles: () => store.listThreads().map((c) => c.title).sort() };
    },
    close: () => {
      db?.close();
      db = null;
    },
    names: () => readdirSync(folder).filter((n) => n.endsWith(".db")).sort(),
  };
  t.after(h.close);
  return h;
}

test("one copy a day, the last seven days are kept, and only the user may read them", async (t) => {
  const h = home(t);
  const { backups } = h.open();
  for (let day = 1; day <= 9; day++) {
    h.day(day);
    await backups.daily();
    await backups.daily();
  }
  assert.deepEqual(h.names(), [3, 4, 5, 6, 7, 8, 9].map((d) => `day_2026-06-0${d}_120000.db`));
  h.day(9, 15);
  await backups.make();
  assert.deepEqual(h.names().slice(-2), ["day_2026-06-08_120000.db", "day_2026-06-09_150000.db"], "a second one of a day takes the place of the first, not of another day");
  assert.equal(statSync(h.folder).mode & 0o777, 0o700);
  assert.equal(statSync(join(h.folder, h.names()[0]!)).mode & 0o777, 0o600);
  assert.equal(backups.view().copies.length, 7);
  assert.equal(backups.view().problem, null);
});

test("going back: at the next start the chats are as they were, nothing in them starts by itself, and what was there is kept", async (t) => {
  const h = home(t);
  const a = h.open();
  const chat = seedThread(a.store, { title: "Old" });
  const { run } = a.store.sendMessage({ commandId: "1", threadId: chat.id, text: "go", status: "queued" });
  a.db.prepare("UPDATE runs SET status = 'running' WHERE id = ?").run(run.id);
  a.db.prepare("INSERT INTO automations (id, own, enabled, fields_json, created_at) VALUES ('x', 1, 1, '{}', '2026')").run();
  a.db.prepare("INSERT INTO linked_devices (id, name, hash, added_at, seen_at) VALUES ('p', 'Phone', x'00', '2026', '2026')").run();
  await a.backups.make();
  h.day(2);
  a.store.renameThread(chat.id, "New");
  seedThread(a.store, { title: "Second" });
  const [copy] = a.backups.view().copies;
  a.backups.restore(copy!.name);
  assert.equal(a.backups.view().next, copy!.name);
  assert.deepEqual(a.titles(), ["New", "Second"], "not before the next start");
  h.close();

  const b = h.open();
  assert.deepEqual(b.titles(), ["Old"]);
  assert.match(b.backups.view().told!, /as they were on Monday.? 1 June/);
  assert.equal(b.backups.view().next, null);
  assert.notEqual(b.store.getRun(run.id)!.stopRequestedAt, null, "it does not go on where it was");
  assert.deepEqual({ ...b.db.prepare("SELECT (SELECT count(*) FROM automations WHERE enabled = 1) AS a, (SELECT count(*) FROM linked_devices) AS d").get() }, { a: 0, d: 0 });
  b.backups.forget("told");
  assert.equal(b.backups.view().told, null);
  const before = b.backups.view().copies.find((c) => c.kind === "before")!;
  b.backups.restore(before.name);
  h.close();
  assert.deepEqual(h.open().titles(), ["New", "Second"], "and back again");
});

test("a copy that is damaged, gone or from a newer app is not put back, and the chats stay", async (t) => {
  const h = home(t);
  const a = h.open();
  seedThread(a.store, { title: "Mine" });
  await a.backups.make();
  const [{ name } = { name: "" }] = a.backups.view().copies;
  assert.throws(() => a.backups.restore("../z7.db"), /not there any more/);
  a.backups.restore(name);
  writeFileSync(join(h.folder, name), "no database at all, only words".repeat(200));
  assert.throws(() => a.backups.restore(name), /damaged/);
  h.close();
  const b = h.open();
  assert.deepEqual(b.titles(), ["Mine"]);
  assert.match(b.backups.view().told!, /Nothing was put back\. This copy is damaged/);
  h.day(3);
  await b.backups.make();
  const newest = join(h.folder, b.backups.view().copies[0]!.name);
  const { DatabaseSync } = await import("node:sqlite");
  const other = new DatabaseSync(newest);
  other.exec("PRAGMA user_version = 9999");
  other.close();
  assert.throws(() => b.backups.restore(b.backups.view().copies[0]!.name), /newer Z7 Code/);
});

test("the file with the chats is damaged: the newest good copy takes its place and the damaged one is kept", async (t) => {
  const h = home(t);
  const a = h.open();
  seedThread(a.store, { title: "Mine" });
  await a.backups.make();
  h.close();
  const junk = "broken".repeat(5000);
  writeFileSync(h.file, junk);
  h.day(2);
  const b = h.open();
  assert.deepEqual(b.titles(), ["Mine"]);
  assert.match(b.backups.view().told!, /was damaged\. They are now as they were/);
  assert.equal(readFileSync(join(h.folder, "damaged_2026-06-02_120000.db"), "utf8"), junk);
  assert.ok(b.backups.view().copies.every((c) => !c.name.startsWith("damaged")), "it is not offered");
});

test("damaged and no copy: it says so and touches nothing", (t) => {
  const h = home(t);
  h.open();
  h.close();
  writeFileSync(h.file, "broken".repeat(5000));
  assert.throws(() => h.open(), /there is no copy of it yet/);
  assert.equal(existsSync(h.file), true);
  assert.match(readFileSync(h.file, "utf8"), /^broken/);
});
