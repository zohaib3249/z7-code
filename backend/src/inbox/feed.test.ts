import { test } from "node:test";
import assert from "node:assert/strict";
import type { FeedRow } from "./types.ts";
import { MethodRegistry } from "../ws/methods.ts";
import { autoHome, REPO } from "../test/autoHome.ts";
import { ME, PRIYA, words } from "../test/fakeJira.ts";

const later = () => new Promise((r) => setTimeout(r, 5));
const ago = (days: number) => new Date(Date.now() - days * 24 * 3600_000).toISOString();
let n = 5000;
const says = (who: string, body: string, at = new Date().toISOString()) => ({ id: ++n, user: { login: who }, body, created_at: at, html_url: `https://github.com/c/${n}` });

async function home(t: Parameters<typeof autoHome>[0], more: Parameters<typeof autoHome>[1]) {
  const h = await autoHome(t, more);
  const registry = new MethodRegistry();
  h.auto.register(registry);
  const call = async (name: string, params: unknown = {}) => {
    const said = await registry.call(name, params, true);
    if (!said.ok) throw new Error(said.error.message);
    return said.result;
  };
  const rows = async () => ((await call("inbox.feed")) as { rows: FeedRow[] }).rows;
  const row = async (key: string) => (await rows()).find((r) => r.key === key);
  const mark = async (key: string, how: string) => {
    await later();
    await call("inbox.mark", { keys: [key], how });
    await later();
  };
  return { ...h, rows, row, mark, call };
}
const PULL = "pull:github.com/acme/web-shop#7";

test("put away stays away until something new happens; the user's own words and programs do not bring it back", async (t) => {
  const h = await home(t, { pulls: [{ number: 7, title: "Limit logins", branch: "limit" }] });
  await h.look();
  assert.deepEqual(await h.rows(), []);
  await later();
  h.says(7, "sara", "Is it per user, @me?");
  await h.look();
  const first = (await h.row(PULL))!;
  assert.deepEqual([first.from, first.who, first.text, first.place, first.named, first.unread, first.archived, first.watched], ["github", "sara", "Is it per user, @me?", "web-shop 7", true, true, false, true]);
  await h.mark(PULL, "seen");
  assert.equal((await h.row(PULL))!.unread, false);
  await h.mark(PULL, "archive");
  assert.equal((await h.row(PULL))!.archived, true);
  h.says(7, "me", "Per user");
  h.says(7, "ci[bot]", "Preview is ready");
  await h.look();
  assert.equal((await h.row(PULL))!.archived, true);
  await later();
  h.says(7, "sara", "Thanks");
  await h.look();
  const again = (await h.row(PULL))!;
  assert.deepEqual([again.archived, again.unread, again.text], [false, true, "Thanks"]);
  await h.mark(PULL, "archive");
  await h.mark(PULL, "back");
  assert.equal((await h.row(PULL))!.archived, false);
});

test("a question stands with its pull request, and is not counted once it is put away", async (t) => {
  const h = await home(t, { pulls: [{ number: 7, title: "Limit logins", author: "sara", reviewers: ["me"], branch: "limit" }] });
  await h.look();
  const one = (await h.row(PULL))!;
  assert.deepEqual([one.needs, one.who, one.title], [true, "sara", "Limit logins"]);
  assert.equal(h.auto.pages.needs().inbox, 1);
  await h.mark(PULL, "archive");
  assert.equal(h.auto.pages.needs().inbox, 0);
  h.decisions.open({ kind: "note", key: `${PULL}|x`, threadId: null, projectId: null, title: "It waits for three days", details: { text: "", yes: null, no: "OK", url: null, href: null } });
  const now = (await h.row(PULL))!;
  assert.deepEqual([now.archived, now.needs, now.text], [false, true, "It waits for three days"]);
  assert.equal((await h.rows()).length, 1);
});

test("issues, closed pull requests and discussions that name the user are found, the older ones as read; nothing starts because of them", async (t) => {
  const h = await home(t, { pulls: [] });
  h.auto.engine.turn("mention", true);
  h.auto.engine.turn("comment", true);
  const talk = (kind: string, number: number, title: string, comments: unknown[], more = {}) => ({ kind, ...REPO, number, title, author: "sara", updatedAt: new Date().toISOString(), comments, ...more });
  h.change((w) => {
    w.talks = [
      talk("Issue", 3, "Login is slow", [says("sara", "@me can you look?", ago(3)), says("sara", "It got worse", ago(2))]),
      talk("PullRequest", 4, "Old one", [says("tom", "No name here", ago(1)), says("tom", "cc @me", ago(1))]),
      talk("Discussion", 5, "Which queue?", [says("tom", "@me-too should know", ago(1))]),
      talk("Issue", 6, "Yours now", [], { given: [{ at: ago(1), by: "sara", to: "me" }] }),
    ];
  });
  await h.look();
  const issue = (await h.row("issue:github.com/acme/web-shop#3"))!;
  assert.deepEqual([issue.named, issue.unread, issue.text, issue.place, issue.watched], [true, false, "It got worse", "acme/web-shop 3", false]);
  assert.equal((await h.row("pull:github.com/acme/web-shop#4"))!.text, "cc @me");
  assert.equal(await h.row("talk:github.com/acme/web-shop#5"), undefined, "@me-too is somebody else");
  assert.equal((await h.row("issue:github.com/acme/web-shop#6"))!.text, "Assigned it to you");
  await later();
  h.change((w) => {
    (w.talks![0]!.comments as unknown[]).push(says("sara", "@me still slow"));
  });
  await h.look();
  const news = (await h.row("issue:github.com/acme/web-shop#3"))!;
  assert.deepEqual([news.unread, news.text], [true, "@me still slow"]);
  const { events } = (await h.call("inbox.about", { key: news.key })) as { events: { text: string }[] };
  assert.deepEqual(events.map((e) => e.text), ["@me can you look?", "It got worse", "@me still slow"]);
  assert.equal(h.auto.store.runs({}).length, 0);
});

test("a GitHub that refuses to search does not keep the pull requests away", async (t) => {
  const h = await home(t, { pulls: [{ number: 7, title: "Limit logins", author: "sara", reviewers: ["me"], branch: "limit" }] });
  h.change((w) => void (w.refuse = [{ call: "query Named", say: "gh: Resource not accessible by personal access token (HTTP 403)" }]));
  await h.look();
  assert.equal((await h.row(PULL))!.needs, true);
  assert.equal(h.auto.watcher.problem("github:github.com/me"), null);
});

test("Jira: who named the user before the app looked is in the Inbox as read, and nothing answers it", async (t) => {
  const h = await home(t, { jira: true });
  h.auto.engine.turn("mention", true);
  const rates = h.jira.add({ key: "APP-1", summary: "Rates are late", assignee: PRIYA, updated: ago(4) });
  h.jira.say(rates.key, PRIYA, { type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "mention", attrs: { id: ME.accountId, text: "@Me" } }, { type: "text", text: " any idea?" }] }] });
  h.jira.add({ key: "APP-2", summary: "Not about them", assignee: PRIYA, description: words("Nothing") });
  await h.look();
  const row = (await h.row(`ticket:${rates.key}`))!;
  assert.deepEqual([row.from, row.named, row.unread, row.needs, row.title], ["jira", true, false, false, "Rates are late"]);
  assert.equal((await h.rows()).filter((r) => r.from === "jira").length, 1);
  assert.equal(h.auto.store.runs({}).length, 0);
});
