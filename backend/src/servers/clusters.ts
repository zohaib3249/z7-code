import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { Cluster, ClusterDetail, ClusterKind, ClusterOverview, ClusterRow, ClusterTask, InCluster } from "../../../shared/servers.ts";
import type { Kube } from "../database/kube/kube.ts";
import type { Place, Running } from "../database/kube/kubectl.ts";
import { checkContext, checkName, checkNamespace } from "../database/kube/names.ts";
import { problemOf } from "../database/kube/problems.ts";
import { Forward } from "../database/kube/ways.ts";
import { AppError } from "../lib/errors.ts";
import { exec } from "../lib/exec.ts";
import { locked, lockProblem } from "../lib/lock.ts";
import { ASKED, canOf, containersOf, factsOf, has, HEADS, podLabels, readTop, rowOf, type Thing } from "./clusterRows.ts";
import { forReading, toYaml } from "./yaml.ts";

type Named = InCluster & { type: string; name: string };

const MOST = 5_000;
const WAIT = "--request-timeout=20s";
/** One of a kind, as rows name it, to what kubectl takes. */
const TYPE = /^[a-z][a-z0-9-]{0,60}(\.[a-z0-9.-]{1,200})?$/;
/** Belong to the whole cluster. */
const NOWHERE = new Set(["node", "nodes", "namespace", "persistentvolume", "storageclass"]);
/** The list may only have what is a list of its own here; the rest is behind "More kinds". */
const USUAL = new Set([...Object.values(ASKED), "endpoints", "endpointslices.discovery.k8s.io", "bindings", "componentstatuses", "events.events.k8s.io", "replicationcontrollers"]);

/** What the names given by AWS, eksctl and Google tell. */
export function readName(context: string): Pick<Cluster, "name" | "account" | "region"> {
  const arn = /^arn:aws[\w-]*:eks:([\w-]+):(\d{12}):cluster\/(.+)$/.exec(context);
  if (arn) return { name: arn[3]!, account: arn[2]!, region: arn[1]! };
  const eksctl = /^(?:.+@)?([^@.]+)\.([a-z]{2}(?:-[a-z]+)+-\d)\.eksctl\.io$/.exec(context);
  if (eksctl) return { name: eksctl[1]!, account: null, region: eksctl[2]! };
  const gke = /^gke_([^_]+)_([^_]+)_(.+)$/.exec(context);
  if (gke) return { name: gke[3]!, account: gke[1]!, region: gke[2]! };
  return { name: context, account: null, region: null };
}

const placeOf = ({ context, namespace }: InCluster): Place => ({ context: checkContext(context), ...(namespace === null ? {} : { namespace: checkNamespace(namespace) }) });
function thingOf(type: string, name: string): string {
  if (typeof type !== "string" || !TYPE.test(type)) throw new AppError("bad_request", "This can't be opened here. Refresh the list and choose it again.");
  // Some of Kubernetes' own have a colon: "system:node".
  return `${type}/${/^[a-z0-9][-a-z0-9.:]{0,251}$/.test(name) ? name : checkName(name)}`;
}
const SECRET = '{{.metadata.name}}{{"\\n"}}{{.metadata.creationTimestamp}}{{"\\n"}}{{.type}}{{"\\n"}}{{range $k, $v := .metadata.labels}}l {{$k}}={{$v}}{{"\\n"}}{{end}}{{range $k, $v := .data}}k {{$k}}{{"\\n"}}{{end}}';
const noRow = { labels: {}, node: null, cpu: null, memory: null };
const why = (err: unknown): string => (err as { why?: string }).why ?? "";

export class Clusters {
  private readonly kube: Kube;
  /** Clusters that were added here. The user's own settings are never written. */
  private readonly config: string;
  private readonly aws: string;

  constructor(kube: Kube, { config, aws = "aws" }: { config: string; aws?: string | undefined }) {
    this.kube = kube;
    this.config = config;
    this.aws = aws;
  }
  private get kubectl() {
    return this.kube.kubectl;
  }

  // ---------- which there are ----------

