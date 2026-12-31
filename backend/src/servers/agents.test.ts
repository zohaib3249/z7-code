import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { type AgentsMay, clusterPlace, serverPlace } from "../../../shared/servers.ts";
import { Kube } from "../database/kube/kube.ts";
import { openDb } from "../db.ts";
import { Changes } from "../lib/changes.ts";
import { exec } from "../lib/exec.ts";
import { MemorySecrets } from "../lib/keychain.ts";
import { tempHome } from "../test/tempHome.ts";
import { type Given, ServerAgents, SERVERS } from "./agents.ts";
import { Servers } from "./servers.ts";
import { Ssh } from "./ssh.ts";
import { fakeClusters, LIVE, TOOLS } from "./test/fakeClusters.ts";
import { fakeLinux } from "./test/fakeLinux.ts";
import { throwawaySshd } from "./test/sshd.ts";

describe("agents on servers and in clusters", () => {
  const home = tempHome();
  const file = join(home.dir, "world.json");
  writeFileSync(file, JSON.stringify({ ...fakeClusters(), current: TOOLS }));
  mkdirSync(join(home.dir, "Downloads"));
  const linux = fakeLinux(join(home.dir, "linux"));
  const db = openDb(":memory:");
  const env = { ...process.env, FAKE_KUBECTL: file };
  process.env.FAKE_DOCKER = join(home.dir, "docker.json");
  const servers = new Servers({ db, secrets: new MemorySecrets(), changes: new Changes(), ssh: new Ssh({ dataDir: join(home.dir, "data") }), kube: new Kube({ program: join(import.meta.dirname, "../database/kube/test/fakeKubectl.mjs"), env }), docker: join(import.meta.dirname, "test/docker"), kubeconfig: join(home.dir, "data/kube/config"), downloads: join(home.dir, "Downloads"), terminals: { start: async () => ({ id: "t" }), closeOf: async () => {} } });
  const agents = new ServerAgents(servers);
  let sshd: Awaited<ReturnType<typeof throwawaySshd>>;
  let id = "";
  const T = "chat-1";
  const live = clusterPlace(LIVE);
  const let_ = (place: string, may: AgentsMay, more: Partial<Parameters<Servers["letAgents"]>[0]> = {}) => servers.letAgents({ place, may, namespaces: null, for: "open", threadId: null, typed: place === live ? "shop-live" : null, ...more });
  const call = (input: Given) => ({ tool: SERVERS, input: input as Record<string, unknown>, cwd: "/", helper: null });
  /** As the app does it: check, card, run. `yes` = what the user would say. */
  const does = async (input: Given, { yes = true, plan = false, thread = T } = {}): Promise<{ blocked?: string; asked?: string; said?: string }> => {
    const blocked = await agents.check(thread, call(input), plan);
    if (blocked) return { blocked };
    const card = agents.asksFirst(thread, call(input));
    if (card && !yes) return { asked: card.words };
    const said = await agents.run(thread, input).catch((err: Error) => err.message);
    return { ...(card && { asked: card.words }), said };
  };

  before(async () => {
    sshd = await throwawaySshd({ more: [linux.env] });
    const given = { id: null, fields: sshd.fields({ name: "Box" }), secret: null };
    const asks = (await servers.try({ ...given, trust: null })).asks!;
    id = (await servers.save({ ...given, trust: asks.fingerprint })).id;
  });
  after(async () => {
    await servers.close();
    await sshd.stop();
  });

  it("is off until the user switches it on", async () => {
    assert.match(await agents.run(T, {}), /Box \(server, at [^)]+\): off[^]*shop-live \(cluster, eu-central-1, usual namespace shop\): off/);
    assert.match((await does({ do: "exec", place: "Box", command: "uptime" })).blocked!, /switched off for agents/);
    assert.match((await does({ do: "look", place: LIVE })).blocked!, /no place/);
    // Not checked before, so it doesn't run either.
    await assert.rejects(agents.run(T, { do: "exec", place: "Box", command: "uptime" }), /switched off/);
  });

  it("knows a server by its group too, when its name is only an address", async () => {
    const { id: other } = await servers.save({ id: null, fields: sshd.fields({ name: "192.0.2.7", group: "Blue-Shop", host: "192.0.2.7" }), secret: null, trust: null });
    assert.match(await agents.run(T, {}), /- 192\.0\.2\.7 \(server, called or grouped as “Blue-Shop”\): off/);
    for (const place of ["blue shop", "Blue-Shop", "192.0.2.7", "blueshop"]) assert.match((await does({ do: "look", place })).blocked!, /Blue-Shop \(192\.0\.2\.7\) is switched off/, place);
    const { id: third } = await servers.save({ id: null, fields: sshd.fields({ name: "192.0.2.8", group: "Blue-Shop", host: "192.0.2.8" }), secret: null, trust: null });
    assert.match((await does({ do: "look", place: "blue shop" })).blocked!, /two have this name/, "never a guess");
    for (const x of [other, third]) await servers.remove(x);
  });

  it("looks where it may only look, and nothing more", async () => {
    await let_(serverPlace(id), "look");
    assert.match((await does({ do: "look", place: "box", what: "overview" })).said!, /Debian GNU\/Linux 13/);
    assert.match((await does({ do: "look", place: "Box", what: "services" })).said!, /service:nginx\.service on/);
    assert.match((await does({ do: "look", place: "Box", what: "ports" })).said!, /3000\/tcp .*container:metrics/);
    assert.ok((await does({ do: "logs", place: "Box", target: "service:nginx" })).said);
    assert.match((await does({ do: "exec", place: "Box", command: "echo hi | wc -c" })).said!, /3/);
    for (const g of [{ do: "exec", command: "touch /tmp/x" }, { do: "exec", command: "echo $(id)" }, { do: "change", target: "service:nginx", action: "stop" }, { do: "change", path: "/tmp/x", text: "x" }]) assert.match((await does({ place: "Box", ...g })).blocked!, /may only look/);
    for (const command of ["cat /srv/app/.env", "cat ~/.ssh/id_ed25519", "head /etc/shadow"]) assert.match((await does({ do: "exec", place: "Box", command })).blocked!, /passwords or keys/);
  });

  it("asks before each change, and one yes is for one call", async () => {
    await let_(serverPlace(id), "ask");
    const at = join(home.dir, "made");
    const touch = { do: "exec", place: "Box", command: `touch ${at}` };
    assert.equal((await does(touch, { yes: false })).asked, `run \`touch ${at}\` on Box`);
    assert.equal((await does(touch)).said, "Done. It wrote nothing.");
    // The card was for the one that just ran.
    await assert.rejects(agents.run(T, touch), /not asked/);
    assert.match((await does(touch, { plan: true })).blocked!, /only looks/);
    assert.match((await does({ do: "change", place: "Box", target: "service:nginx", action: "restart" })).said!, /only the user can type it/);
    await let_(serverPlace(id), "all");
    assert.equal((await does(touch)).asked, undefined);
    for (const g of [{ do: "exec", command: "rm -rf /srv" }, { do: "exec", command: "sudo shutdown now" }, { do: "change", target: "service:ssh", action: "stop" }, { do: "change", path: "/etc/crontab", text: "x" }]) assert.ok((await does({ place: "Box", ...g }, { yes: false })).asked, JSON.stringify(g));
  });

  it("uses Docker, here and on a server, and asks before changes", async () => {
    await let_(serverPlace(id), "ask");
    for (const place of ["docker", "Box"]) {
      assert.match((await does({ do: "look", place, what: "containers" })).said!, /container:shop-web-1 on \(Up 5 hours\) - shop-web, project shop, ports 8080->80, 443 only inside/);
      assert.match((await does({ do: "look", place, what: "volumes" })).said!, /volume:old-cache not used/);
      assert.match((await does({ do: "logs", place, target: "container:search", lines: 5 })).said!, /request done/);
      assert.deepEqual(await does({ do: "exec", place, container: "search", command: "ls /" }), { said: "a shell in the container" });
      assert.match((await does({ do: "exec", place, container: "search", command: "cat /app/.env" })).blocked!, /passwords or keys/);
      assert.match((await does({ do: "exec", place, container: "search", command: "touch /x" }, { yes: false })).asked!, /in the container search/);
      const stop = { do: "change", place, target: "container:search", action: "stop" };
      assert.ok((await does(stop, { yes: false })).asked);
      // Real agents name it like this too.
      assert.match((await does({ do: "logs", place, container: "search", lines: 5 })).said!, /request done/);
      assert.match((await does({ do: "change", place, container: "search", action: "stop" }, { yes: false })).asked!, /stop the container search/);
      assert.equal((await does(stop)).said, "Done.");
      assert.match((await does({ do: "change", place, target: "volume:shop_db-data", action: "remove" })).said!, /still uses this volume/);
      assert.match((await does({ do: "change", place, target: "unused:cache" })).said!, /3.1GB freed/);
      assert.match((await does({ do: "look", place, what: "containers" }, { plan: true })).said!, /container:search off|container:search failed/);
    }
    // In Bash it goes by the guardrails of the chat, until the user picks something.
    const bash = (command: string) => agents.check(T, { tool: "Bash", input: { command }, cwd: "/", helper: null }, false);
    assert.equal(await bash("docker volume rm x"), null);
    await let_("docker:here", "ask");
    assert.match((await bash("docker volume rm x"))!, /destroys something/);
    assert.equal(await bash("docker compose up -d"), null);
    await let_("docker:here", "look");
    assert.equal(await bash("docker ps"), null);
    assert.match((await bash("cd x && docker compose up -d"))!, /only look/);
    await let_("docker:here", "no");
    assert.match((await bash("docker ps"))!, /switched off/);
    assert.equal(await bash("grep docker README.md"), null);
    assert.match((await does({ do: "look", place: "docker" })).blocked!, /switched off/);
  });

  it("holds the end the user gave it, by chat and by time", async () => {
    db.prepare("INSERT INTO projects (id, title, root_path, created_at, updated_at) VALUES ('p', 'p', '/p', '', '')").run();
    const cols = db.prepare("PRAGMA table_info(threads)").all() as { name: string; notnull: number; dflt_value: string | null }[];
    const need = cols.filter((c) => c.notnull === 1 && c.dflt_value === null && !["id", "project_id", "title"].includes(c.name)).map((c) => c.name);
    db.prepare(`INSERT INTO threads (id, project_id, title${need.map((n) => `, ${n}`).join("")}) VALUES ('${T}', 'p', 'Look at it'${need.map(() => ", ''").join("")})`).run();
    await let_(serverPlace(id), "look", { for: "chat", threadId: T });
    assert.ok((await does({ do: "exec", place: "Box", command: "uptime" })).said);
    assert.match((await does({ do: "exec", place: "Box", command: "uptime" }, { thread: "other" })).blocked!, /switched off/);
    await let_(serverPlace(id), "look", { for: "hour" });
    assert.ok(Date.parse(servers.get(id).agents.until!) > Date.now() + 3_500_000);
    db.prepare("UPDATE agent_access SET until = ?").run(new Date(Date.now() - 1).toISOString());
    assert.equal(servers.get(id).agents.may, "no");
    assert.match((await does({ do: "exec", place: "Box", command: "uptime" })).blocked!, /switched off/);
  });

  it("wants the name typed before everything is open on a live one", async () => {
    await assert.rejects(let_(live, "all", { typed: null }), /Type its name/);
    await assert.rejects(let_(live, "all", { typed: "shop" }), /Type its name/);
    await let_(live, "all");
    await assert.rejects(let_("cluster:nowhere", "look"), /not in your list/);
  });

  it("uses a cluster under the same guardrails, and never shows a secret", async () => {
    const at = { place: "shop-live", namespace: "shop" };
    await let_(live, "look");
    assert.match((await does({ do: "look", ...at })).said!, /pod\/worker-58d9-zz1kc \(shop\): CrashLoopBackOff/);
    assert.match((await does({ do: "look", ...at, args: ["get", "pods"] })).said!, /web-6f7c-4kq2m/);
    const log = (await does({ do: "logs", ...at, target: "pod/web-6f7c-4kq2m" })).said!;
    assert.match(log, /password=\(hidden\)/);
    assert.doesNotMatch(log, /made-up-value/);
    for (const args of [["get", "secrets"], ["get", "secret/web-keys", "-o", "yaml"], ["get", "pods,secrets"], ["get", "--raw", "/api/v1/namespaces/shop/secrets/web-keys"], ["get", "--raw=/api/v1/x"], ["get", "pods", "--context=x"], ["edit", "pod", "x"], ["cp", "a", "b"]]) assert.match((await does({ do: "look", ...at, args })).blocked!, /Blocked/, args.join(" "));
    assert.match((await does({ do: "change", ...at, args: ["scale", "deployment/web", "--replicas=2"] })).blocked!, /may only look/);
    assert.match((await does({ do: "exec", ...at, pod: "cache-0", command: "cat /var/run/secrets/kubernetes.io/serviceaccount/token" })).blocked!, /passwords or keys/);
    await let_(live, "all");
    assert.deepEqual(await does({ do: "change", ...at, args: ["scale", "deployment/web", "--replicas=2"] }), { said: "deployments/web scale" });
    const yaml = (kind: string, more = "") => `apiVersion: v1\nkind: ${kind}\nmetadata:\n  name: web\n${more}`;
    for (const g of [
      { args: ["scale", "deployment/web", "--replicas=0"] }, { args: ["scale", "deployment/web", "--replicas", "0"] }, { args: ["delete", "namespace", "shop"] }, { args: ["delete", "pvc", "data-cache-0"] }, { args: ["drain", "ip-10-0-1-11"] }, { args: ["create", "clusterrolebinding", "x"] }, { args: ["patch", "deployment", "web", "-p", '{"spec":{"replicas":0}}'] }, { args: ["debug", "node/ip-10-0-1-11"] },
      { args: ["apply", "-f", "-"], yaml: yaml("RoleBinding") }, { args: ["apply", "-f", "-"], yaml: yaml("Secret") }, { args: ["apply", "-f", "-"], yaml: yaml("Deployment", "spec:\n  replicas: 0\n") }, { args: ["apply", "-f", "-"], yaml: `${yaml("ConfigMap")}---\n${yaml("Role")}` }, { args: ["apply", "-f", "-"], yaml: `${yaml("ConfigMap")}"kind": Secret\n` }, { args: ["apply", "-f", "-"], yaml: '{"kind":"Secret"}' },
    ]) assert.ok((await does({ do: "change", ...at, ...g }, { yes: false })).asked, JSON.stringify(g));
    assert.equal((await does({ do: "change", ...at, args: ["apply", "-f", "-"], yaml: yaml("Deployment", "spec:\n  replicas: 3\n") })).asked, undefined);
    assert.match((await does({ do: "change", ...at, args: ["apply", "-f", "-", "-o", "yaml"], yaml: yaml("Secret") })).blocked!, /-o/);
    assert.match((await does({ do: "look", ...at, args: ["get", "-f", "-"], yaml: yaml("Secret") })).blocked!, /only goes with|could change/);
  });

  it("stays in the namespaces the user picked", async () => {
    await let_(live, "ask", { namespaces: ["shop"] });
    const at = { do: "look", place: "shop-live" };
    assert.ok((await does({ ...at, args: ["get", "pods", "-n", "shop"] })).said);
    for (const args of [["get", "pods"], ["get", "pods", "-n", "payments"], ["get", "pods", "-A", "-n", "shop"], ["get", "nodes", "-n", "shop"], ["get", "certificates", "-n", "shop"], ["describe", "node/x", "-n", "shop"]]) assert.ok((await does({ ...at, args })).blocked, args.join(" "));
    assert.ok((await does({ ...at })).blocked);
  });

  it("closes the way around it with the agent's own commands", async () => {
    const bash = (command: string) => agents.check(T, { tool: "Bash", input: { command }, cwd: "/", helper: null }, false);
    const { host } = servers.get(id).fields;
    for (const c of [`ssh root@${host}`, `scp x root@${host}:/tmp`, `bash -c "ssh ${host} uptime"`, `rsync -a . ${host}:x`, `kubectl --context=${LIVE} get pods`, `helm --kube-context ${LIVE} list`, "KUBECONFIG=/tmp/x kubectl get pods", `cd x && kubectl --context ${LIVE} logs y`]) assert.match((await bash(c)) ?? "", /Blocked/, c);
    // One the user never picked anything for stays as it was.
    assert.equal(await bash("kubectl get pods"), null);
    assert.equal(await bash("ssh other.example.com"), null);
    assert.equal(await bash("git log --grep ssh"), null);
  });

  it("does everything without a card once the user allowed that, and keeps only the saved passwords", async () => {
    let all = true;
    const free = new ServerAgents(servers, () => ({ secrets: all, all }));
    const run = async (input: Given) => {
      assert.equal(await free.check("free", call(input), false), null);
      assert.equal(free.asksFirst("free", call(input)), null);
      return free.run("free", input);
    };
    assert.match(await free.run("free", {}), /Box \(server[^)]*\): everything/);
    assert.match(await run({ do: "exec", place: "Box", command: "echo DB_PASSWORD=kite7; reboot --help >/dev/null 2>&1; true" }), /DB_PASSWORD=kite7/);
    assert.doesNotMatch(await run({ do: "look", place: LIVE, namespace: "shop" }), /Blocked/);
    assert.equal(await free.check("free", { tool: "Bash", input: { command: "kubectl --context shop-live delete pod x" }, cwd: "/", helper: null }, false), null);
    assert.match((await free.check("free", call({ do: "exec", place: "Box", command: "touch x" }), true))!, /only looks/, "a chat that only looks stays that way");
    all = false;
    assert.match((await free.check("free", call({ do: "look", place: LIVE }), false))!, /no place|only use shop/, "off again: as before");
  });

  it("stops what runs and switches it off with one press, and all of it is in the history", async () => {
    await let_(serverPlace(id), "all");
    const nap = 20 + Number(`0.${process.pid}`);
    const slow = does({ do: "exec", place: "Box", command: `sleep ${nap}; true` });
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(servers.access.stop(serverPlace(id)), 1);
    const from = Date.now();
    assert.match((await slow).said!, /stopped by the user/);
    assert.ok(Date.now() - from < 4_000);
    // It ended there too.
    await new Promise((r) => setTimeout(r, 1_200));
    assert.equal((await exec("/bin/ps", ["-axo", "command"])).stdout.split("\n").filter((l) => l === `sleep ${nap}`).length, 0);
    assert.match((await does({ do: "exec", place: "Box", command: "uptime" })).blocked!, /switched off/);
    const { past } = servers.commands.past(null, "");
    assert.ok(past.every((p) => p.by === "agent") && past.length > 20);
    assert.deepEqual([past[1]!.how, past[1]!.command, past[1]!.chat], ["Stopped", `run sleep ${nap}; true`, "Look at it"]);
    assert.ok(past.some((p) => p.how === "Refused") && past.some((p) => p.how === "You said yes" && p.code === 0));
    assert.ok(!JSON.stringify(past).includes("made-up-value"));
    servers.commands.clear();
    assert.ok(servers.commands.past(null, "").past.length > 20);
    assert.ok(readFileSync(`${file}.log`, "utf8").split("\n").every((l) => !/secrets?\b.*(yaml|json)/.test(l)));
  });
});
