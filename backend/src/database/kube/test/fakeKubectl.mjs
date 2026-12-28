#!/usr/bin/env node
// Stands in for kubectl. What the "cluster" holds is in the JSON file named by FAKE_KUBECTL:
// { contexts: [{ name, cluster, namespace? }], current?, namespaces: [], pods|services|deployments|statefulsets: [...as Kubernetes writes them],
//   secrets|configmaps: { name: { key: value } }, bin: "folder with the programs of every container",
//   env: { container: { NAME: value } }, forward: { pod: { port: portHere } }, signIn?: "what `config view` answers", fail: { "get secret": "text for stderr", … }, slow?: { "get pods": ms } }
// For the page Servers also: nodes, events, daemonsets, jobs, cronjobs, ingresses, persistentvolumeclaims, more kinds under `custom`
//   ({ "certificates.cert-manager.io": { kind, namespaced, items } }), top: { pods|nodes: { name: "12m 30Mi" } }, logs: { pod: "text" }, `profile` and `ended` (its sign-in) of a context,
//   `worlds: { context: { …what is different there } }`. What is changed is written back into the file.
// Every call is added to `<that file>.log`; what is started "in a pod" to `<that file>.pids`.
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";

const file = process.env.FAKE_KUBECTL;
const all = process.argv.slice(2);
appendFileSync(`${file}.log`, `${JSON.stringify(all)}\n`);
const read = () => JSON.parse(readFileSync(file, "utf8"));
const whole = read();
const fail = (text, code = 1) => {
  process.stderr.write(`${text}\n`);
  process.exit(code);
};
const options = {};
const words = [];
let command = [];
const SHORT = { "-n": "namespace", "-l": "selector", "-o": "output", "-f": "filename", "-c": "container", "--namespace": "namespace", "--selector": "selector", "--output": "output" };
for (let i = 0; i < all.length; i++) {
  const a = all[i];
  if (SHORT[a]) {
    options[SHORT[a]] = all[++i];
    continue;
  }
  if (a === "-A") {
    options["all-namespaces"] = true;
    continue;
  }
  if (a === "--") {
    command = all.slice(i + 1);
    break;
  }
  const m = /^--([\w-]+)(?:=([^]*))?$/.exec(a);
  if (m) options[m[1]] = m[2] ?? true;
  else words.push(a);
}

