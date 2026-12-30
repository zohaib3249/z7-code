import { test } from "node:test";
import assert from "node:assert/strict";
import type { GitHubRepo, LocalRepo, Project, RepoList, Thread } from "../../../shared/protocol.ts";
import { WITHOUT_REPO } from "../../../shared/withoutRepo.ts";
import { age, cards, chatMark, isSettled, listProblem, NO_REPO, OPEN_FOLDER, recentProject, repoIn, search, shortAge, startPlaces, startsIn, tree } from "./sidebar.ts";

const project = (id: string, rootPath: string) => ({ id, title: rootPath.split("/").at(-1)!, rootPath }) as Project;
const chat = (id: string, projectId: string, updatedAt: string, more: Partial<Thread> = {}) => ({ id, title: `Chat ${id}`, projectId, updatedAt, archivedAt: null, settledAt: null, branch: null, runState: "idle", ...more }) as Thread;
const local = (projectId: string, owner: string | null, name: string, accounts: string[] = [], missing = false): LocalRepo => ({ projectId, github: owner === null ? null : { host: "github.com", owner, name }, accounts, missing, coming: false });
const remote = (owner: string, name: string, accounts: string[]): GitHubRepo => ({ host: "github.com", owner, name, accounts, private: false, archived: false, fork: false, pushedAt: null, push: true });
const list = (more: Partial<RepoList>): RepoList => ({ local: [], remote: [], accounts: [], ghMissing: false, checkedAt: null, refreshing: false, ...more });

test("repos by name; chats under their branch, newest first; put away ones apart; chats of a removed repo not at all", () => {
  const t = tree(
    [project("1", "/c/shop"), project("2", "/c/Api")],
    [chat("a", "1", "2026-01-01", { branch: "x" }), chat("b", "1", "2026-01-03", { branch: "y" }), chat("c", "1", "2026-01-02", { branch: "x" }), chat("d", "1", "2026-01-02", { archivedAt: "z" }), chat("e", "gone", "2026-01-02")],
    null,
    null,
  );
  assert.deepEqual(t.local.map((r) => [r.name, r.extra, r.branches.map((b) => [b.branch, b.chats.map((c) => c.id).join()]), r.archived.map((c) => c.id).join()]), [["Api", null, [], ""], ["shop", null, [["y", "b"], ["x", "c,a"]], "d"]]);
});

test("one list of cards: all repos and chats without one, newest first; put away ones on their own", () => {
  const t = tree([project("1", "/c/shop"), project("2", "/c/api")], [chat("a", "1", "2026-01-01", { branch: "x" }), chat("b", "2", "2026-01-03"), chat("c", WITHOUT_REPO, "2026-01-02"), chat("d", "1", "2026-01-04", { archivedAt: "z" })], null, null);
  assert.deepEqual(cards(t, false).map((c) => [c.chat.id, c.repo]), [["b", "api"], ["c", NO_REPO], ["a", "shop"]]);
  assert.deepEqual(cards(t, true).map((c) => c.chat.id), ["d"]);
});

test("the same name twice: the owner tells them apart; two clones of one repo: the folder", () => {
  const repos = list({ local: [local("1", "acme", "web"), local("2", "acme", "web"), local("3", "me", "web"), local("4", null, ""), local("5", "acme", "api")], remote: [remote("other", "Web", ["me"]), remote("other", "docs", ["me"])] });
  const t = tree([project("1", "/c/web"), project("2", "/c/old/web"), project("3", "/c/my-web"), project("4", "/x/y/web"), project("5", "/c/api")], [], repos, null);
  assert.deepEqual(Object.fromEntries(t.local.map((r) => [r.project.id, r.extra])), { 1: "/c/web", 2: "…/old/web", 3: "me", 4: "…/y/web", 5: null });
  assert.deepEqual(t.remote.map((r) => r.extra), ["other", null]);
});

test("one account: only what it can open, here and on GitHub", () => {
  const repos = list({ local: [local("1", "acme", "web", ["work"]), local("2", "me", "site", ["me"]), local("3", null, "")], remote: [remote("acme", "docs", ["work", "me"]), remote("me", "notes", ["me"])] });
  const t = tree([project("1", "/a/web"), project("2", "/a/site"), project("3", "/a/x")], [], repos, "work");
  assert.deepEqual([t.local.map((r) => r.name), t.remote.map((r) => r.repo.name)], [["web"], ["docs"]]);
});

test("search: repos here and on GitHub, chats also when put away; every word counts", () => {
  const t = tree([project("1", "/a/web")], [chat("a", "1", "1", { title: "Fix the cart" }), chat("b", "1", "1", { title: "Cart colours", archivedAt: "x" })], list({ local: [local("1", "acme", "web")], remote: [remote("acme", "cart-api", ["me"])] }), null);
  const ids = (q: string) => {
    const h = search(q, t)!;
    return [h.local.map((r) => r.name), h.chats.map((c) => c.chat.id), h.remote.map((r) => r.repo.name)];
  };
  assert.deepEqual(ids("CART"), [[], ["a", "b"], ["cart-api"]]);
  assert.deepEqual(ids("web cart fix"), [[], ["a"], []]);
  assert.deepEqual(ids("acme cart"), [[], [], ["cart-api"]]);
  assert.equal(search("  ", t), null);
  assert.deepEqual(search("app-7", t, { a: "APP-7" })!.chats.map((c) => c.chat.id), ["a"]);
});

