// Accepting and rejecting changes: whole files, blocks and lines. Every byte that was not picked has to stay as it is.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { AskInput } from "../providers/claude/ask.ts";
import { seedThread } from "../test/fixtures.ts";
import { withInner } from "../test/innerRepo.ts";
import { startTestServer, TestClient } from "../test/wsHarness.ts";
import { Reviews } from "./review.ts";

async function setup(t: TestContext, before: Record<string, string | Buffer> | null = {}) {
  const old = { ...process.env };
  Object.assign(process.env, { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" });
  const top = realpathSync(mkdtempSync(join(tmpdir(), "z7-review-")));
  const trash = join(top, "trash");
  mkdirSync(trash);
  process.env.FAKE_TRASH = trash;
  const s = await startTestServer();
  const dir = join(top, "repo");
  mkdirSync(dir);
  const raw = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "latin1", stdio: ["ignore", "pipe", "ignore"] });
  const git = (...args: string[]) => raw(...args).trim();
  git("init", "-q", "-b", "work");
  for (const [k, v] of [["user.name", "Ada"], ["user.email", "ada@example.com"]] as const) git("config", k, v);
  t.after(async () => {
    await s.server.close();
    await s.runs.shutdown();
    await s.work.stop();
    rmSync(top, { recursive: true, force: true });
    for (const k of Object.keys(process.env)) if (!(k in old)) delete process.env[k];
    Object.assign(process.env, old);
  });
  const put = (name: string, text: string | Buffer) => {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  };
  const { id } = seedThread(s.store, { workspaceKind: "existing", worktreePath: dir });
  if (before !== null) {
    for (const [name, text] of Object.entries(before)) put(name, text);
    git("add", "-A");
    git("commit", "-qm", "First", "--allow-empty");
  }
  const { reviews } = s.work;
  const find = async (path: string, accepted: boolean) => {
    const r = await reviews.get(id);
    const f = (accepted ? r.accepted : r.open).find((x) => x.path === path);
    assert.ok(f, `${path} is ${accepted ? "accepted" : "to review"}`);
    return { path: f.path, from: f.from, version: f.version };
  };
  const decide = async (what: "accept" | "takeBack" | "reject", path: string, lines: number[] | null = null) => reviews.decide(id, what, [await find(path, what === "takeBack")], lines);
  /** The numbers of the lines in these blocks, or of those with these texts. */
  const at = async (path: string, which: number | RegExp, accepted = false) => {
    const { from } = await find(path, accepted);
    const r = await reviews.file(id, accepted, path, from);
    assert.equal(r.state, "lines");
    return r.state === "lines" ? r.lines.filter((l) => (typeof which === "number" ? l.block === which : l.block !== null && which.test(`${l.kind === "add" ? "+" : "-"}${l.text}`))).map((l) => l.at) : [];
  };
  const list = async () => {
    const r = await reviews.get(id);
    const words = (all: typeof r.open) => all.map((f) => `${f.path}${f.from ? `<${f.from}` : ""} ${f.kind} +${f.additions} -${f.deletions}${f.clash ? "!" : ""}`);
    return { open: words(r.open), accepted: words(r.accepted) };
  };
  const undo = async () => reviews.rejectBack(id, (await reviews.get(id)).rejected!.id);
  return { ...s, dir, top, trash, id, put, git, raw, reviews, find, decide, at, list, undo, disk: (n: string) => readFileSync(join(dir, n), "latin1"), index: (n: string) => raw("cat-file", "blob", `:${n}`) };
}
const ten = Array.from({ length: 10 }, (_, i) => `line ${i + 1}\n`);
const with10 = (patch: Record<number, string>) => ten.map((l, i) => patch[i + 1] ?? l).join("");

test("one block, then lines: the index gets just these, the file stays; taken back the same way", async (t) => {
  const s = await setup(t, { "a.txt": ten.join("") });
  const now = with10({ 2: "two\n", 4: "four\nand a half\n", 9: "" });
  s.put("a.txt", now);
  assert.deepEqual(await s.list(), { open: ["a.txt changed +3 -3"], accepted: [] });
  await s.decide("accept", "a.txt", await s.at("a.txt", 1));
  assert.equal(s.index("a.txt"), with10({ 4: "four\nand a half\n" }), "two blocks close together are two");
  assert.deepEqual(await s.list(), { open: ["a.txt changed +1 -2"], accepted: ["a.txt changed +2 -1"] });
  await s.decide("takeBack", "a.txt", await s.at("a.txt", /half/, true));
  assert.equal(s.index("a.txt"), with10({ 4: "four\n" }));
  await s.decide("accept", "a.txt");
  assert.equal(s.index("a.txt"), now);
  await s.decide("takeBack", "a.txt");
  assert.deepEqual(await s.list(), { open: ["a.txt changed +3 -3"], accepted: [] });
  assert.equal(s.disk("a.txt"), now);
});