const own = whole.worlds?.[options.context];
const world = own ? { ...whole, ...own } : whole;
/** Changes what this cluster holds. */
const change = (edit) => {
  const now = read();
  edit(now.worlds?.[options.context] ?? now);
  writeFileSync(`${file}.new`, JSON.stringify(now, null, 2));
  renameSync(`${file}.new`, file);
};
const ONES = { pod: "pods", po: "pods", deployment: "deployments", deploy: "deployments", statefulset: "statefulsets", daemonset: "daemonsets", replicaset: "replicasets", job: "jobs", cronjob: "cronjobs", service: "services", svc: "services", ingress: "ingresses", configmap: "configmaps", cm: "configmaps", secret: "secrets", persistentvolumeclaim: "persistentvolumeclaims", pvc: "persistentvolumeclaims", node: "nodes", no: "nodes", event: "events", namespace: "namespaces", ns: "namespaces" };
const KINDS = { pods: "Pod", deployments: "Deployment", statefulsets: "StatefulSet", daemonsets: "DaemonSet", replicasets: "ReplicaSet", jobs: "Job", cronjobs: "CronJob", services: "Service", ingresses: "Ingress", configmaps: "ConfigMap", secrets: "Secret", persistentvolumeclaims: "PersistentVolumeClaim", nodes: "Node", events: "Event" };
const namespace = options.n ?? options.namespace ?? world.contexts.find((c) => c.name === options.context)?.namespace ?? "default";
const inHere = (x) => options["all-namespaces"] || x.metadata.namespace === undefined || x.metadata.namespace === namespace;
const plural = (t) => ONES[t] ?? t;
const itemsOf = (type, w = world) => {
  if (type === "secrets" || type === "configmaps") return Object.entries(w[type] ?? {}).map(([name, data]) => ({ apiVersion: "v1", metadata: { name, namespace: w.contexts?.[0]?.namespace ?? "shop", creationTimestamp: "2026-11-02T08:00:00Z" }, ...(type === "secrets" ? { type: "Opaque" } : {}), data }));
  return w.custom?.[type]?.items ?? w[type] ?? [];
};
const withKind = (type, x) => ({ apiVersion: "v1", kind: KINDS[type] ?? world.custom?.[type]?.kind ?? type, ...x });
const picked = (type) => {
  const labels = (options.selector ?? "").split(",").filter(Boolean).map((l) => l.split("="));
  const fields = (options["field-selector"] ?? "").split(",").filter(Boolean).map((f) => f.split("="));
  return itemsOf(type).filter((x) => inHere(x) && labels.every(([k, v]) => x.metadata.labels?.[k] === v) && fields.every(([k, v]) => k.split(".").reduce((o, n) => o?.[n], withKind(type, x)) === v));
};
/** "deployment/api" or "deployment" "api" */
const named = (words) => {
  const [type, name] = words[0]?.includes("/") ? words[0].split("/") : words;
  const x = itemsOf(plural(type)).find((x) => x.metadata.name === name && inHere(x));
  if (!x) fail(`Error from server (NotFound): ${plural(type)} "${name}" not found`);
  return { type: plural(type), name, x: withKind(plural(type), x) };
};
const [verb, ...rest] = words;
if (verb !== "config" && whole.contexts.find((c) => c.name === options.context)?.ended) fail("Error when retrieving token from sso: Token has expired and refresh failed\nUnable to connect to the server: getting credentials: exec: executable aws failed with exit code 255");
const about = verb === "get" ? `get ${rest[0]}` : verb;
const failing = world.fail?.[`${about} in ${options.namespace}`] ?? world.fail?.[about];
if (verb !== "config" && !world.contexts.some((c) => c.name === options.context)) fail(`error: context "${options.context}" does not exist`);
await new Promise((r) => setTimeout(r, world.slow?.[about] ?? 0));
if (failing) fail(failing);

const template = (data) => {
  const t = options.output.slice("go-template=".length);
  const keys = [...t.matchAll(/eq \$k "([^"]*)"/g)].map((m) => m[1]);
  const names = Object.keys(data).sort();
  // Like Go's `urlquery`.
  const quoted = (v) => encodeURIComponent(v).replaceAll("%20", "+").replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return keys.length === 0 ? names.map((n) => `${n}\n`).join("") : names.filter((n) => keys.includes(n)).map((n) => `${n}=${quoted(data[n])}\n`).join("");
};

