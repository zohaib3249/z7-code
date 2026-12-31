import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { DOCKER_HERE } from "../../../shared/servers.ts";
import { Kube } from "../database/kube/kube.ts";
import { openDb } from "../db.ts";
import { Changes } from "../lib/changes.ts";
import { MemorySecrets } from "../lib/keychain.ts";
import { tempHome } from "../test/tempHome.ts";
import { dockerProblem, readBytes, readLook, readPorts } from "./docker.ts";
import { Servers } from "./servers.ts";
import { Ssh } from "./ssh.ts";
import { fakeLinux } from "./test/fakeLinux.ts";
import { throwawaySshd } from "./test/sshd.ts";

const box = (c: string) => c.repeat(64);

it("reads ports, sizes and what Docker complains about", () => {
  assert.deepEqual(readPorts("0.0.0.0:6380->6379/tcp, [::]:6380->6379/tcp, 443/tcp, 127.0.0.1:9000-9001->80-81/udp"), [
    { here: 6380, inside: 6379, proto: "tcp" }, { here: null, inside: 443, proto: "tcp" }, { here: 9000, inside: 80, proto: "udp" }, { here: 9001, inside: 81, proto: "udp" },
  ]);
  assert.deepEqual(readPorts(""), []);
  assert.equal(readBytes("61.5MiB / 7.75GiB"), 64_487_424);
  assert.equal(readBytes("2kB / 1GB"), 2_000);
  assert.equal(readBytes("--"), null);
  assert.match(dockerProblem("Error: remove x: volume is in use - [abc]")!, /still uses this volume/);
  assert.equal(dockerProblem("something else"), null);
});

it("tells why there is nothing to see, and when an answer was cut off", () => {
  assert.equal(readLook("\n@@m missing\n", "@@m")!.state, "missing");
  assert.equal(readLook("\n@@m closed\nCannot connect to the Docker daemon\n", "@@m")!.state, "off");
  assert.equal(readLook("\n@@m closed\npermission denied while trying to connect\n", "@@m")!.state, "closed");
  assert.equal(readLook("\n@@m version\n29\n", "@@m"), null);
  const at = (host: string) => readLook(`\n@@m host\n${host}\n\n@@m end\n`, "@@m")!.elsewhere;
  assert.equal(at("unix:///var/run/docker.sock"), null);
  assert.equal(at("ssh://me@build.example.com"), "me@build.example.com");
});

