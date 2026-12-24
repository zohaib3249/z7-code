import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { openDb } from "../db.ts";
import { Changes } from "../lib/changes.ts";
import { MemorySecrets } from "../lib/keychain.ts";
import { FakeSlack, fillSlack, GOOD_TOKEN, linkTo } from "../test/fakeSlack.ts";
import { tempHome } from "../test/tempHome.ts";
import { linkParts } from "./api.ts";
import { Slack } from "./slack.ts";
import { plainText } from "./words.ts";

const NOW = Math.floor(Date.now() / 1000);
async function setup(t: TestContext, connect = true) {
  const home = tempHome();
  const fake = new FakeSlack();
  const base = await fake.start();
  const db = openDb(join(home.dir, "db"));
  const secrets = new MemorySecrets();
  const changes = new Changes();
  const slack = new Slack(db, secrets, changes, base);
  t.after(() => {
    fake.stop();
    db.close();
    home.cleanup();
  });
  if (connect) await slack.connect(GOOD_TOKEN);
  return { fake, base, db, secrets, slack, changes };
}

test("connect: only the user's token, tried first, kept in the Keychain and nowhere else; still there after a restart", async (t) => {
  const { fake, base, db, secrets, slack, changes } = await setup(t, false);
  const said: string[] = [];
  t.mock.method(console, "error", (...a: unknown[]) => said.push(a.map(String).join(" ")));
  await assert.rejects(slack.connect(["xoxb", "1234567890", "abc"].join("-")), /token of the bot/);
  await assert.rejects(slack.connect(["xoxe.xoxp", "1234567890"].join("-")), /Token Rotation/);
  await assert.rejects(slack.connect("xoxp-wrong-token-x"), /does not take this token/);
  assert.deepEqual([slack.view().state, secrets.values.size], ["none", 0]);
  fake.rights = "channels:history,channels:read,users:read";
  const v = await slack.connect(` ${GOOD_TOKEN}\n`);
  assert.deepEqual([v.state, v.team, v.name], ["ok", "Acme", "abdullah"]);
  assert.ok(v.missing.includes("search:read") && !v.missing.includes("users:read"));
  assert.equal(secrets.values.get("slack"), GOOD_TOKEN);
  assert.ok(![JSON.stringify(v), JSON.stringify(db.prepare("SELECT * FROM slack").all()), ...said].some((s) => s.includes(GOOD_TOKEN)));

  const later = new Slack(db, secrets, changes, base);
  assert.equal(later.view().team, "Acme");
  fake.tokenWorks = false;
  await assert.rejects(later.search("x"), /no longer takes your token. Connect Slack again/);
  assert.equal(later.view().state, "signed-out");
  await later.disconnect();
  assert.deepEqual([later.view().state, secrets.values.size], ["none", 0]);
});