if (verb === "config" && rest[0] === "view") {
  const users = whole.contexts.map((c) => `c\t${c.name}\tuser-of-${c.cluster}\n`).join("") + whole.contexts.map((c) => `u\tuser-of-${c.cluster}\t${c.profile ?? ""}\t\n`).join("");
  const minified = whole.contexts.find((c) => c.name === options.context)?.profile;
  process.stdout.write(options.output?.includes("range .contexts") ? users : (world.signIn ?? (minified ? `aws\n${minified}\n` : "")));
} else if (verb === "config" && rest[0] === "get-contexts" && options.output === "name") {
  console.log(readFileSync(options.kubeconfig, "utf8").trim());
} else if (verb === "config" && rest[0] === "delete-context") {
  writeFileSync(options.kubeconfig, readFileSync(options.kubeconfig, "utf8").split("\n").filter((l) => l !== rest[1]).join("\n"));
  const now = read();
  writeFileSync(file, JSON.stringify({ ...now, contexts: now.contexts.filter((c) => c.name !== rest[1]) }, null, 2));
} else if (verb === "config") {
  const rows = [["CURRENT", "NAME", "CLUSTER", "AUTHINFO", "NAMESPACE"], ...world.contexts.map((c) => [c.name === world.current ? "*" : "", c.name, c.cluster, `user-of-${c.cluster}`, c.namespace ?? ""])];
  const wide = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)) + 3);
  console.log(rows.map((r) => r.map((v, i) => (i === r.length - 1 ? v : v.padEnd(wide[i]))).join("")).join("\n"));
} else if (about === "get namespaces") {
  console.log(world.namespaces.map((n) => `namespace/${n}`).join("\n"));
} else if (about === "get secret" || about === "get configmap") {
  const found = world[`${rest[0]}s`]?.[rest[1]];
  if (!found) fail(`Error from server (NotFound): ${rest[0]}s "${rest[1]}" not found`);
  process.stdout.write(template(rest[0] === "secret" ? Object.fromEntries(Object.entries(found).map(([k, v]) => [k, Buffer.from(v).toString("base64")])) : found));
} else if (verb === "get" && String(options.output).startsWith("custom-columns=")) {
  const type = plural(rest[0]);
  if (!KINDS[type] && !world.custom?.[type]) fail(`error: the server doesn't have a resource type "${rest[0]}"`);
  const columns = options.output.slice("custom-columns=".length).split(",").map((c) => c.slice(c.indexOf(":") + 1));
  console.log(picked(type).map((x) => columns.map((c) => c.split(".").slice(1).reduce((o, n) => o?.[n], withKind(type, x)) ?? "<none>").join("   ")).join("\n"));
} else if (verb === "get" && String(options.output).startsWith("go-template=")) {
  const { x } = named(rest);
  process.stdout.write([x.metadata.name, x.metadata.creationTimestamp, x.type ?? "", ...Object.entries(x.metadata.labels ?? {}).map(([k, v]) => `l ${k}=${v}`), ...Object.keys(x.data ?? {}).map((k) => `k ${k}`), ""].join("\n"));
} else if (verb === "get" && rest[0].includes("/")) {
  console.log(JSON.stringify(named(rest).x));
} else if (verb === "get" && options.output !== "json") {
  const type = plural(rest[0].split("/")[0]);
  console.log(["NAME", ...(rest[1] ? [named(rest).x] : picked(type)).map((x) => x.metadata.name)].join("\n"));
} else if (verb === "api-resources") {
  const rows = [...Object.entries(KINDS).map(([n, k]) => [n, /deploy|sets/.test(n) ? "apps/v1" : "v1", n !== "nodes", k]), ...Object.entries(world.custom ?? {}).map(([n, c]) => [n.split(".")[0], `${n.split(".").slice(1).join(".")}/v1`, c.namespaced, c.kind])];
  console.log(rows.map((r) => r.join("   ")).join("\n"));
} else if (verb === "top") {
  const top = world.top?.[rest[0]];
  if (!top) fail("error: Metrics API not available");
  const rows = rest[0] === "nodes" ? Object.entries(top) : picked("pods").map((p) => [options["all-namespaces"] ? `${p.metadata.namespace}   ${p.metadata.name}` : p.metadata.name, top[p.metadata.name]]).filter(([, v]) => v);
  console.log(rows.map((r) => r.join("   ")).join("\n"));
} else if (verb === "describe") {
  const { type, x } = named(rest);
  console.log(`Name:         ${x.metadata.name}\nNamespace:    ${x.metadata.namespace ?? ""}\nLabels:       ${Object.entries(x.metadata.labels ?? {}).map((l) => l.join("=")).join(" ")}\nKind:         ${KINDS[type] ?? type}`);
} else if (verb === "logs") {
  const pods = options.selector ? picked("pods") : rest[0].includes("/") && !rest[0].startsWith("pod/") ? picked("pods").filter((p) => Object.entries(named(rest).x.spec.selector.matchLabels).every(([k, v]) => p.metadata.labels[k] === v)) : [named(["pod", rest[0].replace("pod/", "")]).x];
  if (options.previous && !pods.some((p) => p.status?.containerStatuses?.some((c) => c.lastState?.terminated))) fail(`Error from server (BadRequest): previous terminated container "x" in pod "${rest[0]}" not found`);
  const line = (p, text, i) => `${options.prefix ? `[pod/${p.metadata.name}/${p.spec.containers[0].name}] ` : ""}${options.timestamps ? new Date(Date.now() - 60_000 + i).toISOString().replace("Z", "000000Z") + " " : ""}${text}`;
  for (const p of pods) (world.logs?.[p.metadata.name] ?? "started\n").trimEnd().split("\n").forEach((t, i) => console.log(line(p, t, i * 1_000)));
  if (options.follow) {
    let n = 0;
    setInterval(() => pods.length && console.log(line(pods[n % pods.length], `GET /health 200 ${++n}ms`, 60_000)), world.logEvery ?? 1_500);
  }
} else if (["rollout", "scale", "delete", "cordon", "uncordon", "drain"].includes(verb)) {
  const node = /cordon|drain/.test(verb);
  const { type, name, x } = named(node ? ["node", rest[0]] : verb === "rollout" ? rest.slice(1) : rest);
  if (verb === "rollout" && rest[0] === "undo" && !(x.metadata.annotations?.["deployment.kubernetes.io/revision"] > 1)) fail("error: no rollout history found");
  if (verb === "drain" && world.stays?.includes(name)) fail(`error: unable to drain node "${name}" due to error: cannot delete Pods with local storage (use --delete-emptydir-data to override): shop/cache-0`);
  change((w) => {
    const y = itemsOf(type, w).find((i) => i.metadata.name === name && inHere(i));
    if (verb === "delete") w[type] = w[type].filter((i) => i !== y);
    else if (verb === "scale") Object.assign(y.spec, { replicas: Number(options.replicas) }) && (y.status = { ...y.status, readyReplicas: Number(options.replicas), updatedReplicas: Number(options.replicas) });
    else if (node) y.spec = { ...y.spec, unschedulable: verb !== "uncordon" };
    else if (rest[0] === "pause" || rest[0] === "resume") y.spec.paused = rest[0] === "pause";
    else y.metadata.annotations = { ...y.metadata.annotations, "z7.test/last": rest[0] };
  });
  console.log(`${ONES[type] ?? type}/${name} ${verb}`);
} else if (verb === "create" && rest[0] === "job") {
  const { x } = named(options.from.split("/"));
  change((w) => (w.jobs ??= []).push({ metadata: { name: rest[1], namespace, creationTimestamp: new Date().toISOString(), ownerReferences: [{ kind: "CronJob", name: x.metadata.name }] }, spec: { completions: 1, ...x.spec.jobTemplate?.spec }, status: { active: 1 } }));
  console.log(`job.batch/${rest[1]} created`);
} else if (verb === "replace" || verb === "apply") {
  // Only the few lines it needs are read out of the YAML.
  let text = "";
  for await (const d of process.stdin) text += d;
  const of = (key) => new RegExp(`^ *${key}: "?([^"\\n]+)"?$`, "m").exec(text)?.[1];
  if (!of("kind")) fail("error: error parsing STDIN: error converting YAML to JSON: yaml: line 2: mapping values are not allowed in this context");
  const type = plural(of("kind").toLowerCase());
  const { x } = named([type, of("name")]);
  if (of("resourceVersion") && x.metadata.resourceVersion !== of("resourceVersion")) fail(`Error from server (Conflict): error when replacing "STDIN": Operation cannot be fulfilled on ${type} "${of("name")}": the object has been modified; please apply your changes to the latest version and try again`);
  if (options["dry-run"] !== "server") change((w) => {
    const y = itemsOf(type, w).find((i) => i.metadata.name === of("name"));
    if (of("replicas")) y.spec.replicas = Number(of("replicas"));
    y.metadata.resourceVersion = String(Number(y.metadata.resourceVersion ?? 1) + 1);
  });
  console.log(options.output === "name" ? `${of("kind").toLowerCase()}${/deploy|set/i.test(type) ? ".apps" : ""}/${of("name")}` : `${type}/${of("name")} configured`);
} else if (verb === "get") {
  const many = (world[rest[0]] ?? world[`${rest[0]}s`] ?? []).filter((x) => x.metadata.namespace === undefined || x.metadata.namespace === options.namespace);
  if (rest[1] === undefined) console.log(JSON.stringify({ kind: "List", items: picked(plural(rest[0])).map((x) => withKind(plural(rest[0]), x)) }));
  else console.log(JSON.stringify(many.find((x) => x.metadata.name === rest[1]) ?? fail(`Error from server (NotFound): ${rest[0]}s "${rest[1]}" not found`)));
} else if (verb === "exec") {
  const pod = world.pods.find((p) => p.metadata.name === rest[0]);
  if (!pod) fail(`Error from server (NotFound): pods "${rest[0]}" not found`);
  const bin = world.bins?.[options.container] ?? world.bin;
  const env = { PATH: bin, ...world.env?.[options.container] };
  // The folders of a container are not those of this computer: "/usr/bin" is "root/usr/bin" next to its programs.
  command = command.map((a) => a.replace(/(?<![\w/*])\/(?:usr|opt|app|venv|nodejs|proc|root|home)(?=\/)/g, `${bin}/root$&`));
  // In a group of its own: ending kubectl does not end what runs in the pod, only its input closes.
  const child = spawn(command[0], command.slice(1), { env, cwd: bin, stdio: options.tty ? "inherit" : [options.stdin ? "pipe" : "ignore", "pipe", "pipe"], detached: !options.tty });
  if (options.tty) await new Promise((r) => child.on("exit", (code) => (process.exit(code ?? 1), r)));
  child.on("error", () => fail(`error: Internal error occurred: Internal error occurred: error executing command in container: failed to exec in container: OCI runtime exec failed: exec failed: unable to start container process: exec: "${command[0]}": executable file not found in $PATH: unknown`, 126));
  if (child.pid) appendFileSync(`${file}.pids`, `${child.pid}\n`);
  if (options.stdin) process.stdin.pipe(child.stdin).on("error", () => {});
  // A port that something in the "pod" listens on can be forwarded.
  child.stdout.on("data", (d) => /z7:port (\d+)/.test(d) && appendFileSync(`${file}.ports`, `${pod.metadata.name} ${/z7:port (\d+)/.exec(d)[1]}\n`));
  child.stdout.pipe(process.stdout);
  child.stderr.pipe(process.stderr);
  process.stdout.on("error", () => process.exit(1));
  child.on("close", (code) => {
    if (code) process.stderr.write(`command terminated with exit code ${code}\n`);
    process.exitCode = code ?? 1;
    // Its own input may still be open.
    process.stdin.destroy();
  });
} else if (verb === "port-forward") {
  const pod = rest[0].replace(/^pod\//, "");
  const port = Number(rest[1].slice(1));
  const there = () => read().pods.some((p) => p.metadata.name === pod && (p.metadata.namespace === undefined || p.metadata.namespace === options.namespace));
  if (!there()) fail(`Error from server (NotFound): pods "${pod}" not found`);
  const server = createServer((c) => {
    c.on("error", () => {});
    console.log(`Handling connection for ${server.address().port}`);
    const opened = existsSync(`${file}.ports`) && readFileSync(`${file}.ports`, "utf8").split("\n").includes(`${pod} ${port}`);
    const up = connect(read().forward?.[pod]?.[port] ?? (opened ? port : 1), "127.0.0.1");
    up.on("error", () => {
      process.stderr.write(`E1224 10:00:00.000000   1234 portforward.go:424] "Unhandled Error" err="an error occurred forwarding ${server.address().port} -> ${port}: error forwarding port ${port} to pod abc, uid : failed to execute portforward in network namespace \\"/var/run/netns/cni-1\\": failed to connect to localhost:${port} inside namespace \\"abc\\", IPv4: dial tcp4 127.0.0.1:${port}: connect: connection refused"\n`);
      c.destroy();
    });
    c.pipe(up).pipe(c);
    c.on("close", () => up.destroy());
  });
  server.listen(0, options.address, () => console.log(`Forwarding from 127.0.0.1:${server.address().port} -> ${port}`));
  setInterval(() => there() || fail("error: lost connection to pod"), 50);
} else fail(`fake kubectl does not know: ${all.join(" ")}`);
