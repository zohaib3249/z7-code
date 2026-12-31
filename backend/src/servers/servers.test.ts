import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import type { ServerThing } from "../../../shared/servers.ts";
import { Kube } from "../database/kube/kube.ts";
import { openDb } from "../db.ts";
import { Changes } from "../lib/changes.ts";
import { MemorySecrets } from "../lib/keychain.ts";
import { tempHome } from "../test/tempHome.ts";
import { Servers } from "./servers.ts";
import { Ssh } from "./ssh.ts";
import { fakeLinux } from "./test/fakeLinux.ts";
import { PASSPHRASE, throwawaySshd } from "./test/sshd.ts";

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(ready: () => unknown): Promise<void> {
  for (let i = 0; !ready(); i++) {
    if (i > 400) throw new Error("it did not happen");
    await tick(25);
  }
}

describe("servers", () => {
  const home = tempHome();
  const at = (...p: string[]) => join(home.dir, ...p);
  const downloads = at("Downloads");
  mkdirSync(downloads);
  mkdirSync(at("there"));
  const linux = fakeLinux(at("linux"));
  const db = openDb(":memory:");
  const secrets = new MemorySecrets();
  const opened: { name: string; command: string; args: string[] }[] = [];
  const servers = new Servers({ db, secrets, changes: new Changes(), ssh: new Ssh({ dataDir: at("data") }), kube: new Kube({ program: "/nowhere/kubectl" }), kubeconfig: at("data/kube/config"), downloads, who: async () => "Browser", terminals: { start: async (name, o) => (opened.push({ name, ...o }), { id: "t" }), closeOf: async () => {} } });
  let sshd: Awaited<ReturnType<typeof throwawaySshd>>;
  let id = "";
  before(async () => {
    sshd = await throwawaySshd({ more: [linux.env] });
    const given = { id: null, fields: sshd.fields(), secret: null };
    const asks = (await servers.try({ ...given, trust: null })).asks!;
    assert.equal((await servers.try({ ...given, trust: asks.fingerprint })).ok, true);
    id = (await servers.save({ ...given, trust: asks.fingerprint })).id;
  });
  after(async () => {
    await servers.close();
    await sshd.cleanup();
    db.close();
    home.cleanup();
  });

  it("asks for the fingerprint once, connects, and tells when the connection is lost", async () => {
    const other = await servers.save({ id: null, fields: sshd.fields({ name: "Other" }), secret: null, trust: null });
    const asked = await servers.connect(other.id);
    assert.equal(asked.state, "off");
    assert.equal(asked.asks!.before, null);
    await assert.rejects(servers.master(other.id), /not said yes/);
    await assert.rejects(servers.trust(other.id, "SHA256:somethingelse"), /another fingerprint/);
    assert.equal((await servers.trust(other.id, asked.asks!.fingerprint)).state, "on");
    await sshd.stop();
    // The listener is gone; what was signed in goes when its process does.
    process.kill((await servers.master(other.id) as unknown as { child: { pid: number } }).child.pid);
    await until(() => servers.get(other.id).state === "lost");
    await sshd.start();
    assert.equal((await servers.connect(other.id)).state, "on");
    await servers.remove(other.id);
    assert.equal(servers.list().length, 1);
  });

  it("keeps a secret only in the Keychain, and lets go of it", async () => {
    const f = sshd.fields({ name: "Word", key: join(sshd.dir, "word.pem") });
    const s = await servers.save({ id: null, fields: f, secret: PASSPHRASE, trust: null });
    assert.ok(s.hasSecret);
    assert.ok(!JSON.stringify([servers.list(), db.prepare("SELECT * FROM servers").all()]).includes("$phrase"));
    assert.equal(await secrets.get(`server:${s.id}`), PASSPHRASE);
    // Without a new one it stays; with another key it goes.
    assert.ok((await servers.save({ id: s.id, fields: { ...f, name: "Word 2" }, secret: null, trust: null })).hasSecret);
    assert.ok(!(await servers.save({ id: s.id, fields: sshd.fields(), secret: null, trust: null })).hasSecret);
    assert.equal(await secrets.get(`server:${s.id}`), null);
    await servers.remove(s.id);
    await assert.rejects(servers.save({ id: null, fields: sshd.fields({ signIn: "password", key: null }), secret: null, trust: null }), /Type the password/);
  });

  it("works with files: names, texts, copies, rights, and nothing written over by accident", async () => {
    const dir = at("there");
    const p = (n: string) => join(dir, n);
    const name = "a 'b' $c \"d\" -e\n.txt";
    const task = (t: Parameters<typeof servers.doFiles>[1]) => servers.doFiles(id, t);
    await task({ do: "folder", path: p("sub") });
    await task({ do: "file", path: p(name) });
    await assert.rejects(task({ do: "file", path: p(name) }), /there already/);
    const made = await servers.writeFile({ id, path: p(name), text: "one\n", sha: (await servers.readFile({ id, path: p(name) }) as { sha: string }).sha, over: false });
    chmodSync(p(name), 0o640);
    // Somebody else writes meanwhile.
    writeFileSync(p(name), "two\n");
    await assert.rejects(servers.writeFile({ id, path: p(name), text: "three\n", sha: made.sha, over: false }), /Somebody changed/);
    await servers.writeFile({ id, path: p(name), text: "three\n", sha: made.sha, over: true });
    assert.equal(readFileSync(p(name), "utf8"), "three\n");
    assert.equal(statSync(p(name)).mode & 0o777, 0o640);
    symlinkSync(p(name), p("link"));
    const list = await servers.folder({ id, path: dir });
    assert.deepEqual(list.files.map((f) => [f.name, f.kind, f.to]).sort(), [[name, "file", null], ["link", "link", "file"], ["sub", "folder", null]].sort());
    await task({ do: "copy", paths: [p(name)], to: dir });
    assert.ok(existsSync(p("a 'b' $c \"d\" -e\n copy.txt")));
    await task({ do: "copy", paths: [p(name)], to: p("sub") });
    await assert.rejects(task({ do: "copy", paths: [p(name)], to: p("sub") }), /already/);
    await assert.rejects(task({ do: "move", paths: [p("sub")], to: p("sub") }), /into itself/);
    await task({ do: "rename", path: p(name), to: p("plain.txt") });
    await task({ do: "mode", paths: [p("plain.txt")], mode: 0o600 });
    assert.equal(statSync(p("plain.txt")).mode & 0o777, 0o600);
    writeFileSync(p("data.bin"), Buffer.from([0, 1, 2]));
    assert.equal((await servers.readFile({ id, path: p("data.bin") })).kind, "binary");
    writeFileSync(p("big.log"), Buffer.alloc(3 * 1024 * 1024, "a"));
    assert.equal((await servers.readFile({ id, path: p("big.log") })).kind, "large");
    await assert.rejects(task({ do: "delete", paths: ["/"] }), /whole server/);
    // The link goes, not what it leads to.
    symlinkSync(downloads, p("sub/out"));
    writeFileSync(join(downloads, "keep"), "x");
    await task({ do: "delete", paths: [p("sub")] });
    assert.ok(!existsSync(p("sub")) && existsSync(join(downloads, "keep")));
  });

  it("brings files down and up, whole or not at all", async () => {
    const dir = at("there");
    const big = Buffer.alloc(5_000_000, "0123456789abc");
    mkdirSync(join(dir, "pack/in"), { recursive: true });
    writeFileSync(join(dir, "pack/in/big"), big);
    writeFileSync(join(dir, "pack/small"), "s");
    const over = async (t: string) => {
      await until(() => servers.transfers.list().find((x) => x.id === t)?.state !== "running");
      return servers.transfers.list().find((x) => x.id === t)!;
    };
    const down = await over(servers.transfers.download(id, [join(dir, "pack")]));
    assert.deepEqual([down.state, down.done, down.files], ["done", 5_000_001, 2]);
    assert.ok(readFileSync(join(downloads, "pack/in/big")).equals(big));
    assert.equal((await over(servers.transfers.download(id, [join(dir, "pack")]))).path, join(downloads, "pack 2"));
    const stopped = servers.transfers.download(id, [join(dir, "pack")]);
    servers.transfers.stop(stopped);
    await tick(300);
    assert.ok(!readdirSync(downloads).some((n) => n.includes("z7-part") || n === "pack 3"));

    const gone = new AbortController().signal;
    const up = servers.transfers.beginUpload(id, { to: dir, name: "x", files: 2, bytes: 5_000_000, replace: false });
    async function* body() {
      for (let i = 0; i < big.length; i += 70_000) yield big.subarray(i, i + 70_000);
    }
    await servers.transfers.take(up, "new/deep/big", body(), gone);
    assert.ok(readFileSync(join(dir, "new/deep/big")).equals(big));
    await assert.rejects(servers.transfers.take(up, "../out", body(), gone), /can't be the name/);
    await assert.rejects(servers.transfers.take(up, "new/deep/big", body(), gone), /there already/);
    assert.deepEqual(readdirSync(join(dir, "new/deep")), ["big"]);
  });

  it("runs a command on several servers and writes it down without passwords", async () => {
    const two = await servers.save({ id: null, fields: sshd.fields({ name: "Second", port: 1 }), secret: null, trust: null });
    const run = servers.run({ ids: [id, two.id], command: "echo out; echo err >&2; exit 4" });
    let r = await servers.commands.watch(run);
    while (r.servers.some((s) => s.state === "running")) r = await servers.commands.watch(run);
    assert.deepEqual([r.servers[0]!.code, r.servers[0]!.text.split("\n").sort().join("")], [4, "errout"]);
    assert.match(r.servers[1]!.problem!, /takes no ssh connections/);
    servers.run({ ids: [id], command: "echo --password=hunter22" });
    await until(() => servers.commands.past(null, "").past.length >= 3);
    assert.ok(!JSON.stringify(servers.commands.past(null, "")).includes("hunter22"));
    assert.throws(() => servers.commands.keep({ id: null, name: "", command: "x --password=hunter22", servers: null }), /{{password}}/);
    servers.commands.keep({ id: null, name: "Restart", command: "restart {{service}}", servers: [two.id] });
    await servers.remove(two.id);
    assert.equal(servers.commands.saved().length, 0);
  });

  it("shows what runs, and starts and stops it with the password for sudo", async () => {
    const o = await servers.overview(id);
    assert.equal(o.system.name, "Debian GNU/Linux 13 (trixie)");
    assert.ok(o.memory && o.disks.length === 2 && o.apps.length > 10 && o.processes.length > 8);
    assert.deepEqual(o.ports.find((p) => p.port === 3000)!.app, { kind: "container", id: "metrics" });
    const nginx: ServerThing = { kind: "service", id: "nginx.service" };
    const state = async (n: string) => (await servers.overview(id)).apps.find((a) => a.id === n)!.state;
    assert.deepEqual(await servers.operate(id, nginx, "stop", null), { asks: "password" });
    assert.deepEqual(await servers.operate(id, nginx, "stop", "wrong"), { asks: "again" });
    assert.equal(await state("nginx.service"), "on");
    assert.deepEqual(await servers.operate(id, nginx, "stop", linux.password), { asks: null });
    assert.equal(await state("nginx.service"), "off");
    // Known until the connection ends.
    assert.deepEqual(await servers.operate(id, nginx, "start", null), { asks: null });
    assert.deepEqual(await servers.operate(id, { kind: "container", id: "metrics" }, "stop", null), { asks: null });
    assert.equal(await state("metrics"), "off");
    await assert.rejects(servers.operate(id, { kind: "service", id: "nope.service" }, "stop", null), /not there any more/);
    for (const bad of ["-x", "a;reboot", "$(x)", "a b"]) await assert.rejects(servers.operate(id, { kind: "service", id: bad }, "stop", null), /can't be found/);
    await assert.rejects(servers.operate(id, { kind: "process", pid: 1, seconds: null, name: "init" }, "end", null), /can't be changed/);
    assert.ok(!JSON.stringify([servers.commands.past(null, ""), servers.list()]).includes(linux.password));
    assert.equal(servers.commands.past(`server:${id}`, "Stop nginx").past.length, 1);
    await servers.disconnect(id);
    await servers.connect(id);
    assert.deepEqual(await servers.operate(id, nginx, "stop", null), { asks: "password" });
    assert.match(await servers.about(id, nginx), /Active: active/);
    const { logId } = await servers.watchLog({ id, thing: nginx });
    let log = await servers.logs.read(logId, 0);
    // A busy computer takes longer than one look; the page asks again too.
    for (let i = 0; i < 10 && log.lines.length === 0 && log.over === null; i++) log = await servers.logs.read(logId, 0);
    assert.ok(log.lines.length > 0 && log.first === 0, JSON.stringify(log));
    servers.logs.end(logId);
    await assert.rejects(servers.logs.read(logId, 0), /closed/);
  });

  it("does not end another process that got the same number", async () => {
    await assert.rejects(servers.operate(id, { kind: "process", pid: 999_999, seconds: 200_000, name: "x" }, "end", linux.password), /ended already/);
  });

  it("opens a port of the server here", async () => {
    const web = createServer((c) => c.end("from the server")).listen(0, "127.0.0.1");
    await new Promise((r) => web.once("listening", r));
    const t = await servers.openPort({ id, host: "0.0.0.0", port: (web.address() as { port: number }).port, name: null });
    const got = await new Promise<string>((done, fail) => {
      let all = "";
      connect(t.here, "127.0.0.1").on("data", (d) => (all += d)).on("end", () => done(all)).on("error", fail);
    });
    assert.equal(got, "from the server");
    await servers.disconnect(id);
    assert.deepEqual(servers.tunnels.list(), []);
    await assert.rejects(new Promise((done, fail) => connect(t.here, "127.0.0.1").on("connect", done).on("error", fail)));
    web.close();
  });
});