test("a pasted address is that very repo: here, in an account, or neither", () => {
  const t = tree([project("1", "/a/web")], [], list({ local: [local("1", "acme", "web")], remote: [remote("acme", "web-api", ["me"])] }), null);
  const ids = (q: string) => {
    const h = search(q, t)!;
    return [h.local.map((r) => r.name), h.remote.map((r) => `${r.repo.owner}/${r.repo.name}`)];
  };
  assert.deepEqual(ids("https://github.com/Acme/Web.git"), [["web"], []]);
  assert.deepEqual(ids("git@github.com:acme/web-api.git"), [[], ["acme/web-api"]]);
  assert.deepEqual(ids(" github.com/sam/x/tree/main "), [[], ["sam/x"]]);
  for (const yes of ["ssh://git@github.com/acme/web.git", "https://www.github.com/acme/web/?tab=readme", "https://github.com/acme/web/pull/3#top"]) assert.deepEqual(repoIn(yes), { host: "github.com", owner: "acme", name: "web" }, yes);
  for (const no of ["", "web", "acme/web", "https://github.com/acme", "https://evil.example/github.com/acme/web", "https://github.com.evil.example/a/b"]) assert.equal(repoIn(no), null, no);
});

test("500 repos and 5000 chats are laid out quickly", () => {
  const projects = Array.from({ length: 500 }, (_, i) => project(`p${i}`, `/a/r${i}`));
  const threads = Array.from({ length: 5000 }, (_, i) => chat(`c${i}`, `p${i % 500}`, String(i)));
  const repos = list({ local: projects.map((p) => local(p.id, "me", p.title)), remote: Array.from({ length: 500 }, (_, i) => remote("me", `x${i}`, ["me"])) });
  const start = performance.now();
  assert.equal(tree(projects, threads, repos, null).local.length, 500);
  assert.ok(performance.now() - start < 200);
});

test("marks, ages, and what is said when the list from GitHub is not good", () => {
  assert.deepEqual([chatMark({ runState: "idle" }), chatMark({ runState: "queued" })?.text, chatMark({ runState: "waiting" })?.text, chatMark({ runState: "limited" })?.text], [null, "Waiting", "Needs you", "Stopped"]);
  const marked = (badge: "question" | "plan" | "fixing" | "ready", states: Parameters<typeof chatMark>[0]["runState"][]) => states.map((runState) => chatMark({ runState, badge })?.text ?? null);
  assert.deepEqual(marked("question", ["idle", "waiting", "running"]), ["Question", "Question", chatMark({ runState: "running" })?.text]);
  assert.deepEqual([marked("fixing", ["running", "finished"]), marked("ready", ["finished", "running"])], [["Fixing", "Finished"], ["Ready to merge", "Working"]]);
  assert.deepEqual(marked("plan", ["finished", "waiting"]), ["Plan ready", "Needs you"]);
  const waits = (waitsFor: string[], runState: "running" | "waiting" = "running") => chatMark({ runState, waitsFor })?.text;
  assert.deepEqual([waits(["Coder: Refund fix"]), waits(["Coder: A", "Tester: B"]), waits([]), waits(["Coder: A"], "waiting")], ["Waiting for an agent", "Waiting for 2 agents", "Working", "Needs you"]);
  const now = Date.parse("2026-01-10T00:00:00Z");
  assert.deepEqual([30, 90, 7200, 100_000, 300_000].map((s) => age(new Date(now - s * 1000).toISOString(), now)), ["just now", "1 min ago", "2 h ago", "yesterday", "3 days ago"]);
  const account = (state: "ok" | "signed-out" | "unreachable", hidden = false) => ({ host: "github.com", login: "me", state, repos: 1, hidden });
  assert.equal(listProblem(list({ accounts: [account("ok")] }), now), null);
  assert.equal(listProblem(list({ accounts: [account("signed-out", true)] }), now), null);
  assert.match(listProblem(list({ accounts: [account("signed-out")] }), now)!.text, /^me has to sign in/);
  assert.match(listProblem(list({ accounts: [account("unreachable")], checkedAt: "2026-01-09T22:00:00Z" }), now)!.text, /from 2 h ago/);
  assert.equal(listProblem(list({}), now)?.signIn, true);
  assert.equal(listProblem(list({ refreshing: true }), now), null);
});

