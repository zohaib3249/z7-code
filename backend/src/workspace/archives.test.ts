// Archives in Code: what is in them, one file of them, and unpacking without ever leaving the folder or replacing anything.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { seedThread } from "../test/fixtures.ts";
import { startTestServer } from "../test/wsHarness.ts";

const TAR = process.platform === "darwin" ? "/usr/bin/bsdtar" : "bsdtar";

async function setup(t: TestContext) {
  const s = await startTestServer();
  const top = realpathSync(mkdtempSync(join(tmpdir(), "z7-pack-")));
  const [dir, from] = [join(top, "repo"), join(top, "from")];
  mkdirSync(join(dir, ".git"), { recursive: true });
  mkdirSync(join(from, "sub"), { recursive: true });
  t.after(async () => {
    await s.server.close();
    await s.runs.shutdown();
    await s.work.stop();
    rmSync(top, { recursive: true, force: true });
  });
  const { id } = seedThread(s.store, { workspaceKind: "existing", worktreePath: dir });
  writeFileSync(join(from, "a b.txt"), "hi");
  writeFileSync(join(from, "sub", "größe [1]*.txt"), "ü");
  const pack = (name: string, ...what: string[]) => execFileSync(TAR, ["-caf", join(dir, name), "-C", from, ...what], { env: { ...process.env, LC_ALL: process.platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8" } });
  const raw = (query: Record<string, string>, headers: Record<string, string> = {}) => fetch(`http://127.0.0.1:${s.server.port}/api/raw-file?${new URLSearchParams({ chat: id, ...query }).toString()}`, { headers });
  return { ...s, dir, from, id, pack, raw, editing: s.work.editing, files: s.work.files };
}

test("zip, 7z and tar: what is in them, one file, and all of it into a folder of its own", async (t) => {
  const { dir, id, pack, raw, editing, files } = await setup(t);
  for (const name of ["x.zip", "x.7z", "x.tar.gz"]) {
    pack(name, "a b.txt", "sub");
    const { entries, more } = await files.archive(id, name);
    assert.deepEqual([entries.sort((a, b) => (a.path < b.path ? -1 : 1)).map((e) => [e.path, e.folder, e.sizeBytes]), more], [[["a b.txt", false, 2], ["sub", true, null], ["sub/größe [1]*.txt", false, 2]], 0], name);
    assert.equal(await (await raw({ path: name, entry: "sub/größe [1]*.txt" })).text(), "ü", name);
    assert.equal((await raw({ path: name, entry: "none.txt" })).status, 409);
    const made = await editing.unpack(id, name, true);
    assert.equal(readFileSync(join(dir, made.path, "a b.txt"), "utf8"), "hi");
    assert.deepEqual([made.folder, made.skipped], [true, 0]);
  }
  assert.deepEqual(readdirSync(dir).sort(), [".git", "x", "x 2", "x 3", "x.7z", "x.tar.gz", "x.zip"], "nothing is left beside it");
});

test("rar", async (t) => {
  const { dir, id, editing, files } = await setup(t);
  writeFileSync(join(dir, "r.rar"), Buffer.from(RAR, "base64"));
  assert.deepEqual((await files.archive(id, "r.rar")).entries, [{ path: "helloworld.txt", folder: false, sizeBytes: 29 }]);
  const { path } = await editing.unpack(id, "r.rar", true);
  assert.match(readFileSync(join(dir, path, "helloworld.txt"), "utf8"), /^hello libarchive test suite!/);
});

test("beside it: refused when something of that name is there; one packed file too", async (t) => {
  const { dir, id, pack, editing } = await setup(t);
  pack("x.zip", "a b.txt", "sub");
  writeFileSync(join(dir, "a b.txt"), "mine");
  await assert.rejects(editing.unpack(id, "x.zip", false), /already something called “a b.txt”/);
  assert.deepEqual([readFileSync(join(dir, "a b.txt"), "utf8"), existsSync(join(dir, "sub"))], ["mine", false]);
  rmSync(join(dir, "a b.txt"));
  await editing.unpack(id, "x.zip", false);
  assert.equal(readFileSync(join(dir, "a b.txt"), "utf8"), "hi");
  writeFileSync(join(dir, "log.txt.gz"), gzipSync("line"));
  assert.deepEqual(await editing.unpack(id, "log.txt.gz", false), { path: "log.txt", folder: false, skipped: 0 });
  assert.equal(readFileSync(join(dir, "log.txt"), "utf8"), "line");
});

test("nothing gets out of the folder, nothing for git to run comes in, damaged ones and ones with a password say so", async (t) => {
  const { dir, from, id, pack, raw, editing } = await setup(t);
  mkdirSync(join(from, "p", ".git"), { recursive: true });
  writeFileSync(join(from, "p", ".git", "config"), "x");
  writeFileSync(join(from, "p", "ok.txt"), "ok");
  symlinkSync("/tmp", join(from, "p", "out"));
  symlinkSync("ok.txt", join(from, "p", "near"));
  pack("p.tar", "p");
  assert.deepEqual(await editing.unpack(id, "p.tar", true), { path: "p", folder: true, skipped: 2 });
  assert.deepEqual(readdirSync(join(dir, "p")).sort(), ["near", "ok.txt"]);
  // A name with "..", as no packer writes it.
  const tar = readFileSync(join(dir, "p.tar"));
  writeFileSync(join(from, "zz-up.txt"), "bad");
  writeFileSync(join(from, "good.txt"), "good");
  execFileSync(TAR, ["-cf", join(dir, "up.tar"), "--format=ustar", "-P", "-s", ",zz-up,../up,", "-C", from, "good.txt", "zz-up.txt"]);
  const up = await editing.unpack(id, "up.tar", true);
  assert.deepEqual([up.skipped, readdirSync(join(dir, up.path)), existsSync(join(dir, "up.txt"))], [1, ["good.txt"], false]);
  assert.ok(tar.length > 0);
  writeFileSync(join(dir, "bad.zip"), "no archive");
  await assert.rejects(editing.unpack(id, "bad.zip", true), /can't be read/);
  execFileSync("zip", ["-qP", "secret", join(dir, "locked.zip"), "good.txt"], { cwd: from });
  await assert.rejects(editing.unpack(id, "locked.zip", true), /has a password/);
  assert.match(await (await raw({ path: "locked.zip", entry: "good.txt" })).text(), /has a password/);
  assert.deepEqual(readdirSync(dir).filter((n) => n.startsWith(".z7") || n === "bad" || n === "locked"), []);
});

test("the bytes of a file: in parts for a film, never one with secrets, never from outside", async (t) => {
  const { dir, id, raw, store, editing } = await setup(t);
  writeFileSync(join(dir, "f.mp4"), "0123456789");
  writeFileSync(join(dir, ".env"), "KEY=1");
  writeFileSync(join(dir, "f.html"), "<script>1</script>");
  const part = await raw({ path: "f.mp4" }, { range: "bytes=2-4" });
  assert.deepEqual([part.status, part.headers.get("content-range"), part.headers.get("content-type"), await part.text()], [206, "bytes 2-4/10", "video/mp4", "234"]);
  assert.deepEqual([await (await raw({ path: "f.mp4" }, { range: "bytes=-3" })).text(), (await raw({ path: "f.mp4" }, { range: "bytes=20-" })).status], ["789", 416]);
  const page = await raw({ path: "f.html" });
  assert.deepEqual([page.headers.get("content-type"), page.headers.get("content-disposition")?.startsWith("attachment")], ["application/octet-stream", true]);
  assert.deepEqual([(await raw({ path: ".env" })).status, (await raw({ path: "../from/a b.txt" })).status, (await raw({ path: "gone" })).status], [404, 409, 404]);
  store.setThreadArchived(id, true);
  await assert.rejects(editing.unpack(id, "f.mp4", true), /archive/);
});

/** "test_read_format_rar5_stored.rar" of libarchive's own tests. */
const RAR = "UmFyIRoHAQAzkrXlCgEFBgAFAQGAgAA4MAZjLAIDC50ABJ0ApIMCtEOglYAAAQ5oZWxsb3dvcmxkLnR4dAoDE34Oq1tW6Q4aaGVsbG8gbGliYXJjaGl2ZSB0ZXN0IHN1aXRlIQodd1ZRAwUEAA==";
