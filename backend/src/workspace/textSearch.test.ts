// Search and replace in all files of a chat: what is found, what is left alone, and that nothing can block the server.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { TextQuery } from "../../../shared/work.ts";
import { seedThread } from "../test/fixtures.ts";
import { startTestServer, TestClient } from "../test/wsHarness.ts";
import { fill, find, patternOf, placesOf } from "./finder.ts";
import { TextSearches } from "./textSearch.ts";

const q = (words: string, patch: Partial<TextQuery> = {}): TextQuery => ({ words, matchCase: false, wholeWord: false, isPattern: false, only: "", not: "", ...patch });

async function setup(t: TestContext) {
  const s = await startTestServer();
  const top = realpathSync(mkdtempSync(join(tmpdir(), "z7-find-")));
  const dir = join(top, "repo");
  mkdirSync(dir);
  execFileSync("git", ["init", "-q", dir]);
  t.after(async () => {
    await s.server.close();
    await s.runs.shutdown();
    await s.work.stop();
    rmSync(top, { recursive: true, force: true });
  });
  const { id } = seedThread(s.store, { workspaceKind: "existing", worktreePath: dir });
  const put = (name: string, text: string | Buffer) => {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  };
  const look = async (query: TextQuery, unsaved = {}) => {
    const r = await s.work.textSearch.find(id, "me", query, unsaved);
    return r.files.map((f) => `${f.path} ${f.matches.map((m) => `${m.line}:${m.column}`).join(" ")}`);
  };
  return { ...s, top, dir, id, put, look, read: (n: string) => readFileSync(join(dir, n)), search: s.work.textSearch };
}

test("finds words with case, whole word, pattern and over lines; secret, ignored, foreign and binary files are left out", async (t) => {
  const { put, look, dir, top, id, search } = await setup(t);
  put(".gitignore", "dist\n");
  put("dist/a.ts", "Total");
  put("a.ts", "total\nsubtotal Total\n");
  put("src/b.ts", "let x = 1;\nüTotal total.sum (a+b)\n");
  put(".env", "TOTAL=1");
  put("pic.bin", Buffer.from([0, 1, 84, 111, 116, 97, 108]));
  writeFileSync(join(top, "secret.txt"), "Total");
  symlinkSync(join(top, "secret.txt"), join(dir, "way.txt"));
  put("wide.txt", Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("a Total", "utf16le")]));
  assert.deepEqual(await look(q("total")), ["a.ts 1:1 2:4 2:10", "src/b.ts 2:2 2:8", "wide.txt 1:3"]);
  assert.deepEqual(await look(q("Total", { matchCase: true })), ["a.ts 2:10", "src/b.ts 2:2", "wide.txt 1:3"]);
  assert.deepEqual(await look(q("total", { wholeWord: true })), ["a.ts 1:1 2:10", "src/b.ts 2:8", "wide.txt 1:3"], "ü is a letter too");
  assert.deepEqual(await look(q("(a+b)")), ["src/b.ts 2:18"], "plain words are no pattern");
  assert.deepEqual(await look(q("^let \\w+", { isPattern: true })), ["src/b.ts 1:1"]);
  assert.deepEqual(await look(q("total\nsub")), ["a.ts 1:1"]);
  assert.deepEqual(await look(q("total", { only: "src" })), ["src/b.ts 2:2 2:8"]);
  assert.deepEqual(await look(q("total", { not: "*.ts" })), ["wide.txt 1:3"]);
  assert.deepEqual(await look(q("x*", { isPattern: true })), ["src/b.ts 1:5"], "nothing at all is no match");
  assert.deepEqual(await look(q("total"), { "a.ts": "not saved: total", ".env": "total" }), ["a.ts 1:12", "src/b.ts 2:2 2:8", "wide.txt 1:3"]);
  await assert.rejects(search.find(id, "me", q("(", { isPattern: true }), {}), /mistake in it/);
});

test("which files: names, folders, endings, several at once", () => {
  const test = (list: string, ...paths: string[]) => paths.filter(placesOf(list) ?? (() => true));
  assert.deepEqual(test("*.ts", "a.ts", "src/.x/b.ts", "a.tsx"), ["a.ts", "src/.x/b.ts"]);
  assert.deepEqual(test("*.{ts,tsx}, docs", "a.ts", "b/a.tsx", "docs/x.md", "a.js", "x/docs/y"), ["a.ts", "b/a.tsx", "docs/x.md", "x/docs/y"]);
  assert.deepEqual(test("./src/ui/", "src/ui/a", "src/ui2/a", "x/src/ui/a"), ["src/ui/a"]);
  assert.deepEqual(test("src/**/test/*.ts", "src/test/a.ts", "src/a/b/test/c.ts", "test/a.ts"), ["src/test/a.ts", "src/a/b/test/c.ts"]);
  assert.deepEqual([placesOf(" , "), test("a(b", "a(b", "ab")], [null, ["a(b"]]);
});

