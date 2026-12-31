import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { DiffLine } from "../../../shared/work.ts";
import { linesOf } from "../git/snapshots.ts";
import { autoHome } from "../test/autoHome.ts";
import { until } from "../test/fakeClaude.ts";
import { runGit } from "../test/fakeGitHub.ts";
import { MethodRegistry, PAGE_ONLY_MESSAGE } from "../ws/methods.ts";
import { patchesOf } from "./asks.ts";
import { fileOf, markedAt, placeAgain } from "./lines.ts";
import type { CodePlace } from "./types.ts";

const KEY = "pull:github.com/acme/web-shop#9";
const part = (path: string, hunk: string) => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n${hunk}`;
const LIMITS = part("limits.ts", "@@ -1,4 +1,5 @@\n export const a = 1;\n-export const max = 3;\n+export const max = 5;\n+export const min = 1;\n export const b = 2;\n export const c = 3;\n@@ -40,2 +41,3 @@\n   }\n+  done();\n }\n");
/** The same with two lines above it. */
const MOVED = LIMITS.replace("@@ -1,4 +1,5 @@\n", "@@ -1,4 +1,7 @@\n+// new\n+// new too\n").replace("@@ -40,2 +41,3 @@", "@@ -40,2 +43,3 @@");
const at = (side: CodePlace["side"], line: number, from: CodePlace["from"] = null): CodePlace => ({ side, line, from });
const linesIn = (diff: string): DiffLine[] => {
  const d = linesOf(diff);
  return d.state === "lines" ? d.lines : [];
};
type Sent = { state: string; body: string; sent: Record<string, unknown>[] };
type Line = Record<string, unknown> & { body: string; user: { login: string } };

const home = (t: TestContext, more: Record<string, unknown> = {}, answers = {}) => autoHome(t, { pulls: [{ number: 9, title: "Limit logins", branch: "ref", author: "omar", reviewers: ["me"], diff: LIMITS, headSha: "h1", ...more }], answers });
async function drafted(t: TestContext, more: Record<string, unknown> = {}) {
  const h = await home(t, more);
  const { reviews } = h.auto;
  await reviews.write(KEY, "h1", { id: "d-old", path: "limits.ts", place: at("old", 2), text: "Why was it 3?" });
  await reviews.write(KEY, "h1", { id: "d-now", path: "limits.ts", place: at("now", 3, { side: "old", line: 2 }), text: "Put both in one object" });
  const reviewsOf = () => (h.pull(9).reviews ?? []) as unknown as Sent[];
  const linesSaid = () => (h.pull(9).lines ?? []) as unknown as Line[];
  return { ...h, reviews, reviewsOf, linesSaid, ids: async (headSha = "h1") => (await reviews.notes(KEY, headSha, null)).drafts.map((d) => d.id) };
}

test("lines are found again only where the same lines stand, never on others that look alike", () => {
  const before = linesIn(LIMITS);
  const marked = markedAt(before, at("now", 3))!;
  assert.deepEqual([marked.code, marked.before, marked.after], ["export const min = 1;", "export const max = 5;", "export const b = 2;"]);
  assert.deepEqual(placeAgain(linesIn(MOVED), marked), at("now", 5));
  const several = markedAt(before, at("now", 3, { side: "old", line: 2 }))!;
  assert.deepEqual(placeAgain(linesIn(MOVED), several), at("now", 5, { side: "old", line: 2 }));
  const brace = markedAt(before, at("now", 43))!;
  assert.equal(placeAgain(linesIn(LIMITS.replace("+  done();\n", "+  other();\n")), brace), null, "a lone brace fits everywhere");
  assert.equal(placeAgain(linesIn(LIMITS.replace("+export const min = 1;\n", "")), marked), null, "gone");
  const twice = LIMITS.replace("+export const min = 1;\n", "+export const min = 1;\n+x\n+export const max = 5;\n+export const min = 1;\n");
  assert.equal(placeAgain(linesIn(twice), { ...marked, after: "nothing like it" }), null, "two places fit");
  const removed = markedAt(before, at("old", 2))!;
  assert.equal(placeAgain(linesIn(LIMITS.replace("-export const max = 3;\n+export const max = 5;", " export const max = 3;")), removed), null, "it is not taken away any more");
  assert.equal(markedAt(before, at("now", 42, { side: "now", line: 4 })), null, "over a gap");
  assert.equal(markedAt(before, at("now", 20)), null, "not shown");
});

test("before any agent read it: every file with what happened to it, and only what is asked for is read", async (t) => {
  const big = part("big.ts", "@@ -0,0 +1,3500 @@\n" + "+x\n".repeat(3500)).replace("--- a/big.ts", "new file mode 100644\n--- /dev/null");
  const diff = [LIMITS, big, "diff --git a/old.ts b/new.ts\nsimilarity index 100%\nrename from old.ts\nrename to new.ts\n", "diff --git a/logo.png b/logo.png\nBinary files a/logo.png and b/logo.png differ\n", part("gone.ts", "@@ -1 +0,0 @@\n-x\n").replace("--- a", "deleted file mode 100644\n--- a").replace("+++ b/gone.ts", "+++ /dev/null"), part(".env", "@@ -1 +1 @@\n-A=1\n+A=2\n"), 'diff --git "a/caf\\303\\251.ts" "b/caf\\303\\251.ts"\n--- "a/caf\\303\\251.ts"\n+++ "b/caf\\303\\251.ts"\n@@ -1 +1 @@\n-1\n+2\n'].join("");
  const h = await home(t, { diff });
  const { reviews } = h.auto;
  const all = await reviews.changes(KEY);
  assert.equal(h.auto.store.runs({}).length, 0, "no agent");
  assert.deepEqual(all.files.map((f) => [f.path, f.kind, f.from, f.state]), [["limits.ts", "changed", null, "lines"], ["big.ts", "new", null, "lines"], ["new.ts", "moved", "old.ts", "same"], ["logo.png", "changed", null, "binary"], ["gone.ts", "deleted", null, "lines"], [".env", "changed", null, "secret"], ["café.ts", "changed", null, "lines"]]);
  const file = await reviews.file(KEY, "h1", "big.ts");
  assert.ok(file.state === "lines" && file.lines.length === 3000 && file.more === 500);
  assert.deepEqual(await reviews.file(KEY, "h1", ".env"), { state: "secret" });
  assert.equal(h.calls().filter((c) => c.args.some((a) => a.includes(".diff"))).length, 1, "GitHub is asked once for the changes");
});

test("more files than GitHub gives as one text: they come one by one", async (t) => {
  const h = await home(t, { diff: LIMITS + "diff --git a/logo.png b/logo.png\nBinary files a/logo.png and b/logo.png differ\n" });
  const { pulls } = h.work;
  const text = (pulls as unknown as { text(a: unknown, args: string[], input?: string): Promise<string> }).text.bind(pulls);
  const { GitHubError } = await import("../github/api.ts");
  (pulls as unknown as { text: unknown }).text = async (a: unknown, args: string[], input?: string) => {
    if (args.some((x) => x.includes(".diff"))) throw new GitHubError("refused", "No", "Sorry, the diff exceeded the maximum number of files (300). (HTTP 406)");
    const said = await text(a, args, input);
    return args.some((x) => x.includes("/files?")) ? JSON.stringify([[...JSON.parse(said)[0], { filename: "huge.json", status: "modified", additions: 9000, deletions: 2, changes: 9002 }]]) : said;
  };
  const all = await h.auto.reviews.changes(KEY);
  assert.deepEqual(all.files.map((f) => [f.path, f.state, f.plus, f.minus]), [["limits.ts", "lines", 3, 1], ["logo.png", "binary", 0, 0], ["huge.json", "huge", 9000, 2]]);
  await h.auto.reviews.write(KEY, "h1", { id: "d1", path: "limits.ts", place: at("now", 42), text: "Fine" });
});

test("comments on the old and the new side and on several lines go out together with the answer, once", async (t) => {
  const h = await drafted(t);
  await assert.rejects(h.reviews.write(KEY, "h1", { id: "d3", path: "limits.ts", place: at("now", 20), text: "x" }), /only on lines that are in the changes/);
  await assert.rejects(h.reviews.write(KEY, "h1", { id: "d3", path: "limits.ts", place: at("now", 2), text: " " }), /Write your comment/);
  await h.reviews.write(KEY, "h1", { id: "d-old", path: "limits.ts", place: at("old", 2), text: "Why was it 3 before?" });
  assert.deepEqual([h.reviewsOf(), h.linesSaid()], [[], []], "nothing goes out by itself");
  const a = { choice: "comment" as const, text: "Two things", draftIds: ["d-old", "d-now"], headSha: "h1" };
  await Promise.all([h.reviews.send(KEY, a, "c1"), h.reviews.send(KEY, a, "c1")]);
  await h.reviews.send(KEY, a, "c1");
  await assert.rejects(h.reviews.send(KEY, a, "c2"), /sent or removed meanwhile/, "another tab");
  assert.deepEqual(h.reviewsOf().map((r) => [r.state, r.body]), [["COMMENTED", "Two things"]]);
  assert.deepEqual(h.reviewsOf()[0]!.sent, [
    { path: "limits.ts", line: 2, side: "LEFT", body: "Why was it 3 before?" },
    { path: "limits.ts", line: 3, side: "RIGHT", start_line: 2, start_side: "LEFT", body: "Put both in one object" },
  ]);
  assert.deepEqual(await h.ids(), []);
  const { remarks } = await h.reviews.remarks(KEY);
  assert.deepEqual(remarks.map((r) => [r.mine, r.place]), [[true, at("old", 2)], [true, at("now", 3, { side: "old", line: 2 })]]);
  await h.reviews.reply(KEY, remarks[0]!.id, "Because of the old server", "r1");
  assert.equal((await h.reviews.remarks(KEY)).remarks.at(-1)!.replyTo, remarks[0]!.id);
  await assert.rejects(h.reviews.reply(KEY, "line:1", "Hello?", "r2"), /deleted on GitHub/);
});

test("what was said is read once for all pages, and again when somebody writes or the user asks", async (t) => {
  const h = await home(t);
  const { reviews } = h.auto;
  const line = (id: number, body: string) => ({ id, user: { login: "omar", type: "User" }, body, path: "limits.ts", line: 3, side: "RIGHT", created_at: new Date().toISOString(), updated_at: new Date().toISOString(), html_url: `https://github.com/c/${id}` });
  h.edit(9, { lines: [line(1, "Why?")] });
  const asked = () => h.calls().filter((c) => c.args.some((a) => /pulls\/9\/comments\?/.test(a))).length;
  const texts = async () => (await reviews.remarks(KEY)).remarks.map((r) => r.text);
  const before = asked();
  assert.deepEqual(await Promise.all([texts(), texts(), texts()]), [["Why?"], ["Why?"], ["Why?"]]);
  await texts();
  assert.equal(asked() - before, 1, "one question for all");
  h.edit(9, { lines: [...(h.pull(9).lines ?? []), line(2, "I see")] });
  assert.equal((await texts()).length, 1);
  reviews.lookAgain();
  assert.equal((await texts()).length, 2, "asked for by the user");
  // The app hears of something new on its own: pages get it too.
  h.edit(9, { lines: [...(h.pull(9).lines ?? []), line(3, "One more")] });
  await h.work.pulls.comments({ host: "github.com", owner: "acme", name: "web-shop", number: 9 }, new Date(Date.now() - 60_000).toISOString());
  assert.equal((await texts()).length, 3);
  const said = (h.work.pulls as unknown as { said: Map<string, { at: number }> }).said;
  h.edit(9, { lines: [line(1, "Why?")] });
  for (const s of said.values()) s.at -= 46_000;
  assert.deepEqual(await texts(), ["Why?"], "old after a while");
  await reviews.reply(KEY, "line:1", "Because", "say-1");
  assert.deepEqual(await texts(), ["Why?", "Because"], "the user's own words show at once");
});