test("a thread by the link to any of its messages: names, links, files, answers further in, over many pages", async (t) => {
  const { fake, slack } = await setup(t);
  const link = fillSlack(fake, NOW);
  const r = await slack.read({ link });
  assert.deepEqual([r.place, r.people, r.note], ["#backend in Acme", ["Priya S", "Omar", "Abdullah"], null]);
  assert.match(r.title, /^#backend: The export of the weekly report/);
  const rows = r.text.split("\n");
  assert.match(rows[0]!, /^\[\d{4}-\d\d-\d\d \d\d:\d\d\] Priya S: The export .* @Omar can you look\? More than 50k rows & it stops after 30 s$/);
  assert.match(rows[1]!, /^ {4}\[.*\] Omar: Looked at it/);
  assert.match(r.text, /See #general for what they told us\.\n {6}\(file: finance-columns\.xlsx\)/);
  assert.equal(rows.filter((x) => x.includes("Thursday works")).length, 1);
  assert.ok(fake.asked.filter((a) => a.method === "conversations.replies").length >= 3, "more than one page");
  // A link to an answer, that does not say it is one.
  const answer = fake.messages.CBACK1!.find((m) => m.text === "Thursday works.")!;
  assert.equal((await slack.read({ link: linkTo("CBACK1", answer.ts) })).text, r.text);
  await assert.rejects(slack.read({ link: "https://other.slack.com/archives/CBACK1/p1700000000000100" }), /another workspace/);
  await assert.rejects(slack.read({ link: "https://example.com/archives/CBACK1/p1700000000000100" }), /not a link to a Slack message/);
  await assert.rejects(slack.read({ link: linkTo("CNOPE1", "1700000000.000100") }), /can't see it/);
  assert.ok(fake.asked.every((a) => /^(auth\.test|conversations\.(list|info|history|replies)|users\.(info|list)|search\.messages)$/.test(a.method)), "it only ever reads");
});

test("a stretch of a channel with its threads, oldest first; channels and search", async (t) => {
  const { fake, slack } = await setup(t);
  fillSlack(fake, NOW);
  fake.say("CBACK1", "UOMAR1", "joined", NOW - 3000, { subtype: "channel_join" });
  const day = await slack.read({ channel: "CBACK1", since: new Date((NOW - 24 * 3600) * 1000).toISOString(), until: null });
  assert.ok(!day.text.includes("Morning") && !day.text.includes("joined"));
  assert.ok(day.text.indexOf("times out") < day.text.indexOf("    [") && day.text.indexOf("Thursday works") < day.text.indexOf("@here no deploys"));
  await assert.rejects(slack.read({ channel: "CGENER", since: new Date((NOW - 3600) * 1000).toISOString(), until: null }), /Nobody wrote in #general/);
  assert.deepEqual((await slack.channels("")).map((c) => c.name).sort(), ["#backend", "#general", "#launch-plan", "Priya S", "abdullah, omar, priya"]);
  assert.deepEqual((await slack.channels("back")).map((c) => c.id), ["CBACK1"]);
  const found = await slack.search("export done");
  assert.deepEqual([found.length, found[0]!.who, found[0]!.channel], [1, "Priya S", "Priya S"]);
  fake.say("GGROUP", "UOMAR1", "lunch?", NOW - 100);
  assert.equal((await slack.search("lunch"))[0]!.channel, "abdullah, omar, priya");
});

test("Slack asks to wait: it waits as long as asked, and says so when that is too long; missing right and a broken line in plain words", async (t) => {
  const { fake, slack } = await setup(t);
  const link = fillSlack(fake, NOW);
  fake.next = [{ wait: 1 }];
  const before = Date.now();
  await slack.read({ link });
  assert.ok(Date.now() - before >= 990);
  fake.next = [{ wait: 600 }];
  await assert.rejects(slack.search("export"), /slow down. Try again in 10 minutes/);
  fake.next = [{ error: "missing_scope" }];
  await assert.rejects(slack.search("export"), /missing a right.*install the app again/);
  assert.equal(slack.view().state, "ok");
  fake.next = [503];
  await assert.rejects(slack.search("export"), /has a problem right now/);
  assert.equal(slack.view().state, "unreachable");
});

test("links and Slack's own writing", () => {
  assert.deepEqual(linkParts("https://acme.slack.com/archives/C1ABC/p1700000000123456?thread_ts=1699999999.000100&cid=C1ABC"), { host: "acme.slack.com", channel: "C1ABC", ts: "1700000000.123456", thread: "1699999999.000100" });
  for (const bad of ["http://acme.slack.com/archives/C1ABC/p1700000000123456", "https://slack.com.evil.test/archives/C1ABC/p1700000000123456", "https://acme.slack.com/archives/C1ABC", "x"]) assert.equal(linkParts(bad), null);
  const names = { person: (id: string) => ({ U1: "Ann" })[id] ?? id, channel: (id: string) => id };
  assert.equal(plainText("<@U1> <#C1|dev> <!here> <!subteam^S1|@devs> <https://a.b/c|docs> <https://a.b> <mailto:x@y.z|x@y.z> &lt;@U1&gt;", names), "@Ann #dev @here @devs docs (https://a.b/c) https://a.b x@y.z <@U1>");
});