describe("docker", () => {
  const home = tempHome();
  const at = (...p: string[]) => join(home.dir, ...p);
  const linux = fakeLinux(at("linux"));
  const db = openDb(":memory:");
  const file = at("docker.json");
  process.env.FAKE_DOCKER = file;
  const opened: { name: string; command: string; args: string[] }[] = [];
  const servers = new Servers({ db, secrets: new MemorySecrets(), changes: new Changes(), ssh: new Ssh({ dataDir: at("data") }), kube: new Kube({ program: "/nowhere/kubectl" }), kubeconfig: at("data/kube/config"), docker: join(import.meta.dirname, "test/docker"), downloads: at("Downloads"), terminals: { start: async (name, o) => (opened.push({ name, ...o }), { id: "t" }), closeOf: async () => {} } });
  const { docker } = servers;
  let sshd: Awaited<ReturnType<typeof throwawaySshd>>;
  let id = "";
  before(async () => {
    sshd = await throwawaySshd({ more: [linux.env] });
    const given = { id: null, fields: sshd.fields(), secret: null };
    const asks = (await servers.try({ ...given, trust: null })).asks!;
    id = (await servers.save({ ...given, trust: asks.fingerprint })).id;
  });
  after(async () => {
    delete process.env.FAKE_DOCKER;
    await servers.close();
    await sshd.cleanup();
    db.close();
    home.cleanup();
  });
  const act = (where: string | null, kind: "container" | "image" | "volume" | "network", ids: string[], what: "start" | "stop" | "restart" | "remove") => docker.act({ at: where, kind, ids, name: "it", do: what, password: null });

  it("shows the same here and on a server", async () => {
    for (const where of [null, id]) {
      const look = await docker.look(where);
      assert.equal(look.state, "on");
      assert.deepEqual(look.containers.map((c) => [c.name, c.state, c.project]), [["metrics", "on", null], ["search", "on", null], ["old-shop", "failed", null], ["shop-db-1", "on", "shop"], ["shop-web-1", "on", "shop"], ["shop-worker-1", "failed", "shop"]]);
      assert.deepEqual(look.containers[4]!.ports, [{ here: 8080, inside: 80, proto: "tcp" }, { here: null, inside: 443, proto: "tcp" }]);
      assert.deepEqual(look.images.filter((i) => !i.used).map((i) => i.id), ["node:24-slim", `sha256:${box("7")}`]);
      assert.deepEqual(look.volumes.map((v) => [v.id, v.used]), [["shop_db-data", true], ["shop_uploads", true], ["old-cache", false]]);
      assert.deepEqual(look.networks.map((n) => n.fixed), [true, true, true, false]);
      const { usage } = await docker.usage(where);
      assert.equal(usage.length, 4);
      assert.equal(usage[1]!.cpu, 3.6);
      assert.equal((await docker.space(where)).rows[3]!.free, "3.1GB");
    }
  });

  it("starts, stops and removes, says in plain words why not, and notes it", async () => {
    for (const where of [null, id]) {
      assert.deepEqual(await act(where, "container", [box("d"), box("e")], "stop"), { asks: null });
      assert.deepEqual((await docker.look(where)).containers.filter((c) => c.words.startsWith("Up")).map((c) => c.name), ["metrics", "search"]);
      await act(where, "container", [box("d")], "start");
      await assert.rejects(act(where, "volume", ["shop_db-data"], "remove"), /still uses this volume/);
      await assert.rejects(act(where, "image", ["postgres:18"], "remove"), /still uses this image/);
      await act(where, "volume", ["old-cache"], "remove");
      await act(where, "container", [box("a")], "remove");
      assert.deepEqual(await docker.clean({ at: where, what: "images", password: null }), { asks: null, freed: "619MB" });
      assert.equal((await docker.clean({ at: where, what: "cache", password: null })).freed, "3.1GB");
      const look = await docker.look(where);
      assert.ok(!look.containers.some((c) => c.name === "metrics") && look.volumes.length === 2 && look.images.every((i) => i.used));
    }
    const { past } = servers.commands.past(DOCKER_HERE, "");
    assert.ok(past.some((p) => p.command === "Remove volume it" && p.code === 1) && past.some((p) => p.command === "Clear the build cache"));
  });

  it("takes only names, and only what fits the kind", async () => {
    for (const bad of ["--all", "a;reboot", "$(x)", "a b", ""]) await assert.rejects(act(null, "container", [bad], "stop"), /can't be found/);
    await assert.rejects(act(null, "volume", ["shop_uploads"], "stop"), /can't be done/);
    await assert.rejects(act(null, "image", ["a", "b"], "remove"), /Choose what/);
    await assert.rejects(docker.clean({ at: null, what: "constructor" as never, password: null }), /Choose what/);
  });

  it("opens a shell and follows a log", async () => {
    await docker.shell({ at: null, id: box("b"), cols: 80, rows: 24 });
    await docker.shell({ at: id, id: box("b"), cols: 80, rows: 24 });
    assert.deepEqual(opened.map((o) => o.name), [DOCKER_HERE, `server:${id}`]);
    assert.match(opened[0]!.args.at(-1)!, /exec -it b+ sh -c/);
    for (const where of [null, id]) {
      const { logId } = await docker.watchLog(where, box("b"));
      let lines: string[] = [];
      while (lines.length < 13) lines = [...lines, ...(await servers.logs.read(logId, lines.length)).lines];
      assert.match(lines[0]!, /request done/);
      servers.logs.end(logId);
      assert.match(await docker.about(where, box("b")), /Image: +getmeili/);
    }
  });

  it("says when it does not run", async () => {
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), off: true }));
    assert.equal((await docker.look(null)).state, "off");
    await assert.rejects(docker.usage(null), /does not run/);
  });
});