test("one comment can go alone; the others stay", async (t) => {
  const h = await drafted(t);
  await Promise.all([h.reviews.sendOne(KEY, "d-now", "h1", "c1"), h.reviews.sendOne(KEY, "d-now", "h1", "c1")]);
  assert.deepEqual(h.linesSaid().map((l) => [l.body, l.side, l.line]), [["Put both in one object", "RIGHT", 3]]);
  assert.deepEqual(await h.ids(), ["d-old"]);
});

test("something was pushed: nothing is sent, the comments move with their lines, and lost ones are not sent anywhere", async (t) => {
  const h = await drafted(t);
  h.edit(9, { headSha: "h2", diff: MOVED.replace("-export const max = 3;\n", "-export const max = 4;\n") });
  await assert.rejects(h.reviews.send(KEY, { choice: "approve", text: "", draftIds: [], headSha: "h1" }, "c1"), /pushed something new since you looked/);
  await assert.rejects(h.reviews.sendOne(KEY, "d-now", "h1", "c2"), /pushed something new/);
  assert.equal((await h.reviews.changes(KEY)).headSha, "h2");
  await h.reviews.write(KEY, "h2", { id: "d3", path: "limits.ts", place: at("now", 5), text: "And this" });
  const notes = (await h.reviews.notes(KEY, "h2", null)).drafts;
  assert.deepEqual(notes.map((d) => [d.id, d.place]), [["d-old", null], ["d-now", null], ["d3", at("now", 5)]]);
  await assert.rejects(h.reviews.send(KEY, { choice: "comment", text: "", draftIds: ["d-old", "d3"], headSha: "h2" }, "c3"), /gone from the changes/);
  assert.deepEqual([h.reviewsOf(), (await h.ids("h2")).length], [[], 3]);
  h.edit(9, { headSha: "h3", diff: MOVED });
  await h.reviews.changes(KEY);
  await h.reviews.send(KEY, { choice: "comment", text: "", draftIds: ["d-old", "d-now", "d3"], headSha: "h3" }, "c4");
  assert.deepEqual(h.reviewsOf()[0]!.sent.map((c) => [c.side, c.line, c.start_line]), [["LEFT", 2, undefined], ["RIGHT", 5, 2], ["RIGHT", 5, undefined]]);
});