test("some lines of a block that replaces several: they stand where the old ones were", async (t) => {
  const s = await setup(t, { "a.txt": "a\nb\nc\n" });
  s.put("a.txt", "A\nB\nC\nD\n");
  await s.decide("accept", "a.txt", await s.at("a.txt", /^(-a|\+A|\+D)$/));
  assert.equal(s.index("a.txt"), "A\nb\nc\nD\n");
  await s.decide("reject", "a.txt", await s.at("a.txt", /^(-c|\+C)$/));
  assert.equal(s.disk("a.txt"), "A\nB\nc\nD\n");
  assert.equal(s.index("a.txt"), "A\nb\nc\nD\n", "rejecting leaves what is accepted");
});

test("no line break at the end, on either side", async (t) => {
  const s = await setup(t, { "a.txt": "one\ntwo", "b.txt": "x\n" });
  s.put("a.txt", "one\ntwo\nthree\n");
  s.put("b.txt", "x");
  const look = await s.reviews.file(s.id, false, "b.txt", null);
  assert.deepEqual(look.state === "lines" && look.lines.map((l) => l.end), ["lf", "none"], "the page can say what is different");
  await s.decide("accept", "a.txt", await s.at("a.txt", /three/));
  assert.equal(s.index("a.txt"), "one\ntwo\nthree\n");
  await s.decide("takeBack", "a.txt");
  await s.decide("reject", "a.txt", await s.at("a.txt", 0));
  assert.equal(s.disk("a.txt"), "one\ntwo");
  await s.decide("accept", "b.txt", await s.at("b.txt", 0));
  assert.equal(s.index("b.txt"), "x");
});

test("Windows line ends: kept as they are in the file, whether git keeps them or not", async (t) => {
  const crlf = (x: string) => x.replaceAll("\n", "\r\n");
  const s = await setup(t, { "raw.txt": crlf(ten.join("")), "mixed.txt": "a\r\nb\nc\r\n" });
  s.put("raw.txt", crlf(with10({ 2: "two\n", 9: "nine\n" })));
  await s.decide("accept", "raw.txt", await s.at("raw.txt", 0));
  assert.equal(s.index("raw.txt"), crlf(with10({ 2: "two\n" })));
  await s.decide("reject", "raw.txt", await s.at("raw.txt", 0));
  assert.equal(s.disk("raw.txt"), crlf(with10({ 2: "two\n" })));
  s.put("mixed.txt", "a\nB\nc\r\n");
  await s.decide("reject", "mixed.txt", await s.at("mixed.txt", /b$/i));
  assert.equal(s.disk("mixed.txt"), "a\nb\nc\r\n");
  // Git has "\n", the file "\r\n".
  s.put(".gitattributes", "win.txt text eol=crlf\n");
  s.put("win.txt", crlf(ten.join("")));
  s.git("add", "-A");
  s.git("commit", "-qm", "win");
  assert.equal(s.index("win.txt"), ten.join(""));
  s.put("win.txt", crlf(with10({ 2: "", 9: "nine\n" })));
  await s.decide("accept", "win.txt", await s.at("win.txt", 1));
  assert.equal(s.index("win.txt"), with10({ 9: "nine\n" }));
  await s.decide("reject", "win.txt", await s.at("win.txt", 0));
  assert.equal(s.disk("win.txt"), crlf(with10({ 9: "nine\n" })));
  assert.deepEqual((await s.list()).open, []);
});

test("bytes that are no UTF-8 stay as they are; blank lines with git's odd setting too", async (t) => {
  const latin = (x: string) => Buffer.from(x, "latin1");
  const s = await setup(t, { "a.txt": latin("caf\xe9\n\nb\n\nc\n") });
  s.git("config", "diff.suppressBlankEmpty", "true");
  s.git("config", "diff.noprefix", "true");
  s.put("a.txt", latin("caf\xe9 \xfc\n\nb\n\nC\n"));
  await s.decide("accept", "a.txt", await s.at("a.txt", 0));
  assert.equal(s.index("a.txt"), "caf\xe9 \xfc\n\nb\n\nc\n");
  await s.decide("reject", "a.txt", await s.at("a.txt", 0));
  assert.equal(s.disk("a.txt"), "caf\xe9 \xfc\n\nb\n\nc\n");
});