  async list(): Promise<Omit<Cluster, "agents">[]> {
    const q = '{"\\t"}';
    const [{ contexts, current }, told, own] = await Promise.all([
      this.kube.contexts(),
      // Only who signs in and with which profile, nothing that is secret.
      this.kubectl.run(["config", "view", `--output=jsonpath={range .contexts[*]}c${q}{.name}${q}{.context.user}{"\\n"}{end}{range .users[*]}u${q}{.name}${q}{.user.exec.env[?(@.name=="AWS_PROFILE")].value}${q}{.user.exec.args}{"\\n"}{end}`], null, { timeoutMs: 10_000 }).then((r) => r.stdout, () => ""),
      this.ownNames(),
    ]);
    const lines = told.split("\n").map((l) => l.split("\t"));
    const profiles = new Map(lines.filter(([k]) => k === "u").map(([, user = "", profile = "", args = ""]) => [user, /--profile(?:=|"\s*,\s*"|\s+)([^"\s\],]+)/.exec(args)?.[1] ?? (profile || null)]));
    const users = new Map(lines.filter(([k]) => k === "c").map(([, context = "", user = ""]) => [context, user]));
    return contexts.map((c) => ({ context: c.name, ...readName(c.name), profile: profiles.get(users.get(c.name) ?? "") ?? null, namespace: c.namespace, current: c.name === current, own: own.has(c.name) }));
  }
  /** Read anew each time: the current one is changed in terminals. */
  async current(): Promise<string | null> {
    return (await this.kube.contexts()).current;
  }
  private async ownNames(): Promise<Set<string>> {
    if (!existsSync(this.config)) return new Set();
    const r = await this.kubectl.run([`--kubeconfig=${this.config}`, "config", "get-contexts", "--output=name"], null, { timeoutMs: 10_000 }).catch(() => null);
    return new Set(r?.code === 0 ? r.stdout.split("\n").filter(Boolean) : []);
  }

  private async runAws(args: string[], timeoutMs = 60_000) {
    const env = await this.kubectl.environment();
    // The settings of AWS can name programs, and an agent can write there: they get no further than the agent (as with kubectl).
    const line: [string, string[]] = lockProblem("aws") === null ? locked(this.aws, args, { env, open: [dirname(this.config)] }) : [this.aws, args];
    const r = await exec(...line, { env, timeoutMs, apart: true });
    if (r.missing || /No such file or directory/.test(r.stderr) && r.code === 71) throw new AppError("conflict", "The program aws was not found on this computer. Install the AWS CLI, start Z7 Code again, then try again.");
    return r;
  }
  async profiles(): Promise<string[]> {
    const r = await this.runAws(["configure", "list-profiles"], 15_000).catch(() => null);
    return r?.code === 0 ? r.stdout.split("\n").map((l) => l.trim()).filter(Boolean) : [];
  }
  async add({ profile, region, name }: { profile: string | null; region: string; name: string }): Promise<{ context: string }> {
    if (!/^[a-z]{2}(-[a-z]+)+-\d$/.test(region)) throw new AppError("bad_request", "This is not a region of AWS. They look like eu-central-1.");
    if (!/^[0-9A-Za-z][\w-]{0,99}$/.test(name)) throw new AppError("bad_request", "This is not the name of a cluster: letters, numbers, dashes and _ only.");
    if (profile !== null && !/^[\w@+=,.][\w @+=,./-]{0,100}$/.test(profile)) throw new AppError("bad_request", "This is not the name of a profile. Check how it is written.");
    mkdirSync(dirname(this.config), { recursive: true, mode: 0o700 });
    const r = await this.runAws(["eks", "update-kubeconfig", "--name", name, "--region", region, "--kubeconfig", this.config, ...(profile === null ? [] : ["--profile", profile])]);
    if (r.code !== 0) throw new AppError("conflict", awsProblem(r.stderr, { name, region, profile }));
    const context = /arn:aws[\w-]*:eks:[^\s"']+/.exec(r.stdout)?.[0];
    if (!context) throw new AppError("conflict", "AWS did not say which cluster was added. Look at the list, and try again if it is not there.");
    return { context };
  }
  async forget(context: string): Promise<void> {
    if (!(await this.ownNames()).has(checkContext(context))) throw new AppError("bad_request", "This cluster is in your own Kubernetes settings, so it is not taken away from here.");
    await this.kubectl.run([`--kubeconfig=${this.config}`, "config", "delete-context", context], null, { open: [dirname(this.config)] });
  }

  // ---------- reading ----------

  private get<T>(args: string[], place: Place): Promise<T> {
    return this.kubectl.get<T>(args, place);
  }
  private async items(what: string, p: InCluster, ...more: string[]): Promise<Thing[]> {
    const all = p.namespace === null && what !== "nodes" ? ["--all-namespaces"] : [];
    return (await this.get<{ items: Thing[] }>([what, ...all, "--chunk-size=500", ...more], placeOf(what === "nodes" ? { ...p, namespace: null } : p))).items;
  }
  /** Not every cluster measures. */
  private async top(what: "pods" | "nodes", p: InCluster): Promise<ReturnType<typeof readTop> | null> {
    const all = what === "pods" && p.namespace === null;
    const r = await this.kubectl.run(["top", what, "--no-headers", ...(all ? ["--all-namespaces"] : [])], placeOf(what === "nodes" ? { ...p, namespace: null } : p), { timeoutMs: 10_000 }).catch(() => null);
    return r?.code === 0 ? readTop(r.stdout, all, what === "nodes" ? null : p.namespace) : null;
  }

  async rows(p: InCluster & { kind: string }): Promise<{ heads: string[]; rows: ClusterRow[]; measured: boolean; cut: boolean }> {
    const place = placeOf(p);
    const all = p.namespace === null && p.kind !== "nodes" ? ["--all-namespaces"] : [];
    const done = (heads: string[], rows: ClusterRow[], measured = false) => ({ heads, rows: rows.slice(0, MOST), measured, cut: rows.length > MOST });
    const kind = p.kind as ClusterKind;
    if (!Object.hasOwn(ASKED, kind) || kind === "configmaps" || kind === "secrets") {
      if (!TYPE.test(p.kind)) throw new AppError("bad_request", "Choose what to look at.");
      // Only the names are asked for: the values of secrets never come to this computer.
      const text = await this.kubectl.ask(["get", p.kind, ...all, "--chunk-size=500", WAIT, "--no-headers", `--output=custom-columns=A:.metadata.namespace,B:.metadata.name,C:.metadata.creationTimestamp,D:${kind === "secrets" ? ".type" : ".kind"}`], place);
      const type = kind === "configmaps" ? "configmap" : kind === "secrets" ? "secret" : p.kind;
      return done(HEADS[kind] ?? [], text.split("\n").flatMap((l): ClusterRow[] => {
        const [namespace, name, at, what = ""] = l.trim().split(/\s+/);
        return name === undefined ? [] : [{ type, name, namespace: namespace === "<none>" ? null : namespace!, state: "", tone: "quiet", cells: kind === "secrets" ? [what] : [], at: at && at !== "<none>" ? at : null, ...noRow }];
      }));
    }
    const measures = kind === "pods" || kind === "nodes" ? this.top(kind, p) : null;
    const rows = (await this.items(ASKED[kind], p)).map(rowOf);
    if (kind === "events") rows.sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
    const top = await measures;
    if (top) for (const r of rows) Object.assign(r, top.get(kind === "nodes" ? r.name : `${r.namespace}/${r.name}`));
    return done(HEADS[kind], rows, top !== null && top !== undefined);
  }

  async kinds(context: string): Promise<{ kinds: { name: string; kind: string; namespaced: boolean }[] }> {
    const text = await this.kubectl.ask(["api-resources", "--verbs=list", "--no-headers"], placeOf({ context, namespace: null }));
    const kinds = text.split("\n").flatMap((l) => {
      const w = l.trim().split(/\s+/);
      const [name = "", version = "", namespaced = "", kind = ""] = [w[0], ...w.slice(-3)];
      if (w.length < 4 || !/^(true|false)$/.test(namespaced)) return [];
      const full = version.includes("/") ? `${name}.${version.split("/")[0]}` : name;
      return USUAL.has(name) || USUAL.has(full) || !TYPE.test(full) || /metrics\.k8s\.io|authorization|authentication/.test(version) ? [] : [{ name: full, kind, namespaced: namespaced === "true" }];
    });
    return { kinds: kinds.sort((a, b) => a.kind.localeCompare(b.kind)) };
  }

  /** What needs a look, first. */
  async overview(p: InCluster): Promise<ClusterOverview> {
    const kinds: ClusterKind[] = ["pods", "deployments", "statefulsets", "daemonsets", "jobs", "volumes", "nodes"];
    const notes: string[] = [];
    const [events, ...lists] = await Promise.all([
      this.items("events", p, "--field-selector=type=Warning").catch(() => []),
      ...kinds.map((k) => this.items(ASKED[k], p).catch((err: unknown) => {
        // Often one may not see the nodes; the rest is still worth showing.
        if (why(err) !== "denied") throw err;
        notes.push(`Your user may not see the ${k} here.`);
        return null;
      })),
    ]);
    const rows = lists.map((l) => l?.map(rowOf) ?? null);
    return {
      problems: rows.flatMap((l) => l ?? []).filter((r) => r.tone === "bad" || r.tone === "ask").sort((a, b) => Number(b.tone === "bad") - Number(a.tone === "bad")).slice(0, 200),
      counts: kinds.flatMap((kind, i) => (rows[i] ? [{ kind, all: rows[i]!.length, good: rows[i]!.filter((r) => r.tone === "good" || r.tone === "quiet").length }] : [])),
      events: events!.map(rowOf).sort((a, b) => (b.at ?? "").localeCompare(a.at ?? "")).slice(0, 50),
      notes,
    };
  }

  private async thing(p: Named): Promise<Thing> {
    const thing = thingOf(p.type, p.name);
    // The values are not even asked for.
    if (/^secrets?(\.|$)/.test(p.type)) {
      const text = await this.kubectl.ask(["get", thing, WAIT, `--output=go-template=${SECRET}`], placeOf(p));
      const [name = p.name, creationTimestamp = "", type = "", ...rest] = text.split("\n");
      const of = (mark: string) => rest.filter((l) => l.startsWith(mark)).map((l) => l.slice(2));
      return { apiVersion: "v1", kind: "Secret", metadata: { name, ...(p.namespace !== null && { namespace: p.namespace }), creationTimestamp, labels: Object.fromEntries(of("l ").map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)])) }, type, data: Object.fromEntries(of("k ").map((k) => [k, "(hidden)"])) };
    }
    return this.get<Thing>([thing], placeOf(NOWHERE.has(p.type) ? { ...p, namespace: null } : p));
  }
  async detail(p: Named): Promise<ClusterDetail> {
    const t = await this.thing(p);
    const namespace = t.metadata.namespace ?? null;
    const near = { context: p.context, namespace };
    const some = (what: string, at: InCluster = near, ...more: string[]) => this.items(what, at, ...more).catch(() => [] as Thing[]);
    const isPods = t.kind === "Pod" || podLabels(t) !== null || ["CronJob", "PersistentVolumeClaim"].includes(t.kind);
    const [pods, services, ingresses, jobs, events] = await Promise.all([
      isPods ? some("pods") : t.kind === "Node" ? some("pods", { ...near, namespace: null }, `--field-selector=spec.nodeName=${checkName(p.name)}`) : [],
      isPods || t.kind === "Ingress" ? some("services") : [],
      t.kind === "Service" || t.kind === "Deployment" || t.kind === "Pod" ? some("ingresses") : [],
      t.kind === "CronJob" ? some("jobs") : [],
      t.kind === "Event" ? [] : some("events", near, `--field-selector=involvedObject.name=${t.metadata.name},involvedObject.kind=${t.kind}`),
    ]);
    const owned = (x: Thing) => x.metadata.ownerReferences?.some((o) => o.kind === t.kind && o.name === t.metadata.name) ?? false;
    const labels = podLabels(t);
    const related: Thing[] = [];
    if (t.kind === "Pod") related.push(...(await this.owner(t, near)));
    if (labels) related.push(...pods.filter((x) => has(x.metadata.labels, labels)));
    if (t.kind === "Node") related.push(...pods);
    if (t.kind === "PersistentVolumeClaim") related.push(...pods.filter((x) => x.spec?.volumes?.some((v: any) => v.persistentVolumeClaim?.claimName === t.metadata.name)));
    related.push(...jobs.filter(owned));
    const mine = t.kind === "Pod" ? t.metadata.labels : t.kind === "Service" ? undefined : t.spec?.template?.metadata?.labels;
    const leads = t.kind === "Service" ? [t] : services.filter((s) => has(mine, podLabels(s)));
    if (t.kind !== "Service") related.push(...leads);
    const goesTo = (i: Thing): string[] => [i.spec?.defaultBackend?.service?.name, ...(i.spec?.rules ?? []).flatMap((r: any) => (r.http?.paths ?? []).map((x: any) => x.backend?.service?.name))].filter(Boolean);
    if (t.kind === "Ingress") related.push(...services.filter((s) => goesTo(t).includes(s.metadata.name)));
    else related.push(...ingresses.filter((i) => goesTo(i).some((n) => leads.some((s) => s.metadata.name === n))));
    const containers = containersOf(t);
    return {
      row: rowOf(t),
      facts: factsOf(t),
      containers,
      related: related.slice(0, 500).map(rowOf),
      events: events.map(rowOf).sort((a, b) => (b.at ?? "").localeCompare(a.at ?? "")).slice(0, 50),
      can: canOf(t),
      replicas: ["Deployment", "StatefulSet"].includes(t.kind) ? (t.spec?.replicas ?? 1) : null,
      ports: t.kind === "Service" ? (t.spec?.ports ?? []).filter((x: any) => !x.protocol || x.protocol === "TCP").map((x: any) => x.port) : t.kind === "Pod" ? [...new Set(containers.flatMap((c) => c.ports))] : [],
      keys: ["Secret", "ConfigMap"].includes(t.kind) ? Object.keys({ ...t.data, ...t.binaryData }) : [],
    };
  }
  /** The set of a pod is made by a deployment, and that is what one looks for. */
  private async owner(t: Thing, near: InCluster): Promise<Thing[]> {
    const o = t.metadata.ownerReferences?.[0];
    if (!o) return [];
    const found = await this.thing({ ...near, type: o.kind.toLowerCase(), name: o.name }).catch(() => null);
    if (!found) return [];
    return found.kind === "ReplicaSet" || found.kind === "Job" ? [...(await this.owner(found, near)), ...(found.kind === "Job" ? [found] : [])] : [found];
  }

  async text(p: Named & { as: "about" | "yaml" }): Promise<{ text: string }> {
    // It counts the letters of a secret and doesn't show them.
    if (p.as === "about") return { text: await this.kubectl.ask(["describe", thingOf(p.type, p.name)], placeOf(NOWHERE.has(p.type) ? { ...p, namespace: null } : p)) };
    const t = await this.thing(p);
    return { text: `${toYaml(forReading(t, canOf(t).includes("edit")))}\n` };
  }

  // ---------- doing ----------

  /** Gives back what it was, for the history. */
  async act(p: Named & { task: ClusterTask }): Promise<string> {
    const thing = thingOf(p.type, p.name);
    const { task } = p;
    const t = await this.thing(p);
    if (!canOf(t).includes(task.do)) throw new AppError("bad_request", "This can't be done with it.");
    const args = ((): string[] => {
      switch (task.do) {
        case "restart":
          return ["rollout", "restart", thing];
        case "pause":
        case "resume":
          return ["rollout", task.do, thing];
        case "undo":
          return ["rollout", "undo", thing];
        case "scale":
          if (!Number.isInteger(task.replicas) || task.replicas < 0 || task.replicas > 1_000) throw new AppError("bad_request", "Give a number from 0 to 1000.");
          return ["scale", thing, `--replicas=${task.replicas}`];
        case "delete":
          return ["delete", thing, "--wait=false"];
        case "run":
          return ["create", "job", `--from=cronjob/${p.name}`, `${p.name.slice(0, 40)}-now-${Date.now().toString(36)}`];
        case "cordon":
        case "uncordon":
          return [task.do, p.name];
        case "drain":
          return ["drain", p.name, "--ignore-daemonsets", "--timeout=120s"];
      }
    })();
    const r = await this.kubectl.run(args, placeOf(NOWHERE.has(p.type) ? { ...p, namespace: null } : p), { timeoutMs: task.do === "drain" ? 130_000 : 30_000 });
    if (r.code !== 0) {
      if (task.do === "drain") throw new AppError("conflict", /emptyDir|local storage|unmanaged|declare no controller/i.test(r.stderr) ? "The node is not empty yet: some pods keep data only there, or nobody would start them again elsewhere. It takes nothing new now. Move those pods first, or drain it in a terminal with the options you want." : "The node is not empty yet: some pods did not end in 2 minutes. It takes nothing new now. Look at its pods, then drain it again.");
      if (task.do === "undo" && /no (rollout history|last revision)/i.test(r.stderr)) throw new AppError("conflict", "There is no version before this one.");
      throw problemOf(r.stderr, placeOf(p));
    }
    return `kubectl ${args.filter((a) => a !== "--wait=false").join(" ")}${p.namespace === null ? "" : ` -n ${p.namespace}`}`;
  }
  /** `replace` and not `apply`: it only goes over the version the text was made from. */
  async apply(p: Named & { yaml: string }): Promise<string> {
    const place = placeOf(NOWHERE.has(p.type) ? { ...p, namespace: null } : p);
    if (p.type === "secret" || p.yaml.length > 1_000_000) throw new AppError("bad_request", "This can't be changed here.");
    const send = (...more: string[]) => this.kubectl.run(["replace", "--filename=-", "--output=name", ...more], place, { input: p.yaml });
    const tried = await send("--dry-run=server");
    if (tried.code !== 0) throw applyProblem(tried.stderr, place);
    // Nothing else may be changed than what the user was asked about.
    const names = tried.stdout.trim().split("\n");
    if (names.length !== 1 || names[0]!.split("/")[1] !== p.name || names[0]!.split("/")[0]!.split(".")[0] !== p.type.split(".")[0]) throw new AppError("bad_request", `This text is about something else than ${p.name}. Its kind and name can't be changed here.`);
    const r = await send();
    if (r.code !== 0) throw applyProblem(r.stderr, place);
    return `Changed the YAML of ${p.type} ${p.name}${p.namespace === null ? "" : ` in ${p.namespace}`}`;
  }

  // ---------- what stays open ----------

  async logs(p: Named & { container: string | null; previous: boolean }): Promise<{ running: Running; why: (said: string, code: number | null) => string }> {
    const place = placeOf(p);
    let of = [p.name];
    let single = p.type === "pod";
    if (!single) {
      const labels = podLabels(await this.thing(p));
      if (labels === null) throw new AppError("conflict", "It is not clear which pods belong to it. Open the log of one of its pods.");
      of = [`--selector=${Object.entries(labels).map(([k, v]) => `${k}=${v}`).join(",")}`, "--max-log-requests=30"];
    } else checkName(p.name);
    const running = await this.kubectl.start(["logs", ...of, ...(p.container === null ? ["--all-containers"] : [`--container=${checkName(p.container)}`]), ...(single && p.container !== null ? [] : ["--prefix"]), p.previous ? "--previous" : "--follow", "--tail=2000", "--timestamps"], place);
    return { running, why: (said, code) => (running.missing ? running.problem(place).message : /maximum allowed concurrency|max-log-requests/i.test(said) ? "It has more than 30 pods, and that is too many at once. Open the log of one of them." : /previous terminated container/i.test(said) ? "It did not run before, so there is no earlier log." : /waiting to start|ContainerCreating|PodInitializing|image can't be pulled|ImagePull/i.test(said) ? "It has not started yet, so there is no log." : code === 0 || code === null || said.trim() === "" ? "" : running.problem(place).message) };
  }
  async shell(p: InCluster & { pod: string; container: string | null }): ReturnType<Kube["kubectl"]["line"]> {
    return this.kubectl.line(["exec", checkName(p.pod), "--stdin", "--tty", ...(p.container === null ? [] : [`--container=${checkName(p.container)}`]), "--", "sh", "-c", "command -v bash >/dev/null 2>&1 && exec bash; exec sh"], placeOf(p));
  }
  async forward(p: Named & { port: number }, onLost: () => void): Promise<Forward> {
    if (!Number.isInteger(p.port) || p.port < 1 || p.port > 65_535) throw new AppError("bad_request", "This port can't be opened.");
    const place = placeOf(p);
    const forward = new Forward(this.kubectl, place, async () => {
      if (p.type === "pod") return { pod: checkName(p.name), port: p.port };
      const s = await this.thing(p);
      const labels = podLabels(s);
      const at = s.spec?.ports?.find((x: any) => x.port === p.port);
      const pod = (await this.items("pods", p)).find((x) => has(x.metadata.labels, labels) && rowOf(x).tone === "good");
      if (!at || !pod) throw new AppError("conflict", "No pod behind it is ready now. Try again when one runs.");
      // It may be named in the pod: "http".
      const port = typeof at.targetPort === "string" ? pod.spec.containers.flatMap((c: any) => c.ports ?? []).find((x: any) => x.name === at.targetPort)?.containerPort : (at.targetPort ?? at.port);
      return { pod: pod.metadata.name, port };
    }, onLost);
    await forward.start();
    return forward;
  }
}

function applyProblem(said: string, place: Place): AppError {
  if (/object has been modified|conflict/i.test(said)) return new AppError("conflict", "Somebody changed it meanwhile, so nothing was saved. Open it again to see how it is now.");
  if (/error parsing|error converting|did not find expected|mapping values|could not find expected/i.test(said)) return new AppError("bad_request", `This is no YAML that can be read${/line (\d+)/.exec(said) ? `: look at line ${/line (\d+)/.exec(said)![1]}` : ""}. Nothing was saved.`);
  const field = /(?:The \w+ "[^"]*" is invalid: |spec\.)([^\n]{3,300})/.exec(said)?.[0];
  if (/is invalid|immutable|unknown field|strict decoding|Forbidden: /i.test(said)) return new AppError("bad_request", `The cluster does not take this, so nothing was saved. ${field ? `It says: ${field.slice(0, 300)}` : "A name or value in it is not right."}`);
  return problemOf(said, place);
}
function awsProblem(said: string, { name, region, profile }: { name: string; region: string; profile: string | null }): string {
  const again = `aws sso login${profile === null ? "" : ` --profile ${profile}`}`;
  if (/profile .*could not be found|config profile/i.test(said)) return `There is no AWS profile “${profile}” on this computer. Choose another one, or make it first with “aws configure sso” in a terminal.`;
  if (/expired|sso session|token|unable to locate credentials|InvalidClientTokenId/i.test(said)) return `Your sign-in to AWS has ended. Run “${again}” in a terminal, then press this again.`;
  if (/ResourceNotFound|No cluster found/i.test(said)) return `There is no cluster “${name}” in ${region} for this profile. Check the name and the region.`;
  if (/AccessDenied|not authorized/i.test(said)) return "This profile may not look at the cluster. Ask who runs the account for the right “eks:DescribeCluster”.";
  if (/could not connect|endpoint|timed out/i.test(said)) return "AWS can't be reached. Check the internet connection, then try again.";
  return "AWS refused this. Try “aws eks update-kubeconfig” in a terminal to see why.";
}