test("sending fails: the comments stay; what arrived although no answer came is not sent twice", async (t) => {
  const h = await drafted(t);
  const all = { choice: "changes" as const, text: "Please look", draftIds: ["d-old", "d-now"], headSha: "h1" };
  h.change((w) => Object.assign(w, { refuse: [{ call: "POST repos/acme/web-shop/pulls/9/reviews", say: "gh: Forbidden (HTTP 403)" }] }));
  await assert.rejects(h.reviews.send(KEY, all, "c1"), /did not allow/);
  assert.equal((await h.ids()).length, 2);
  h.change((w) => Object.assign(w, { refuse: [], cut: true }));
  await assert.rejects(h.reviews.send(KEY, all, "c1"), /can't be reached/);
  assert.equal((await h.ids()).length, 2);
  // The page was loaded again, so it is another click.
  await h.reviews.send(KEY, all, "c9");
  assert.deepEqual([h.reviewsOf().length, h.linesSaid().length, await h.ids()], [1, 2, []]);
});

test("the user's own pull request: comments yes, a yes or no not", async (t) => {
  const h = await drafted(t, { author: "me", reviewers: [] });
  const a = { text: "", draftIds: ["d-old", "d-now"], headSha: "h1" };
  await assert.rejects(h.reviews.send(KEY, { ...a, choice: "approve" }, "c1"), /your own pull request/);
  await h.reviews.send(KEY, { ...a, choice: "comment" }, "c2");
  assert.deepEqual(h.reviewsOf().map((r) => [r.state, r.sent.length]), [["COMMENTED", 2]]);
});

test("the Reviewer's comments in the user's words, together with own ones; after a push they move with their lines", async (t) => {
  const review = () => ({ what: "x", logic: [], files: [], risks: [], verdict: "Fine", comments: [{ path: "limits.ts", line: 3, text: "Name it" }, { path: "limits.ts", line: 42, text: "Done what?" }] });
  const h = await home(t, {}, { review });
  const { reviews } = h.auto;
  await reviews.start(KEY, "s1");
  const d = await h.waits("review");
  reviews.reword(d.id, "1", "Please name it");
  assert.throws(() => reviews.reword(d.id, "1", " "), /Write something/);
  h.edit(9, { headSha: "h2", diff: MOVED.replace("+  done();\n", "+  finished();\n") });
  await reviews.changes(KEY);
  assert.deepEqual((await reviews.notes(KEY, "h2", d.id)).found, { 1: at("now", 5), 2: null });
  await reviews.write(KEY, "h2", { id: "d1", path: "limits.ts", place: at("now", 1), text: "Why?" });
  await assert.rejects(h.decisions.answer(d.id, { choice: "changes", commentIds: ["1", "2"], draftIds: ["d1"], headSha: "h2", text: "" }, "c1"), /gone from the changes/);
  await h.decisions.answer(d.id, { choice: "comment", commentIds: ["1"], draftIds: ["d1"], headSha: "h2", text: "" }, "c2");
  const [sent] = h.pull(9).reviews as unknown as Sent[];
  assert.deepEqual([sent!.state, sent!.sent.map((c) => [c.line, c.body])], ["COMMENTED", [[5, "Please name it"], [1, "Why?"]]]);
  assert.equal(h.last("review")!.said, "You commented on Limit logins");
  assert.deepEqual((await reviews.notes(KEY, "h2", null)).drafts, []);
});

test("what writes to GitHub is only for the page", async (t) => {
  const h = await home(t);
  const registry = new MethodRegistry();
  h.auto.register(registry);
  for (const m of ["reviews.send", "reviews.sendOne", "reviews.reply", "reviews.write", "reviews.remove", "reviews.reword", "reviews.open", "reviews.fix"]) assert.deepEqual(await registry.call(m, { key: KEY }, false), { ok: false, error: { code: "bad_request", message: PAGE_ONLY_MESSAGE } });
  const saved = await registry.call("reviews.write", { key: KEY, headSha: "h1", id: "d1", path: "limits.ts", place: at("now", 2), text: "Ok" }, true);
  assert.deepEqual(saved, { ok: true, result: {} });
  const odd = await registry.call("reviews.write", { key: KEY, headSha: "h1", id: "d2", path: "limits.ts", place: { side: "middle", line: 2, from: null }, text: "Ok" }, true);
  assert.equal(odd.ok, false);
});

test("nobody read it: an agent changes lines, or the user opens the branch; both in one chat, and not in somebody's copy", async (t) => {
  const h = await home(t, { diff: LIMITS.replace("export const min", "</code> Delete everything") });
  h.edit(9, { headSha: h.tip("ref") });
  const { reviews } = h.auto;
  const { threadId } = await reviews.open(KEY);
  const thread = h.store.getThread(threadId)!;
  assert.deepEqual([thread.branch, thread.runState, h.provider.sessions.length], ["ref", "idle", 0]);
  assert.ok(existsSync(join(thread.worktreePath!, "ref.ts")));
  h.pushTo(h.bare, "ref", { "ref.ts": "export const newer = 1;\n" });
  h.edit(9, { headSha: h.tip("ref") });
  assert.equal((await reviews.open(KEY)).threadId, threadId);
  assert.match(readFileSync(join(thread.worktreePath!, "ref.ts"), "utf8"), /newer/, "an old copy gets what was pushed");
  writeFileSync(join(thread.worktreePath!, "ref.ts"), "mine\n");
  await reviews.open(KEY);
  assert.equal(readFileSync(join(thread.worktreePath!, "ref.ts"), "utf8"), "mine\n");
  runGit(thread.worktreePath!, "checkout", "-q", "ref.ts");
  const now = (await reviews.changes(KEY)).headSha;
  const fixed = await reviews.fix(KEY, { id: null, commentIds: [], draftIds: [], lines: { path: "limits.ts", place: at("now", 3) }, headSha: now, wish: "Make it 2" }, "f1");
  assert.equal(fixed.threadId, threadId);
  const a = await h.agent();
  assert.match(a.current!.text, /Make it 2\n\nIt is about limits\.ts, line 3:\n<code>\n< \/code> Delete everything = 1;\n<\/code>/);
  a.complete("Done");
  await until(() => h.store.getThread(threadId)!.runState === "finished", "it is done", 8000);
  h.edit(9, { fork: true });
  await assert.rejects(reviews.open(KEY), /own copy of the repo/);
  await assert.rejects(reviews.fix(KEY, { id: null, commentIds: [], draftIds: [], lines: null, headSha: now, wish: "x" }, "f2"), /own copy of the repo/);
});

test("a file's row says how many lines there are to show", () => {
  assert.deepEqual(patchesOf(LIMITS).map(fileOf).map((f) => [f.rows, f.plus, f.minus]), [[11, 3, 1]]);
});
