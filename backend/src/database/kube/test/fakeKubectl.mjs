#!/usr/bin/env node
// Stands in for kubectl. What the "cluster" holds is in the JSON file named by FAKE_KUBECTL:
// { contexts: [{ name, cluster, namespace? }], current?, namespaces: [], pods|services|deployments|statefulsets: [...as Kubernetes writes them],
//   secrets|configmaps: { name: { key: value } }, bin: "folder with the programs of every container",
//   env: { container: { NAME: value } }, forward: { pod: { port: portHere } }, signIn?: "what `config view` answers", fail: { "get secret": "text for stderr", … }, slow?: { "get pods": ms } }
// Every call is added to `<that file>.log`; what is started "in a pod" to `<that file>.pids`.
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { connect, createServer } from "node:net";

const file = process.env.FAKE_KUBECTL;
const all = process.argv.slice(2);
appendFileSync(`${file}.log`, `${JSON.stringify(all)}\n`);
const read = () => JSON.parse(readFileSync(file, "utf8"));
const world = read();
const fail = (text, code = 1) => {
  process.stderr.write(`${text}\n`);
  process.exit(code);
};
const options = {};
const words = [];
let command = [];
for (const [i, a] of all.entries()) {
  if (a === "--") {
    command = all.slice(i + 1);
    break;
  }
  const m = /^--([\w-]+)(?:=([^]*))?$/.exec(a);
  if (m) options[m[1]] = m[2] ?? true;
  else words.push(a);
}

const [verb, ...rest] = words;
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
  process.stdout.write(world.signIn ?? "");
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
} else if (verb === "get") {
  const many = (world[rest[0]] ?? world[`${rest[0]}s`] ?? []).filter((x) => x.metadata.namespace === undefined || x.metadata.namespace === options.namespace);
  if (rest[1] === undefined) console.log(JSON.stringify({ kind: "List", items: many }));
  else console.log(JSON.stringify(many.find((x) => x.metadata.name === rest[1]) ?? fail(`Error from server (NotFound): ${rest[0]}s "${rest[1]}" not found`)));
} else if (verb === "exec") {
  const pod = world.pods.find((p) => p.metadata.name === rest[0]);
  if (!pod) fail(`Error from server (NotFound): pods "${rest[0]}" not found`);
  const bin = world.bins?.[options.container] ?? world.bin;
  const env = { PATH: bin, ...world.env?.[options.container] };
  // The folders of a container are not those of this computer: "/usr/bin" is "root/usr/bin" next to its programs.
  command = command.map((a) => a.replace(/(?<![\w/*])\/(?:usr|opt|app|venv|nodejs|proc|root|home)(?=\/)/g, `${bin}/root$&`));
  // In a group of its own: ending kubectl does not end what runs in the pod, only its input closes.
  const child = spawn(command[0], command.slice(1), { env, cwd: bin, stdio: [options.stdin ? "pipe" : "ignore", "pipe", "pipe"], detached: true });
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
