import assert from "node:assert/strict";
import { chmodSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { sshFolderOf } from "../lib/lock.ts";
import { tempHome } from "../test/tempHome.ts";
import { checkPath, checkServer, quoted } from "./names.ts";
import { closeKey, hostsFileOnWindows, Ssh, SshError } from "./ssh.ts";
import { PASSPHRASE, throwawaySshd } from "./test/sshd.ts";

const never = new AbortController().signal;

describe("ssh", () => {
  const home = tempHome();
  let sshd: Awaited<ReturnType<typeof throwawaySshd>>;
  const ssh = new Ssh({ dataDir: home.dir });
  before(async () => void (sshd = await throwawaySshd()));
  after(async () => {
    await sshd.cleanup();
    home.cleanup();
  });
  const asked = async (known: string | null, f = sshd.fields()) => {
    const err = await ssh.connect(f, null, known, never).then(() => null, (e: SshError) => e);
    assert.equal(err?.why, "host");
    return err!.asks!;
  };

  it("asks about a new server, signs in, and runs through one connection", async () => {
    const { line, fingerprint, before: old, kind } = await asked(null);
    assert.match(fingerprint, /^SHA256:.{43}$/);
    assert.equal(kind, "ED25519");
    assert.equal(old, null);
    const m = await ssh.connect(sshd.fields(), null, line, never);
    assert.equal(statSync(ssh.folder).mode & 0o777, 0o700);
    const r = await m.run("echo hello; exit 3");
    assert.deepEqual([r.stdout, r.code], ["hello\n", 3]);
    await m.end();
    // Nothing signs in anew once it is gone.
    assert.notEqual((await m.run("echo hello")).code, 0);
    assert.deepEqual(readdirSync(ssh.folder), ["askpass"]);
  });

  it("hands over a passphrase, and says when it is wrong or missing", async () => {
    const f = sshd.fields({ key: join(sshd.dir, "word.pem") });
    const { line } = await asked(null, f);
    const m = await ssh.connect(f, PASSPHRASE, line, never);
    assert.equal((await m.run("echo ok")).stdout, "ok\n");
    await m.end();
    await assert.rejects(ssh.connect(f, "wrong", line, never), /passphrase of the key is not right/);
    await assert.rejects(ssh.connect(f, null, line, never), /passphrase/);
  });

  it("hands over a password: never on a command line, in what others can see, or in a file", async () => {
    const [password, log] = ["p4ss ' $word\\", join(sshd.dir, "ssh.log")];
    process.env.FAKE_SSH = join(sshd.dir, "fake.json");
    writeFileSync(process.env.FAKE_SSH, JSON.stringify({ password, log, key: join(sshd.dir, "key.pem") }));
    const f = sshd.fields({ signIn: "password", key: null });
    const { line } = await asked(null, f);
    const own = new Ssh({ dataDir: home.dir, program: join(import.meta.dirname, "test/passwordSsh.mjs") });
    const m = await own.connect(f, password, line, never);
    assert.equal((await m.run("echo in")).stdout, "in\n");
    assert.deepEqual(readdirSync(own.folder).filter((n) => !n.startsWith("m-")), ["askpass"]);
    await m.end();
    await assert.rejects(own.connect(f, "wrong", line, never), /refused the user .* with this password/);
    const said = readFileSync(log, "utf8");
    assert.match(said, /PreferredAuthentications=password/);
    assert.ok(!said.includes("p4ss") && !readFileSync(join(own.folder, "askpass"), "utf8").includes("p4ss"));
    delete process.env.FAKE_SSH;
  });

  it("stops when the server shows another fingerprint", async () => {
    const { line, fingerprint } = await asked(null);
    await sshd.stop();
    await sshd.start("host2");
    const now = await asked(line);
    assert.equal(now.before, fingerprint);
    assert.notEqual(now.fingerprint, fingerprint);
    await sshd.stop();
    await sshd.start();
  });

  it("refuses a key others can read, and closes it", async () => {
    const key = join(sshd.dir, "open.pem");
    sshd.copyKey(key);
    chmodSync(key, 0o644);
    const err = await ssh.connect(sshd.fields({ key }), null, null, never).then(() => null, (e: SshError) => e);
    assert.equal(err?.why, "key-open");
    closeKey(key);
    assert.equal(statSync(key).mode & 0o777, 0o600);
  });

  it("says what is wrong in plain words", async () => {
    const { line } = await asked(null);
    await assert.rejects(ssh.connect(sshd.fields({ user: "nobody-here" }), null, line, never), /refused the user nobody-here with this key/);
    await assert.rejects(ssh.connect(sshd.fields({ port: 1 }), null, line, never), /takes no ssh connections/);
    await assert.rejects(ssh.connect(sshd.fields({ signIn: "password", key: null }), "x", line, never), /only keys/);
  });

  it("keeps the path of a socket short", () => {
    assert.equal(sshFolderOf("/Users/someone/.z7-code"), "/Users/someone/.z7-code/ssh");
    assert.ok(sshFolderOf(`/${"long/".repeat(30)}`).length < 60);
  });
});

describe("what goes on a command line", () => {
  const f = { name: "", group: "", host: "server.example.com", port: 22, user: "ubuntu", signIn: "password" as const, key: null };
  it("takes no options and no spaces", () => {
    assert.equal(checkServer(f).name, "server.example.com");
    for (const host of ["-oProxyCommand=x", "a b", "a\nb", "$(x)", "a;b", ""]) assert.throws(() => checkServer({ ...f, host }));
    for (const user of ["-l", "a b", ""]) assert.throws(() => checkServer({ ...f, user }));
    assert.throws(() => checkServer({ ...f, signIn: "key", key: "relative" }));
  });
  it("quotes for the shell on the other side", () => {
    assert.equal(quoted("/a/b-c.txt"), "/a/b-c.txt");
    assert.equal(quoted("it's $(x)"), `'it'\\''s $(x)'`);
    assert.equal(checkPath("/a/../../b//c/"), "/b/c");
  });
});

it("on Windows the file of the known host is one setting even with a space in the path", () => {
  assert.equal(hostsFileOnWindows("C:\\Users\\Ann Lee\\AppData\\Roaming\\Z7 Code\\ssh\\h-1a2b"), '"C:/Users/Ann Lee/AppData/Roaming/Z7 Code/ssh/h-1a2b"');
});