test("a new file: accepted in part, rejected in part, rejected as a whole, and back again with its rights", async (t) => {
  const s = await setup(t);
  const name = "sub dir/neu ä :(glob)*.sh";
  s.put(name, "a\nb\nc\n");
  chmodSync(join(s.dir, name), 0o755);
  assert.deepEqual((await s.list()).open, [`${name} new +3 -0`]);
  await s.decide("accept", name, await s.at(name, /[ab]$/));
  assert.deepEqual(await s.list(), { open: [`${name} changed +1 -0`], accepted: [`${name} new +2 -0`] });
  assert.equal(s.index(name), "a\nb\n");
  assert.match(s.git("ls-files", "-s"), /^100755/);
  await s.decide("takeBack", name, await s.at(name, 0, true));
  assert.deepEqual(await s.list(), { open: [`${name} new +3 -0`], accepted: [] }, "nothing of it is left in the commit");
  await s.decide("reject", name, await s.at(name, /b$/));
  assert.equal(s.disk(name), "a\nc\n");
  await s.decide("reject", name);
  assert.deepEqual([existsSync(join(s.dir, name)), readdirSync(s.trash).length], [false, 1]);
  assert.deepEqual(await s.undo(), { files: 1, left: [] });
  assert.deepEqual([s.disk(name), statSync(join(s.dir, name)).mode & 0o777], ["a\nc\n", 0o755]);
  await s.undo();
  assert.equal(s.disk(name), "a\nb\nc\n", "the one before can be taken back too");
  assert.equal((await s.reviews.get(s.id)).rejected, null);
});

test("deleted, moved, other rights, a link and a file that is no text", async (t) => {
  const s = await setup(t, { "gone.txt": "x\n", "old name.txt": ten.join(""), "run.sh": "echo\n", "pic.bin": Buffer.from([0, 1, 2]) });
  symlinkSync("run.sh", join(s.dir, "way"));
  s.git("add", "-A");
  s.git("commit", "-qm", "way");
  rmSync(join(s.dir, "gone.txt"));
  renameSync(join(s.dir, "old name.txt"), join(s.dir, "new name.txt"));
  s.put("new name.txt", with10({ 1: "first\n", 10: "last\n" }));
  chmodSync(join(s.dir, "run.sh"), 0o755);
  s.put("pic.bin", Buffer.from([0, 9]));
  rmSync(join(s.dir, "way"));
  symlinkSync("pic.bin", join(s.dir, "way"));
  const all = { open: ["gone.txt deleted +0 -1", "new name.txt<old name.txt moved +2 -2", "pic.bin changed +0 -0", "run.sh changed +0 -0", "way changed +1 -1"], accepted: [] as string[] };
  assert.deepEqual(await s.list(), all);
  const state = async (p: string, from: string | null = null) => {
    const r = await s.reviews.file(s.id, false, p, from);
    return [r.state, r.runs, r.state === "lines" && r.parts];
  };
  assert.deepEqual([await state("gone.txt"), await state("new name.txt", "old name.txt"), await state("pic.bin"), await state("run.sh"), await state("way")], [["lines", null, false], ["lines", null, true], ["binary", null, false], ["same", true, false], ["lines", null, false]]);
  await assert.rejects(s.decide("accept", "gone.txt", [0]), /Only the whole file/);

  // Everything away and back again.
  const view = await s.reviews.get(s.id);
  const { back, ...done } = await s.reviews.decide(s.id, "reject", view.open, null);
  assert.deepEqual(done, { files: 5, left: [] });
  assert.equal(back, (await s.reviews.get(s.id)).rejected!.id, "to put exactly this back");
  assert.deepEqual(await s.list(), { open: [], accepted: [] });
  assert.deepEqual([s.disk("old name.txt"), existsSync(join(s.dir, "new name.txt")), readlinkSync(join(s.dir, "way")), statSync(join(s.dir, "run.sh")).mode & 0o111], [ten.join(""), false, "run.sh", 0]);
  assert.deepEqual((await s.undo()).left, []);
  assert.deepEqual(await s.list(), all);
  assert.equal(readlinkSync(join(s.dir, "way")), "pic.bin");

  // A line of a moved file takes the move along.
  await s.decide("accept", "new name.txt", await s.at("new name.txt", 0));
  assert.deepEqual((await s.list()).accepted, ["new name.txt<old name.txt moved +1 -1"]);
  assert.ok((await s.list()).open.includes("new name.txt changed +1 -1"));
  await s.decide("takeBack", "new name.txt");
  assert.deepEqual(await s.list(), all);
  for (const p of ["gone.txt", "new name.txt", "pic.bin", "run.sh", "way"]) await s.decide("accept", p);
  assert.deepEqual(await s.list(), { open: [], accepted: all.open });
  assert.match(s.git("ls-files", "-s", "run.sh"), /^100755/);
  for (const p of ["gone.txt", "new name.txt", "pic.bin", "run.sh", "way"]) await s.decide("takeBack", p);
  assert.deepEqual(await s.list(), all);
});

