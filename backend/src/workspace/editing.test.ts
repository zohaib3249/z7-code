// The user's own hands on a chat's files: what is written, what is refused, and who may ask for it.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seedThread } from "../test/fixtures.ts";
import { startTestServer, TestClient } from "../test/wsHarness.ts";

async function setup(t: TestContext) {
  const s = await startTestServer();
  const top = realpathSync(mkdtempSync(join(tmpdir(), "z7-edit-")));
  const [dir, outside] = [join(top, "repo"), join(top, "repo-outside")];
  mkdirSync(join(dir, ".git"), { recursive: true });
  mkdirSync(outside);
  t.after(async () => {
    await s.server.close();
    await s.runs.shutdown();
    await s.work.stop();
    rmSync(top, { recursive: true, force: true });
  });
  const thread = seedThread(s.store, { workspaceKind: "existing", worktreePath: dir });
  const put = (name: string, text: string | Buffer) => {
    mkdirSync(join(dir, name, ".."), { recursive: true });
    writeFileSync(join(dir, name), text);
  };
  const read = (name: string) => readFileSync(join(dir, name));
  const { editing } = s.work;
  const id = thread.id;
  const open = (path: string, secret = false) => {
    const f = editing.open(id, path, secret);
    if (f.state !== "text") throw new Error(`${path} is ${f.state}`);
    return f;
  };
  return { ...s, dir, outside, id, put, read, editing, open };
}