test("chats without a repo: a group of their own, found by search, and never the repo used last", () => {
  const threads = [chat("a", "none", "2026-01-01", { title: "Name for a cat" }), chat("b", "none", "2026-01-03"), chat("c", "none", "2026-01-02", { archivedAt: "z" })];
  const t = tree([project("1", "/c/shop")], threads, null, null);
  assert.deepEqual([t.plain.chats.map((c) => c.id), t.plain.archived.map((c) => c.id), t.local[0]!.branches], [["b", "a"], ["c"], []]);
  assert.deepEqual(search("cat", t)!.chats.map((h) => [h.chat.id, h.repo]), [["a", "No repo, just chat"]]);
  assert.equal(recentProject({ projects: [project("1", "/c/shop")], threads }), "1");
  assert.equal(recentProject({ projects: [], threads }), null);
  const shop = [project("1", "/c/shop")];
  assert.equal(startsIn({ projects: shop, threads: [] }), WITHOUT_REPO, "no repo is picked for the user");
  assert.equal(startsIn({ projects: shop, threads }), WITHOUT_REPO);
  assert.equal(startsIn({ projects: shop, threads: [...threads, chat("n", "1", "2027-01-01"), chat("g", "gone", "2027-01-02")] }), "1");
});

test("the agent of a chat in another repo stands behind that chat, and on its own when that one is gone", () => {
  const chats = [chat("a", "1", "2026-01-01", { partOf: null }), chat("p", "2", "2026-01-02", { partOf: "a", branch: "orders-total" }), chat("q", "2", "2026-01-02", { partOf: "gone" })];
  const t = tree([project("1", "/c/shop"), project("2", "/c/api")], chats, null, null);
  assert.deepEqual(t.local.map((r) => r.branches.flatMap((b) => b.chats.map((c) => c.id))), [["q"], ["a"]]);
  assert.deepEqual(t.parts.get("a")?.map((p) => [p.chat.id, p.repo]), [["p", "api"]]);
  assert.deepEqual(search("orders-total", t)?.chats.map((c) => c.chat.id), ["a"], "found by the branch of its part");
});

test("chats without a branch say where they work; one that goes on by itself works, also between two answers", () => {
  const chats = [chat("a", "1", "3", { workspaceKind: "existing" }), chat("b", "1", "2", { workspaceKind: "new" }), chat("c", "1", "1", { workspaceKind: "existing" }), chat("d", "1", "0", { branch: "In your folder" })];
  const [shop] = tree([project("1", "/c/shop")], chats, null, null).local;
  assert.deepEqual(shop!.branches.map((b) => [b.title, b.branch, b.chats.map((c) => c.id).join()]), [["In your folder", null, "a,c"], ["New branch", null, "b"], ["In your folder", "In your folder", "d"]]);
  assert.deepEqual((["finished", "waiting", "failed"] as const).map((runState) => chatMark({ runState, badge: "auto" })?.text), ["Working", "Needs you", "Failed"]);
});

test("the age beside a chat is as short as it can be", () => {
  const now = Date.parse("2026-12-24T12:00:00Z");
  const ages = { "2026-12-24T11:59:30Z": "now", "2026-12-24T11:01:00Z": "59m", "2026-12-23T12:30:00Z": "23h", "2026-12-11T12:00:00Z": "13d", "2026-12-01T12:00:00Z": "3w" };
  for (const [at, age] of Object.entries(ages)) assert.equal(shortAge(at, now), age, at);
});

test("settled: by the user, merged, or quiet for long; never what works or needs the user", () => {
  const now = Date.parse("2026-01-02T12:00:00Z");
  const is = (more: Partial<Thread>) => {
    const c = chat("a", "1", "2026-01-02T11:00:00Z", more);
    return isSettled(c, chatMark(c), now);
  };
  const old = { updatedAt: "2026-01-01T12:00:00Z" };
  const said = { settledAt: "2026-01-02T11:30:00Z" };
  assert.deepEqual([is({}), is({ runState: "finished" }), is(old), is(said), is({ badge: "merged" })], [false, false, true, true, true]);
  assert.deepEqual([is({ ...old, badge: "plan" }), is({ ...old, badge: "plan", ...said }), is({ ...old, runState: "running" }), is({ ...said, runState: "waiting" }), is({ ...old, runState: "limited" })], [false, true, false, false, false]);
});

test("where a chat can start: a folder to open, no repo, then what was used last, then GitHub; not what is gone", () => {
  const places = startPlaces(
    { projects: [{ ...project("1", "/a/b/web"), createdAt: "2026-01-01" }, { ...project("2", "/a/b/notes"), createdAt: "2026-01-05" }, { ...project("3", "/a/b/api"), createdAt: "2026-01-02" }, { ...project("4", "/a/b/old"), createdAt: "2026-01-09" }], threads: [chat("x", "1", "2026-01-07"), chat("y", "3", "2026-01-03")] } as never,
    list({ local: [local("1", "acme", "shop"), { ...local("2", null, ""), plain: true }, local("3", null, ""), local("4", null, "", [], true)], remote: [remote("acme", "docs", ["me"])] }),
  );
  assert.deepEqual(places.map((p) => p.value), [OPEN_FOLDER, WITHOUT_REPO, "1", "2", "3", "github:github.com/acme/docs"]);
  assert.deepEqual(places.slice(2).map((p) => [p.label, p.note, p.icon]), [["shop", "…/b/web", "branch"], ["notes", "…/b/notes", "folder"], ["api", "…/b/api", "branch"], ["docs", "acme, on GitHub", "branch"]]);
});