test("a repo without a commit", async (t) => {
  const s = await setup(t, null);
  s.put("a.txt", "a\nb\n");
  s.put("b.txt", "b\n");
  await s.decide("accept", "a.txt", await s.at("a.txt", /a$/));
  await s.decide("accept", "b.txt");
  assert.deepEqual(await s.list(), { open: ["a.txt changed +1 -0"], accepted: ["a.txt new +1 -0", "b.txt new +1 -0"] });
  await s.decide("takeBack", "b.txt");
  const { head, seen } = await s.reviews.get(s.id);
  assert.equal(head, null);
  assert.equal((await s.work.commits.commit(s.id, "First", { all: false, head, same: (at) => s.reviews.isSame(at, seen[""]!) })).state, "done");
  assert.equal(s.git("show", "HEAD:a.txt"), "a");
  assert.deepEqual(await s.list(), { open: ["a.txt changed +1 -0", "b.txt new +1 -0"], accepted: [] });
});

test("repos inside the repo each have their own", async (t) => {
  const s = await setup(t);
  withInner(s.dir, join(s.top, "hubs"));
  for (const p of ["a.txt", "fe/app.txt", "tool/new.txt"]) s.put(p, "new\n");
  // `fe` is a commit further than this repo points to; that is no change to review.
  assert.deepEqual((await s.list()).open.map((f) => f.split(" ")[0]), ["a.txt", "fe/app.txt", "tool/new.txt"]);
  const view = await s.reviews.get(s.id);
  await s.reviews.decide(s.id, "accept", view.open, null);
  assert.deepEqual(Object.keys(view.seen), ["", "be", "fe", "tool"]);
  assert.equal(execFileSync("git", ["diff", "--cached", "--name-only"], { cwd: join(s.dir, "fe"), encoding: "utf8" }), "app.txt\n");
  await s.decide("takeBack", "fe/app.txt", await s.at("fe/app.txt", /-fe/, true));
  await s.decide("reject", "fe/app.txt");
  await s.decide("takeBack", "tool/new.txt");
  await s.decide("reject", "tool/new.txt");
  assert.equal(existsSync(join(s.dir, "tool/new.txt")), false);
  await s.undo();
  assert.equal(s.disk("tool/new.txt"), "new\n");
});

test("a merge with both sides changed: not rejected, not accepted while the marks are in it", async (t) => {
  const s = await setup(t, { "a.txt": "base\n" });
  s.git("switch", "-qc", "other");
  s.put("a.txt", "theirs\n");
  s.git("commit", "-qam", "theirs");
  s.git("switch", "-q", "work");
  s.put("a.txt", "ours\n");
  s.git("commit", "-qam", "ours");
  assert.throws(() => s.git("merge", "other"));
  assert.deepEqual(await s.list(), { open: ["a.txt changed +0 -0!"], accepted: [] });
  const look = await s.reviews.file(s.id, false, "a.txt", null);
  assert.ok(look.state === "lines" && !look.parts && look.lines.some((l) => l.text.startsWith("<<<<<<<")));
  await assert.rejects(s.decide("reject", "a.txt"), /both sides/);
  await assert.rejects(s.decide("accept", "a.txt"), /marks of both sides/);
  s.put("a.txt", "ours and theirs\n");
  await s.decide("accept", "a.txt");
  assert.deepEqual(await s.list(), { open: [], accepted: ["a.txt changed +1 -1"] });
});