test("what comes instead of a pattern", () => {
  const m = patternOf(q("(\\w+)-(?<b>\\w+)", { isPattern: true })).exec("one-two")!;
  assert.equal(fill("$2 $1 $& $$1 $<b> $12 $9 \\n\\\\", m), "two one one-two $1 two one2 $9 \n\\");
});

test("replace: line ends and encoding stay, left-out matches and changed files are not touched, and it can be taken back", async (t) => {
  const { put, read, search, id } = await setup(t);
  put("a.ts", "foo foo\r\nfoo\r\n");
  put("b.ts", "foo $1\n");
  put("c.txt", Buffer.from([0x66, 0x6f, 0x6f, 0xe9]));
  put("d.ts", "foo");
  const found = await search.find(id, "me", q("foo"), {});
  assert.deepEqual([found.count, found.files.length], [6, 4]);
  put("d.ts", "foo claude");
  const wanted = found.files.map((f) => ({ path: f.path, version: f.version!, skip: f.path === "a.ts" ? [1] : [] }));
  const r = await search.replace(id, "me", q("foo"), "$1", wanted);
  assert.deepEqual([read("a.ts").toString(), read("b.ts").toString(), [...read("c.txt")], read("d.ts").toString()], ["$1 foo\r\n$1\r\n", "$1 $1\n", [0x24, 0x31, 0xe9], "foo claude"]);
  assert.deepEqual([r.count, r.files, r.left], [4, 3, [{ path: "d.ts", why: "It was changed since the search." }]]);
  put("b.ts", "mine now");
  assert.deepEqual(search.takeBack(id, r.back!), { files: 2, left: [{ path: "b.ts", why: "It was changed since." }] });
  assert.deepEqual([read("a.ts").toString(), read("b.ts").toString(), [...read("c.txt")]], ["foo foo\r\nfoo\r\n", "mine now", [0x66, 0x6f, 0x6f, 0xe9]]);
  assert.throws(() => search.takeBack(id, r.back!), /no longer be taken back/);
  const tricky = await search.find(id, "me", q("foo"), {});
  const no = await search.replace(id, "me", q("foo"), "→", tricky.files.filter((f) => f.path === "c.txt").map((f) => ({ path: f.path, version: f.version!, skip: [] })));
  assert.deepEqual([no.count, no.back, /has no “→”/.test(no.left[0]!.why)], [0, null, true]);
});

test("a pattern that never ends is stopped, the server answers meanwhile, and a newer search ends the one before", async (t) => {
  const { put, id, work, search } = await setup(t);
  put("a.txt", `${"a".repeat(60)}!`);
  put("b.txt", "word");
  const slow = new TextSearches(work.files, work.editing, 700);
  const evil = q("(a+)+$", { isPattern: true });
  const start = performance.now();
  const ends = assert.rejects(slow.find(id, "me", evil, {}), /took too long/);
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(performance.now() - start < 500, "the server is free");
  await ends;
  const first = assert.rejects(search.find(id, "me", evil, {}), /newer search/);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal((await search.find(id, "me", q("word"), {})).count, 1);
  await first;
});

test("very many matches are cut, and only our own page may ask", async (t) => {
  const { put, id, search, url } = await setup(t);
  put("a.txt", "x\n".repeat(6000));
  const r = await search.find(id, "me", q("x"), {});
  assert.deepEqual([r.count, r.more], [5000, true]);
  const client = await TestClient.open(url());
  const files = [{ path: "a.txt", version: r.files[0]!.version, skip: [] }];
  client.send({ t: "req", id: "1", method: "code.replace", params: { threadId: id, by: "me", query: q("x"), text: "y", files } });
  const answer = await client.waitFor((m) => m.t === "res");
  assert.match(JSON.stringify(answer), /Only the page of Z7 Code/);
  client.close();
});

test("a big repo is searched in a few seconds", () => {
  const dir = mkdtempSync(join(tmpdir(), "z7-find-"));
  try {
    const paths = Array.from({ length: 5000 }, (_, i) => `f${i}.ts`);
    for (const p of paths) writeFileSync(join(dir, p), `${"some line of code\n".repeat(200)}needle\n`);
    const start = performance.now();
    const r = find({ root: dir, paths, query: q("needle"), unsaved: {}, replace: null });
    assert.equal(r.kind === "found" && r.count, 5000);
    assert.ok(performance.now() - start < 8000, `${performance.now() - start} ms`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
