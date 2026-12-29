import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { isNear } from "../../../shared/servers.ts";
import { Kube } from "../database/kube/kube.ts";
import { openDb } from "../db.ts";
import { Changes } from "../lib/changes.ts";
import { MemorySecrets } from "../lib/keychain.ts";
import { tempHome } from "../test/tempHome.ts";
import { savedHosts, savedKeys } from "./keep.ts";
import { addressesOf, systemOf } from "./lan.ts";
import { Servers } from "./servers.ts";
import { Ssh } from "./ssh.ts";
import { throwawaySshd } from "./test/sshd.ts";

const Z = "255.255.255.0";

it("looks only at the networks around this computer", () => {
  const all = addressesOf([{ name: "en0", address: "192.168.1.7", netmask: Z }, { name: "utun3", address: "10.8.0.2", netmask: Z }, { name: "bridge100", address: "192.168.64.1", netmask: Z }, { name: "en1", address: "203.0.113.5", netmask: Z }]);
  assert.equal(all.length, 253);
  assert.ok(all.every((a) => a.startsWith("192.168.1.")) && !all.includes("192.168.1.7"));
  assert.deepEqual([all[0], all.at(-1)], ["192.168.1.1", "192.168.1.254"]);
  // Of a very big one only what is close.
  assert.ok(addressesOf([{ name: "eth0", address: "10.20.30.40", netmask: "255.0.0.0" }]).every((a) => a.startsWith("10.20.30.")));
  assert.equal(addressesOf([{ name: "eth0", address: "172.16.5.9", netmask: "255.255.252.0" }]).length, 1021);
});

it("knows what is near, and what a system calls itself", () => {
  for (const h of ["192.168.0.4", "10.1.2.3", "172.20.0.1", "pi.local", "fe80::1%en0"]) assert.ok(isNear(h), h);
  for (const h of ["203.0.113.5", "172.32.0.1", "shop.example.com", "100.64.0.1", "local.example.com"]) assert.ok(!isNear(h), h);
  assert.equal(systemOf("SSH-2.0-OpenSSH_9.6p1 Ubuntu-3ubuntu13"), "Ubuntu");
  assert.equal(systemOf("SSH-2.0-OpenSSH_9.9"), null);
});

it("reads the servers and keys that ssh has, and never what is in a key", () => {
  const home = tempHome();
  const ssh = join(home.dir, ".ssh");
  mkdirSync(join(ssh, "more"), { recursive: true });
  const put = (name: string, text: string) => writeFileSync(join(ssh, name), text);
  put("config", ["Include more/*", "Host shop web", "  HostName 203.0.113.5", "  User ubuntu", "  IdentityFile ~/.ssh/shop.pem", "Host inner", "  HostName 10.0.0.4", "  ProxyJump shop", "Match host x", "  User nobody", "Host * !shop", "  User=everyone", "  Port 2222", ""].join("\n"));
  put("more/home", 'Host pi\n  HostName 192.168.1.20\n  User "pi"\n');
  put("shop.pem", "-----BEGIN RSA PRIVATE KEY-----\nsecretsecret\n");
  put("id_ed25519", "-----BEGIN OPENSSH PRIVATE KEY-----\nsecretsecret\n");
  put("id_ed25519.pub", "ssh-ed25519 AAAA me at home\n");
  put("known_hosts", "x");
  put("notes.txt", "not a key");
  assert.deepEqual(savedHosts(home.dir).map((h) => [h.name, h.host, h.port, h.user, h.key, h.special]), [
    ["pi", "192.168.1.20", 2222, "pi", null, false],
    ["shop", "203.0.113.5", 22, "ubuntu", "~/.ssh/shop.pem", false],
    ["web", "203.0.113.5", 2222, "ubuntu", "~/.ssh/shop.pem", false],
    ["inner", "10.0.0.4", 2222, "everyone", null, true],
  ]);
  const keys = savedKeys(new Map([["~/.ssh/shop.pem", ["Shop"]], ["/nowhere/gone.pem", ["Old"]]]), home.dir);
  assert.deepEqual(keys, [
    { path: "~/.ssh/shop.pem", name: "shop.pem", note: null, used: ["Shop", "shop", "web"] },
    { path: "~/.ssh/id_ed25519", name: "id_ed25519", note: "me at home", used: [] },
  ]);
  assert.ok(!JSON.stringify(keys).includes("secret"));
  assert.deepEqual([savedHosts("/nowhere"), savedKeys(new Map(), "/nowhere")], [[], []]);
  home.cleanup();
});

describe("a server whose address changed", () => {
  const home = tempHome();
  const db = openDb(":memory:");
  // This computer answers at 127.0.0.1 only; .2 stands for the address of yesterday.
  let around = ["127.0.0.3", "127.0.0.1"];
  const servers = new Servers({ db, secrets: new MemorySecrets(), changes: new Changes(), ssh: new Ssh({ dataDir: join(home.dir, "data") }), kube: new Kube({ program: "/nowhere/kubectl" }), kubeconfig: join(home.dir, "kube"), downloads: home.dir, terminals: { start: async () => ({ id: "t" }), closeOf: async () => {} }, lan: { addresses: () => around, near: (h) => h.startsWith("127.") } });
  let sshd: Awaited<ReturnType<typeof throwawaySshd>>;
  let id = "";
  const move = (host: string) => db.prepare("UPDATE servers SET fields_json = json_set(fields_json, '$.host', ?) WHERE id = ?").run(host, id);
  before(async () => {
    sshd = await throwawaySshd();
    const given = { id: null, fields: sshd.fields(), secret: null };
    const asks = (await servers.try({ ...given, trust: null })).asks!;
    id = (await servers.save({ ...given, trust: asks.fingerprint })).id;
  });
  after(async () => {
    await servers.close();
    await sshd.cleanup();
    db.close();
    home.cleanup();
  });

  it("is found by its key, and the new address is kept", async () => {
    move("127.0.0.2");
    const s = await servers.connect(id);
    assert.deepEqual([s.state, s.fields.host, s.problem], ["on", "127.0.0.1", null]);
    assert.match(s.note!, /new address: 127\.0\.0\.1, before 127\.0\.0\.2/);
    await servers.disconnect(id);
    assert.equal(servers.get(id).note, null);
  });
  it("is seen in the network, also with an old address", async () => {
    move("127.0.0.2");
    assert.deepEqual((await servers.scan()).filter((f) => f.port === sshd.port).map((f) => [f.host, f.savedId]), [["127.0.0.1", id]]);
  });
  it("is not taken for another one with a different key", async () => {
    await sshd.stop();
    await sshd.start("host2");
    const s = await servers.connect(id);
    assert.deepEqual([s.state, s.fields.host], ["off", "127.0.0.2"]);
    assert.match(s.problem!, /not at another address in your network/);
    assert.deepEqual((await servers.scan()).filter((f) => f.port === sshd.port).map((f) => f.savedId), [null]);
    // Somebody else has its address now: the user is asked, as always.
    move("127.0.0.1");
    assert.ok((await servers.connect(id)).asks?.before);
  });
  it("does not wait for one that takes the call and says nothing", async () => {
    await sshd.stop();
    const silent = createServer(() => {}).listen(sshd.port, "127.0.0.1");
    around = ["127.0.0.1"];
    const from = Date.now();
    assert.equal((await servers.connect(id)).state, "off");
    assert.ok(Date.now() - from < 8_000);
    silent.close();
  });
});