test("a file that changed after it was shown is left alone, and so is one changed after it was rejected", async (t) => {
  const s = await setup(t, { "a.txt": ten.join(""), "b.txt": "b\n" });
  s.put("a.txt", with10({ 2: "two\n" }));
  s.put("b.txt", "B\n");
  const [a, b] = [await s.find("a.txt", false), await s.find("b.txt", false)];
  const lines = await s.at("a.txt", 0);
  s.put("a.txt", with10({ 1: "one\nmore\n", 2: "two\n" }));
  for (const what of ["accept", "reject"] as const) assert.deepEqual(await s.reviews.decide(s.id, what, [a], lines), { files: 0, left: ["a.txt"] });
  assert.equal(s.index("a.txt"), ten.join(""));
  const { back: _, ...some } = await s.reviews.decide(s.id, "reject", [a, b], null);
  assert.deepEqual(some, { files: 1, left: ["a.txt"] });
  assert.deepEqual([s.disk("a.txt"), s.disk("b.txt")], [with10({ 1: "one\nmore\n", 2: "two\n" }), "b\n"]);
  s.put("b.txt", "from Claude\n");
  assert.deepEqual(await s.undo(), { files: 0, left: ["b.txt"] });
  assert.equal(s.disk("b.txt"), "from Claude\n");
  s.put("b.txt", "b\n");
  assert.deepEqual(await s.undo(), { files: 1, left: [] });
  assert.equal(s.disk("b.txt"), "B\n");
  // Somebody else accepts something after the page was drawn.
  await s.decide("accept", "b.txt");
  const { head, seen } = await s.reviews.get(s.id);
  s.git("add", "a.txt");
  await assert.rejects(s.work.commits.commit(s.id, "x", { all: false, head, same: (at) => s.reviews.isSame(at, seen[""]!) }), /accepted changed/);
});

test("a file that a program changes on its way into git has no lines to pick for rejecting", async (t) => {
  const s = await setup(t, { ".gitattributes": "*.up filter=up\n" });
  s.git("config", "filter.up.clean", "tr a-z A-Z");
  s.put("a.up", "one\ntwo\n");
  s.git("add", "-A");
  s.git("commit", "-qm", "up");
  s.put("a.up", "one\nthree\n");
  const r = await s.reviews.file(s.id, false, "a.up", null);
  assert.deepEqual(r.state === "lines" && [r.parts, r.lines.at(-1)!.text], [false, "THREE"]);
  await s.decide("accept", "a.up");
  assert.equal(s.index("a.up"), "ONE\nTHREE\n");
});

test("Claude writes the message from what is accepted, and never sees a file with passwords", async (t) => {
  const s = await setup(t, { "a.txt": ten.join(""), "app.pem": "old\n" });
  s.put("a.txt", with10({ 2: "accepted line\n", 9: "open line\n" }));
  s.put("app.pem", "very secret\n");
  assert.equal((await s.reviews.file(s.id, false, "app.pem", null)).state, "secret");
  await s.decide("accept", "a.txt", await s.at("a.txt", 0));
  await s.decide("accept", "app.pem");
  let asked = "";
  const ask = async <T>(input: Pick<AskInput, "prompt">) => ((asked = input.prompt), { message: " Say two\n" } as T);
  const reviews = new Reviews({ ...(s.reviews as unknown as { deps: ConstructorParameters<typeof Reviews>[0] }).deps, ask: () => ask });
  assert.equal(await reviews.message(s.id, ""), "Say two");
  assert.ok(asked.includes("accepted line") && asked.includes("First") && asked.includes("app.pem"));
  assert.doesNotMatch(asked, /open line|secret/);
  s.git("reset", "-q");
  await assert.rejects(reviews.message(s.id, ""), /Nothing is accepted yet/);
});

test("only the page may do it, and what comes in is checked", async (t) => {
  const s = await setup(t, { "a.txt": "a\n" });
  const c = await TestClient.open(s.url());
  t.after(() => c.close());
  for (const [i, [method, params]] of ([["code.review", { threadId: s.id }], ["code.reviewFile", { threadId: s.id, accepted: false, path: "a.txt", from: null }], ["code.decide", { threadId: s.id, what: "reject", files: [], lines: null }], ["code.rejectBack", { threadId: s.id, id: "x" }], ["code.message", { threadId: s.id, repo: "" }]] as const).entries()) {
    c.send({ t: "req", id: `${i}`, method, params });
    const r = (await c.waitFor((m) => m.t === "res" && m.id === `${i}`)) as unknown as { ok: boolean; error: { message: string } };
    assert.deepEqual([method, r.ok, /Only the page/.test(r.error?.message ?? "")], [method, false, true]);
  }
});
