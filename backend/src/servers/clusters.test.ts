import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { Kube } from "../database/kube/kube.ts";
import { tempHome } from "../test/tempHome.ts";
import { Clusters, readName } from "./clusters.ts";
import { ENDED, fakeClusters, LIVE, TOOLS } from "./test/fakeClusters.ts";
import { toYaml } from "./yaml.ts";

const tests = join(import.meta.dirname, "..");
describe("clusters", () => {
  const home = tempHome();
  const file = join(home.dir, "world.json");
  writeFileSync(file, JSON.stringify(fakeClusters()));
  const config = join(home.dir, "app/config");
  const env = { ...process.env, FAKE_KUBECTL: file };
  const clusters = new Clusters(new Kube({ program: join(tests, "database/kube/test/fakeKubectl.mjs"), env, more: config }), { config, aws: join(tests, "servers/test/fakeAws.mjs") });
  const shop = { context: LIVE, namespace: "shop" };
  const calls = () => readFileSync(`${file}.log`, "utf8").trim().split("\n").map((l) => (JSON.parse(l) as string[]).join(" "));

  it("reads account, region and profile, and adds one without touching the user's settings", async () => {
    const list = await clusters.list();
    assert.deepEqual(list.map((c) => [c.name, c.account, c.region, c.profile, c.own]), [["shop-live", "111122223333", "eu-central-1", "shop-live", false], ["data-tools", "444455556666", "us-east-1", "data-tools", false], ["old-reports", "444455556666", "us-east-1", "data-tools", false]]);
    assert.deepEqual(await clusters.profiles(), ["shop-live", "data-tools"]);
    const { context } = await clusters.add({ profile: "data-tools", region: "eu-west-1", name: "fresh" });
    assert.ok(existsSync(config) && (await clusters.list()).find((c) => c.context === context)!.own);
    await clusters.forget(context);
    assert.ok(!(await clusters.list()).some((c) => c.context === context));
    await assert.rejects(clusters.forget(LIVE), /your own Kubernetes settings/);
    await assert.rejects(clusters.add({ profile: "data-tools", region: "eu-west-1", name: "ended-x" }), /aws sso login --profile data-tools/);
    await assert.rejects(clusters.add({ profile: null, region: "eu-west-1", name: "no-x" }), /no cluster “no-x” in eu-west-1/);
    for (const bad of [{ region: "--x", name: "a" }, { region: "eu-west-1", name: "-a" }, { region: "eu-west-1", name: "a", profile: "--debug" }]) await assert.rejects(clusters.add({ profile: null, ...bad }), /not/);
    assert.deepEqual(readName("me@shop.eu-west-1.eksctl.io"), { name: "shop", account: null, region: "eu-west-1" });
  });

  it("says what to run when the sign-in ended, and the others go on", async () => {
    await assert.rejects(clusters.rows({ context: ENDED, namespace: null, kind: "pods" }), /sign-in to the cluster .* has run out/i);
    assert.equal((await clusters.rows({ ...shop, kind: "deployments" })).rows.length, 3);
  });

  it("lists every kind with its state", async () => {
    const of = async (kind: string, namespace: string | null = "shop") => (await clusters.rows({ context: LIVE, namespace, kind })).rows.map((r) => `${r.name} ${r.state}`);
    const pods = await clusters.rows({ ...shop, kind: "pods" });
    assert.ok(pods.measured);
    const web = pods.rows.find((r) => r.name === "web-6f7c-4kq2m")!;
    assert.deepEqual([web.state, web.cells, web.node, web.cpu, web.memory], ["Running", ["1/1", "0", "ip-10-0-1-11"], "ip-10-0-1-11", 42, 210 * 2 ** 20]);
    assert.equal(pods.rows.find((r) => r.name === "worker-58d9-zz1kc")!.state, "CrashLoopBackOff");
    assert.equal((await clusters.rows({ context: LIVE, namespace: null, kind: "pods" })).rows.filter((r) => r.cpu !== null).length, 7);
    assert.deepEqual(await of("deployments"), ["web Ready", "worker Partly ready", "mailer Off"]);
    assert.deepEqual(await of("statefulsets"), ["cache Ready"]);
    assert.deepEqual(await of("daemonsets", null), ["log-agent Ready"]);
    assert.deepEqual(await of("jobs"), ["nightly-report-29412 Done", "move-orders Failed"]);
    assert.deepEqual(await of("cronjobs"), ["nightly-report On"]);
    assert.deepEqual(await of("services"), ["web Inside", "worker Inside", "cache Inside", "gateway Open"]);
    assert.deepEqual(await of("ingresses"), ["shop Open"]);
    assert.deepEqual(await of("volumes"), ["data-cache-0 In use"]);
    assert.deepEqual(await of("nodes"), ["ip-10-0-1-11 Ready", "ip-10-0-2-24 Ready", "ip-10-0-3-37 Takes nothing new"]);
    assert.equal((await of("events"))[0], "worker-58d9-zz1kc.BackOff BackOff");
    assert.deepEqual((await clusters.kinds(LIVE)).kinds.map((k) => [k.name, k.namespaced]), [["certificates.cert-manager.io", true], ["ec2nodeclasses.karpenter.k8s.aws", false], ["replicasets.apps", true]].sort((a, b) => ["certificates.cert-manager.io", "ec2nodeclasses.karpenter.k8s.aws", "replicasets.apps"].indexOf(a[0] as string) - ["certificates.cert-manager.io", "ec2nodeclasses.karpenter.k8s.aws", "replicasets.apps"].indexOf(b[0] as string)));
    assert.deepEqual(await of("certificates.cert-manager.io"), ["shop-tls "]);
    await assert.rejects(of("--help"), /Choose what/);
  });

  it("never asks for the values of secrets", async () => {
    const before = calls().length;
    const secret = { ...shop, type: "secret", name: "web-keys" };
    const all = JSON.stringify([await clusters.rows({ ...shop, kind: "secrets" }), await clusters.detail(secret), await clusters.text({ ...secret, as: "yaml" }), await clusters.text({ ...secret, as: "about" })]);
    assert.match(all, /DATABASE_URL/);
    assert.doesNotMatch(all, /made-up-value/);
    assert.ok(!calls().slice(before).some((c) => /secret/.test(c) && /json|yaml/.test(c)));
    await assert.rejects(clusters.apply({ ...secret, yaml: "kind: Secret" }), /can't be changed/);
  });

  it("shows first what is not well, and what belongs together", async () => {
    const o = await clusters.overview(shop);
    assert.deepEqual(o.problems.map((r) => r.name), ["worker-58d9-zz1kc", "move-orders", "worker", "ip-10-0-3-37"]);
    assert.deepEqual(o.counts.find((c) => c.kind === "pods"), { kind: "pods", all: 7, good: 6 });
    assert.equal(o.events.length, 2);
    const d = await clusters.detail({ ...shop, type: "deployment", name: "web" });
    assert.deepEqual(d.related.map((r) => `${r.type} ${r.name}`), ["pod web-6f7c-4kq2m", "pod web-6f7c-9xw7p", "pod web-6f7c-t8hzd", "service web", "service gateway", "ingress shop"]);
    assert.deepEqual([d.replicas, d.can.includes("pause"), d.events[0]!.state], [3, true, "ScalingReplicaSet"]);
    const p = await clusters.detail({ ...shop, type: "pod", name: "worker-58d9-zz1kc" });
    assert.deepEqual([p.related[0]!.type, p.related[0]!.name, p.containers[0]!.before, p.containers[0]!.restarts, p.ports], ["deployment", "worker", true, 14, [8080]]);
    assert.deepEqual((await clusters.detail({ context: LIVE, namespace: null, type: "node", name: "ip-10-0-3-37" })).can, ["uncordon", "drain", "edit"]);
  });

  it("does what was asked, in this cluster and namespace", async () => {
    const web = { ...shop, type: "deployment", name: "web" };
    assert.equal(await clusters.act({ ...web, task: { do: "scale", replicas: 5 } }), "kubectl scale deployment/web --replicas=5 -n shop");
    assert.equal((await clusters.detail(web)).replicas, 5);
    await clusters.act({ ...web, task: { do: "pause" } });
    assert.ok((await clusters.detail(web)).can.includes("resume"));
    for (const what of ["resume", "restart", "undo"] as const) await clusters.act({ ...web, task: { do: what } });
    await clusters.act({ ...shop, type: "cronjob", name: "nightly-report", task: { do: "run" } });
    assert.ok((await clusters.rows({ ...shop, kind: "jobs" })).rows.some((r) => r.name.startsWith("nightly-report-now-")));
    await clusters.act({ ...shop, type: "pod", name: "web-6f7c-4kq2m", task: { do: "delete" } });
    await assert.rejects(clusters.detail({ ...shop, type: "pod", name: "web-6f7c-4kq2m" }), /not there any more/);
    await assert.rejects(clusters.act({ context: LIVE, namespace: null, type: "node", name: "ip-10-0-1-11", task: { do: "drain" } }), /not empty yet/);
    await clusters.act({ context: LIVE, namespace: null, type: "node", name: "ip-10-0-3-37", task: { do: "uncordon" } });
    await assert.rejects(clusters.act({ ...shop, type: "service", name: "web", task: { do: "restart" } }), /can't be done/);
    await assert.rejects(clusters.act({ ...web, name: "--all", task: { do: "delete" } }), /not a name/);
    await assert.rejects(clusters.act({ ...web, task: { do: "scale", replicas: -1 } }), /0 to 1000/);
    assert.ok(calls().every((c) => /^(--kubeconfig|config|--context)/.test(c)));
  });

  it("changes YAML only over the version it came from, and only that thing", async () => {
    const web = { ...shop, type: "deployment", name: "web" };
    const { text } = await clusters.text({ ...web, as: "yaml" });
    assert.match(text, /resourceVersion: "7"/);
    assert.doesNotMatch(text, /status:/);
    await clusters.apply({ ...web, yaml: text.replace(/replicas: \d+/, "replicas: 2") });
    assert.equal((await clusters.detail(web)).replicas, 2);
    await assert.rejects(clusters.apply({ ...web, yaml: text }), /changed it meanwhile/);
    const other = (await clusters.text({ ...shop, type: "deployment", name: "worker", as: "yaml" })).text;
    await assert.rejects(clusters.apply({ ...web, yaml: other }), /something else/);
    await assert.rejects(clusters.apply({ ...web, yaml: "a: b: c" }), /look at line 2/);
  });

  it("follows logs of one pod or all of a deployment, and opens a shell", async () => {
    const said = async (p: Parameters<Clusters["logs"]>[0]) => {
      const { running, why } = await clusters.logs(p);
      let text = "";
      running.child.stdout!.setEncoding("utf8").on("data", (d: string) => (text += d));
      if (p.previous) await running.gone;
      else while (!/Goodbye|worker-58d9-hb5vn/.test(text)) await new Promise((r) => setTimeout(r, 20));
      await running.end();
      return { text, why: why(running.said, running.child.exitCode) };
    };
    assert.match((await said({ ...shop, type: "pod", name: "worker-58d9-zz1kc", container: "worker", previous: false })).text, /^\S+Z Starting worker/);
    assert.match((await said({ ...shop, type: "deployment", name: "worker", container: null, previous: false })).text, /\[pod\/worker-58d9-/);
    assert.match((await said({ ...shop, type: "pod", name: "worker-58d9-hb5vn", container: "worker", previous: true })).why, /did not run before/);
    const line = await clusters.shell({ ...shop, pod: "cache-0", container: "cache" });
    assert.ok(line.args.includes("--tty") && line.args.includes("--namespace=shop") && line.args.includes(`--context=${LIVE}`));
  });

  it("stays quick with 2,000 pods", async () => {
    const from = Date.now();
    const r = await clusters.rows({ context: TOOLS, namespace: "batch", kind: "pods" });
    assert.deepEqual([r.rows.length, r.measured], [2_001, false]);
    assert.ok(Date.now() - from < 3_000);
  });

  it("writes YAML that reads back the same", () => {
    const text = toYaml({ a: "true", b: "x\ny\n", c: ["- x", { d: 1, e: [] }], "f g": "@at", h: "12", i: " s\nt\n", j: null, k: { l: "one\ntwo" } });
    assert.equal(text, 'a: "true"\nb: |\n  x\n  y\nc:\n- "- x"\n- d: 1\n  e: []\nf g: "@at"\nh: "12"\ni: " s\\nt\\n"\nj: null\nk:\n  l: |-\n    one\n    two');
  });
});
