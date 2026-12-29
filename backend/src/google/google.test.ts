import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { openDb } from "../db.ts";
import { Changes } from "../lib/changes.ts";
import { MemorySecrets } from "../lib/keychain.ts";
import { CLIENT, FakeGoogle, NOTES_AND_TRANSCRIPT } from "../test/fakeGoogle.ts";
import { tempHome } from "../test/tempHome.ts";
import { Google, ownClient } from "./google.ts";

async function setup(t: TestContext) {
  const home = tempHome();
  const fake = new FakeGoogle();
  const base = await fake.start();
  const db = openDb(join(home.dir, "db"));
  const secrets = new MemorySecrets();
  const make = () => new Google(db, secrets, new Changes(), base);
  const google = make();
  t.after(() => {
    fake.stop();
    db.close();
    home.cleanup();
  });
  for (let i = 1; i <= 3; i++) fake.files.push({ id: `file-${i}`, name: `Sync ${i} (2026-12-2${i} at 15:00 GMT+1) – Transcript`, createdTime: `2026-12-2${i}T15:00:00Z`, text: NOTES_AND_TRANSCRIPT });
  /** The browser: goes to Google and comes back. */
  const visit = async (g: Google, url: string) => new URL((await fetch(url, { redirect: "manual" })).headers.get("location")!).searchParams;
  const signIn = async (g = google) => g.signedIn(await visit(g, (await g.start(CLIENT, 4310)).url));
  return { fake, base, db, secrets, google, make, visit, signIn };
}

test("sign-in: with PKCE, back to our own address, only once, only what was started here; secrets only in the Keychain", async (t) => {
  const { fake, db, secrets, google, visit, signIn } = await setup(t);
  await assert.rejects(google.start({ clientId: "x", secret: CLIENT.secret }, 1), /whole client ID/);
  await assert.rejects(google.signedIn(new URLSearchParams("state=x&code=good-code")), /not started here/);
  const { url } = await google.start(CLIENT, 4310);
  const asked = new URL(url).searchParams;
  assert.deepEqual([asked.get("redirect_uri"), asked.get("code_challenge_method"), asked.get("scope")], ["http://127.0.0.1:4310/api/google/signed-in", "S256", "openid email https://www.googleapis.com/auth/drive.meet.readonly"]);
  assert.ok(!url.includes(CLIENT.secret) && google.view().waiting);
  const back = await visit(google, url);
  await google.signedIn(back);
  await assert.rejects(google.signedIn(back), /not started here/);
  const v = google.view();
  assert.deepEqual([v.state, v.email, v.waiting, v.problem], ["ok", "me@acme.test", false, null]);
  const open = JSON.stringify([v, db.prepare("SELECT * FROM google").all()]);
  assert.ok(!open.includes(CLIENT.secret) && !open.includes("refresh-1") && !open.includes("access-"));
  assert.match(secrets.values.get("google")!, /refresh-1/);

  fake.denies = true;
  await assert.rejects(signIn(), /did not allow it/);
  fake.denies = false;
  fake.scope = "openid email";
  await assert.rejects(signIn(), /was not ticked/);
  assert.match(google.view().problem!, /not ticked/);
  assert.equal(google.view().state, "ok", "the old sign-in still works");
});

test("lists page by page and reads one; a new access token when the old one is over; still there after a restart", async (t) => {
  const { fake, make, signIn } = await setup(t);
  await signIn();
  const google = make();
  const first = await google.list(null);
  assert.deepEqual(first.transcripts.map((f) => [f.title, f.at]), [["Sync 3", "2026-12-23T14:00:00.000Z"], ["Sync 2", "2026-12-22T14:00:00.000Z"]]);
  assert.deepEqual((await google.list(first.next)).transcripts.map((f) => f.id), ["file-1"]);
  fake.expire();
  const m = await google.read("file-1");
  assert.deepEqual([m.title, m.people.length], ["Sync 1", 3]);
  await assert.rejects(google.read("../../x"), /no transcript/);
  fake.next = [429, { status: 403, reason: "accessNotConfigured" }];
  await assert.rejects(google.list(null), /Drive API is not switched on/);
  fake.next = [500];
  await assert.rejects(google.list(null), /has a problem/);
  assert.equal(google.view().state, "unreachable");
});

test("Google ended the sign-in: said in plain words, and one press signs in again with the known client", async (t) => {
  const { fake, google, secrets, visit, signIn } = await setup(t);
  await signIn();
  fake.signedIn = false;
  fake.expire();
  await assert.rejects(google.list(null), /Google ended the sign-in. Sign in again/);
  assert.equal(google.view().state, "signed-out");
  await google.signedIn(await visit(google, (await google.start(null, 4310)).url));
  assert.equal(google.view().state, "ok");
  await google.disconnect();
  assert.deepEqual([google.view().state, secrets.values.size, fake.signedIn], ["none", 0, false]);
});

test("a client that comes with the app: one press is enough, also after disconnecting", async (t) => {
  const { base, db, secrets, visit, google: without } = await setup(t);
  assert.equal(without.view().ready, false);
  await assert.rejects(without.start(null, 4310), /Choose the file from Google again/);
  const google = new Google(db, secrets, new Changes(), base, CLIENT);
  assert.equal(google.view().ready, true);
  for (let i = 0; i < 2; i++) {
    await google.signedIn(await visit(google, (await google.start(null, 4310)).url));
    assert.equal(google.view().state, "ok");
    assert.deepEqual([(await google.disconnect()).state, google.view().ready], ["none", true]);
  }
  assert.deepEqual(ownClient(JSON.stringify({ installed: { client_id: "a", client_secret: "b" } })), { clientId: "a", secret: "b" });
  assert.equal(ownClient("{}"), null);
});