test("open and save: only what changed is changed; encoding, line ends and rights stay", async (t) => {
  const { editing, id, put, read, dir, open } = await setup(t);
  put("a.txt", "one\r\ntwo\r\n");
  chmodSync(join(dir, "a.txt"), 0o755);
  const a = open("a.txt");
  assert.deepEqual([a.text, a.readOnly, a.older], ["one\ntwo\n", null, false]);
  const saved = editing.save(id, "a.txt", "one\n2\ntwo\n", a.version);
  assert.equal(read("a.txt").toString(), "one\r\n2\r\ntwo\r\n");
  assert.equal(statSync(join(dir, "a.txt")).mode & 0o777, 0o755);
  assert.deepEqual(saved, { state: "saved", version: open("a.txt").version });
  assert.deepEqual(readdirSync(dir).sort(), [".git", "a.txt"], "nothing is left beside it");

  put("old.txt", Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
  const old = open("old.txt");
  assert.deepEqual([old.text, old.older], ["café\n", true]);
  editing.save(id, "old.txt", "cafés\n", old.version);
  assert.deepEqual([...read("old.txt")], [0x63, 0x61, 0x66, 0xe9, 0x73, 0x0a]);
  assert.throws(() => editing.save(id, "old.txt", "caf→\n", open("old.txt").version), /has no “→”/);
});

test("other line ends only when the user picks them, and then for every line", async (t) => {
  const { editing, id, put, read, open } = await setup(t);
  put("a.txt", "one\r\ntwo\r\nthree\n");
  const a = open("a.txt");
  assert.equal(a.ends, "crlf");
  editing.save(id, "a.txt", a.text, a.version, "lf");
  assert.equal(read("a.txt").toString(), "one\ntwo\nthree\n");
  const b = open("a.txt");
  assert.equal(b.ends, "lf");
  editing.save(id, "a.txt", b.text, b.version, "crlf");
  assert.equal(read("a.txt").toString(), "one\r\ntwo\r\nthree\r\n");
  assert.equal(open("a.txt").ends, "crlf");
});

test("somebody else changed or deleted it: nothing is overwritten, and what is there now comes back", async (t) => {
  const { editing, id, put, read, open, dir } = await setup(t);
  put("a.txt", "one\n");
  const { version } = open("a.txt");
  put("a.txt", "claude\r\n");
  const r = editing.save(id, "a.txt", "mine\n", version);
  assert.deepEqual([r.state, r.state === "changed" && r.text, read("a.txt").toString()], ["changed", "claude\n", "claude\r\n"]);
  assert.equal(editing.save(id, "a.txt", "mine\n", r.state === "changed" ? r.version : "").state, "saved");
  rmSync(join(dir, "a.txt"));
  assert.deepEqual(editing.save(id, "a.txt", "mine\n", version), { state: "gone" });
  assert.equal(editing.save(id, "a.txt", "mine\n", null).state, "saved");
  assert.equal(editing.save(id, "a.txt", "again\n", null).state, "changed", "it is there after all");
  assert.deepEqual(editing.versions(id, ["a.txt", "b.txt"]), { "a.txt": open("a.txt").version, "b.txt": null });
});

test("no way out of the copy: links are followed first, git's own folder and odd paths are refused", async (t) => {
  const { editing, id, put, dir, outside } = await setup(t);
  writeFileSync(join(outside, "x.txt"), "keep");
  put("a.txt", "a");
  symlinkSync(outside, join(dir, "way"));
  symlinkSync(join(outside, "x.txt"), join(dir, "link.txt"));
  symlinkSync(join(outside, "new.txt"), join(dir, "dead.txt"));
  symlinkSync(".git", join(dir, "g"));
  assert.equal(editing.open(id, "link.txt", true).state, "outside");
  assert.throws(() => editing.save(id, "link.txt", "x", "v"), /out of the repo/);
  assert.throws(() => editing.save(id, "dead.txt", "x", null), /link to a file that is not there/);
  assert.throws(() => editing.create(id, "dead.txt", "file"), /already something called/);
  for (const p of ["way/new.txt", "g/hooks", "g/config"]) {
    assert.throws(() => editing.create(id, p, "file"), /out of the repo/, p);
    assert.throws(() => editing.save(id, p, "x", null), /out of the repo/, p);
    assert.throws(() => editing.move(id, "a.txt", p), /out of the repo/, p);
  }
  for (const p of ["../x", "/etc/x", ".git/config", ".GIT/x", "a/../../x", "a//b", "./a", "x\0y"]) assert.throws(() => editing.create(id, p, "file"), /not a file of this chat/, p);
  await assert.rejects(editing.trash(id, "way/x.txt"), /out of the repo/);
  await assert.rejects(editing.trash(id, ""), /top folder/);
  // The link itself may go; what it leads to stays.
  editing.move(id, "link.txt", "moved");
  assert.equal(readlinkSync(join(dir, "moved")), join(outside, "x.txt"));
  await editing.trash(id, "way");
  assert.deepEqual([existsSync(join(dir, "way")), readdirSync(outside)], [false, ["x.txt"]]);
});

test("new, rename, move, duplicate, Trash: nothing is ever replaced", async (t) => {
  const { editing, id, put, read, dir } = await setup(t);
  editing.create(id, "src/deep/a.ts", "file");
  editing.create(id, "docs", "folder");
  assert.throws(() => editing.create(id, "src/deep/a.ts", "file"), /already something called “a.ts”/);
  assert.throws(() => editing.create(id, "src/deep/a.ts/b", "file"), /is a file/);
  editing.add(id, "art/pic.bin", Buffer.from([0, 255]));
  assert.deepEqual([...read("art/pic.bin")], [0, 255]);
  assert.throws(() => editing.add(id, "art/pic.bin", Buffer.from("x")), /already/);
  put("b.ts", "b");
  assert.throws(() => editing.move(id, "b.ts", "src/deep/a.ts"), /already/);
  assert.throws(() => editing.move(id, "src", "src/deep/src"), /into itself/);
  assert.throws(() => editing.move(id, "nope", "x"), /no longer there/);
  assert.throws(() => editing.create(id, "x".repeat(300), "file"), /too long/);
  assert.throws(() => editing.create(id, "a\nb", "file"), /can't be seen/);
  editing.move(id, "b.ts", "docs/c.ts");
  assert.equal(read("docs/c.ts").toString(), "b");
  // Only the case changes.
  editing.move(id, "docs/c.ts", "docs/C.ts");
  assert.deepEqual(readdirSync(join(dir, "docs")), ["C.ts"]);
  assert.deepEqual([await editing.duplicate(id, "docs/C.ts"), await editing.duplicate(id, "docs/C.ts")].map((r) => r.path), ["docs/C copy.ts", "docs/C copy 2.ts"]);
  put(".env", "x");
  symlinkSync("nowhere", join(dir, "docs/dead"));
  assert.deepEqual([(await editing.duplicate(id, ".env")).path, (await editing.duplicate(id, "docs")).path], [".env copy", "docs copy"]);
  assert.ok(lstatSync(join(dir, "docs copy/dead")).isSymbolicLink());
  await editing.trash(id, "docs copy");
  assert.equal(existsSync(join(dir, "docs copy")), false);
});

test("protected, secret, very big, archived, without a folder: said in words, never half done", async (t) => {
  const { editing, id, put, read, dir, open, runs, store } = await setup(t);
  put("p.txt", "p");
  chmodSync(join(dir, "p.txt"), 0o444);
  const p = open("p.txt");
  assert.equal(p.readOnly, "rights");
  assert.throws(() => editing.save(id, "p.txt", "x", p.version), /protected against changes/);
  put(".env", "TOKEN=1");
  assert.equal(editing.open(id, ".env", false).state, "secret");
  const env = open(".env", true);
  assert.deepEqual([env.text, env.secret], ["TOKEN=1", true]);
  assert.equal(editing.save(id, ".env", "TOKEN=2", env.version).state, "saved");
  put("big.txt", Buffer.alloc(6 * 1024 * 1024, "a"));
  const big = open("big.txt");
  assert.deepEqual([big.readOnly, big.text.length], ["cut", 5 * 1024 * 1024]);
  assert.throws(() => editing.save(id, "big.txt", "x", big.version), /no longer one that can be changed/);
  assert.equal(read("big.txt").length, 6 * 1024 * 1024);
  put("z.bin", Buffer.from([1, 0, 2]));
  assert.equal(editing.open(id, "z.bin", false).state, "binary");
  // The folder is closed, the file is not.
  put("d/x.txt", "x");
  chmodSync(join(dir, "d"), 0o555);
  assert.equal(editing.save(id, "d/x.txt", "y", open("d/x.txt").version).state, "saved");
  assert.throws(() => editing.create(id, "d/new", "file"), /not allowed to change this folder/);
  chmodSync(join(dir, "d"), 0o755);

  await runs.archive(id, true);
  assert.equal(open("d/x.txt").readOnly, "archived");
  assert.throws(() => editing.save(id, "d/x.txt", "z", open("d/x.txt").version), /in the archive/);
  const none = seedThread(store, { worktreePath: null }).id;
  assert.throws(() => editing.create(none, "a", "file"), /no files yet/);
  const lost = seedThread(store, { workspaceKind: "existing", worktreePath: "/nope/x" }).id;
  assert.throws(() => editing.create(lost, "a", "file"), /are gone/);
});

test("only our own page may do it: not a program without an address, and no other site", async (t) => {
  const { id, url, server, dir } = await setup(t);
  const ask = async (headers?: Record<string, string>) => {
    const c = await TestClient.open(url(), headers);
    c.send({ t: "req", id: "1", method: "code.create", params: { threadId: id, path: `f${Math.random()}`, kind: "file" } });
    const r = await c.waitFor((m) => m.t === "res");
    c.close();
    return r.t === "res" && (r.ok || r.error.message);
  };
  assert.match(String(await ask()), /Only the page of Z7 Code/);
  assert.equal(readdirSync(dir).length, 1);
  assert.equal(await ask({ origin: `http://127.0.0.1:${server.port}` }), true);
  assert.equal(readdirSync(dir).length, 2);
  await assert.rejects(ask({ origin: "https://evil.test" }));
});

test("on Windows a folder and a file go to the Recycle Bin, and no name can break out of its quotes", async () => {
  const { recycleScript } = await import("../system/files.ts");
  const script = recycleScript(["C:\\repo\\a folder", "C:\\repo\\it's.txt"]);
  assert.match(script, /foreach \(\$p in @\('C:\\repo\\a folder', 'C:\\repo\\it''s\.txt'\)\)/);
  assert.match(script, /DeleteDirectory\(\$p, 'OnlyErrorDialogs', 'SendToRecycleBin'\)/);
  assert.match(script, /DeleteFile\(\$p, 'OnlyErrorDialogs', 'SendToRecycleBin'\)/);
  assert.match(recycleScript(["C:\\x\u2019; Remove-Item C:\\"]), /'C:\\x\u2019\u2019; Remove-Item C:\\'/);
});
