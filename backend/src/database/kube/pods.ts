import { isIP } from "node:net";
import type { DbWay, KubeTarget } from "../../../../shared/database.ts";
import type { Kubectl, Place } from "./kubectl.ts";
import { KubeError } from "./problems.ts";

export type KubeWay = Extract<DbWay, { by: "kube" }>;
export type TargetName = KubeWay["target"];

type Labels = Record<string, string>;
interface Selector { matchLabels?: Labels; matchExpressions?: { key: string; operator: string; values?: string[] }[] }
interface Meta { name: string; labels?: Labels; annotations?: Labels; creationTimestamp?: string; deletionTimestamp?: string }
export interface EnvEntry { name: string; value?: string; valueFrom?: { secretKeyRef?: { name: string; key: string }; configMapKeyRef?: { name: string; key: string } } }
export interface EnvSource { prefix?: string; secretRef?: { name: string }; configMapRef?: { name: string } }
export interface Container { name: string; image?: string; ports?: { name?: string; containerPort: number; protocol?: string }[]; env?: EnvEntry[]; envFrom?: EnvSource[] }
interface PodSpec { containers: Container[] }
export interface Pod { metadata: Meta; spec: PodSpec; status?: { phase?: string; conditions?: { type: string; status: string }[] } }
interface Workload { metadata: Meta; spec: { selector: Selector; template: { spec: PodSpec } } }
interface Service { metadata: Meta; spec: { type?: string; selector?: Labels; externalName?: string; ports?: { port: number; targetPort?: number | string; protocol?: string }[] } }
interface List<T> { items: T[] }

const isReady = (p: Pod) => p.status?.phase === "Running" && p.metadata.deletionTimestamp === undefined && p.status.conditions?.some((c) => c.type === "Ready" && c.status === "True") === true;
const isOver = (p: Pod) => p.status?.phase === "Succeeded" || p.status?.phase === "Failed";
const newestFirst = (a: Pod, b: Pod) => (b.metadata.creationTimestamp ?? "").localeCompare(a.metadata.creationTimestamp ?? "");
const tcp = (p: { protocol?: string }) => p.protocol === undefined || p.protocol === "TCP";

export function fits({ matchLabels = {}, matchExpressions = [] }: Selector, labels: Labels = {}): boolean {
  if (Object.keys(matchLabels).length + matchExpressions.length === 0) return false;
  return (
    Object.entries(matchLabels).every(([k, v]) => labels[k] === v) &&
    matchExpressions.every(({ key, operator, values = [] }) => {
      const has = Object.hasOwn(labels, key);
      if (operator === "In") return has && values.includes(labels[key]!);
      if (operator === "NotIn") return !has || !values.includes(labels[key]!);
      if (operator === "Exists") return has;
      return operator === "DoesNotExist" && !has;
    })
  );
}

const portsOf = (spec: PodSpec) => [...new Set(spec.containers.flatMap((c) => (c.ports ?? []).filter(tcp).map((p) => p.containerPort)))];
const namesOf = (spec: PodSpec) => spec.containers.map((c) => c.name);

/** Everything in a namespace a connection can go through, pods of one workload as one entry. */
export async function listTargets(kubectl: Kubectl, place: Place, signal?: AbortSignal): Promise<KubeTarget[]> {
  const all = await Promise.allSettled([
    kubectl.get<List<Pod>>(["pods"], place, signal),
    kubectl.get<List<Service>>(["services"], place, signal),
    kubectl.get<List<Workload>>(["deployments"], place, signal),
    kubectl.get<List<Workload>>(["statefulsets"], place, signal),
  ]);
  // Somebody may be allowed to see pods and nothing else, which is enough. Any other trouble is the same for all four.
  for (const [i, r] of all.entries()) if (r.status === "rejected" && (i === 0 || !(r.reason instanceof KubeError && r.reason.why === "denied"))) throw r.reason;
  const [pods, services, deployments, sets] = all.map((r) => (r.status === "fulfilled" ? r.value.items : [])) as [Pod[], Service[], Workload[], Workload[]];
  const running = pods.filter((p) => !isOver(p));
  const ofWorkload = (kind: "deployment" | "statefulset") => (w: Workload): KubeTarget => ({ kind, name: w.metadata.name, containers: namesOf(w.spec.template.spec), ports: portsOf(w.spec.template.spec), ready: running.some((p) => isReady(p) && fits(w.spec.selector, p.metadata.labels)) });
  const alone = running.filter((p) => ![...deployments, ...sets].some((w) => fits(w.spec.selector, p.metadata.labels)));
  return [
    ...deployments.map(ofWorkload("deployment")),
    ...sets.map(ofWorkload("statefulset")),
    // Without a selector there is no pod behind it, so nothing to go through.
    ...services.filter((s) => Object.keys(s.spec.selector ?? {}).length > 0).map((s): KubeTarget => {
      const behind = running.filter((p) => fits({ matchLabels: s.spec.selector }, p.metadata.labels));
      return { kind: "service", name: s.metadata.name, containers: [...new Set(behind.flatMap((p) => namesOf(p.spec)))], ports: (s.spec.ports ?? []).filter(tcp).map((p) => p.port), ready: behind.some(isReady) };
    }),
    ...alone.map((p): KubeTarget => ({ kind: "pod", name: p.metadata.name, containers: namesOf(p.spec), ports: portsOf(p.spec), ready: isReady(p) })),
  ];
}

export interface Found {
  /** A ready one, the newest. Null = none is ready. */
  pod: Pod | null;
  /** All that are ready, the newest first. */
  ready: Pod[];
  /** What its containers are set up with, also when none is ready. */
  spec: PodSpec;
  main: string | undefined;
  service: Service | null;
}

/** Looks for the pod anew each time: it gets another name with each deploy. */
export async function findPod(kubectl: Kubectl, place: Place, { kind, name }: TargetName, signal?: AbortSignal): Promise<Found> {
  const gone = new KubeError("gone", `"${name}" is not in the namespace "${place.namespace}" of "${place.context}" any more. Choose the pod or service again in this connection.`);
  const one = async <T>(what: string) => {
    try {
      return await kubectl.get<T>([what, name], place, signal);
    } catch (err) {
      throw err instanceof KubeError && err.why === "gone" ? gone : err;
    }
  };
  if (kind === "pod") {
    const pod = await one<Pod>("pod");
    return { pod: isReady(pod) ? pod : null, ready: isReady(pod) ? [pod] : [], spec: pod.spec, main: mainOf(pod), service: null };
  }
  // At once: each call takes a second or more.
  const listed = kubectl.get<List<Pod>>(["pods"], place, signal);
  listed.catch(() => {});
  const service = kind === "service" ? await one<Service>("service") : null;
  const workload = service === null ? await one<Workload>(kind) : null;
  const selector: Selector = workload?.spec.selector ?? { matchLabels: service!.spec.selector ?? {} };
  const pods = (await listed).items.filter((p) => fits(selector, p.metadata.labels) && !isOver(p)).sort(newestFirst);
  const ready = pods.filter(isReady);
  const pod = ready[0] ?? null;
  const spec = (pod ?? pods[0])?.spec ?? workload?.spec.template.spec;
  if (pods.length === 0) throw new KubeError("asleep", `Nothing runs behind "${name}" right now: it has no pods. Start it, or choose another one in this connection.`);
  return { pod, ready, spec: spec!, main: pod === null ? undefined : mainOf(pod), service };
}

export const notReady = (name: string) => new KubeError("asleep", `No pod of "${name}" is ready right now. Wait until it has started, then try again.`);
const mainOf = (pod: Pod) => pod.metadata.annotations?.["kubectl.kubernetes.io/default-container"];

/** Stands beside the app and is not the app: a mesh, a way to a database, secrets, logs. */
const BESIDE = /^(istio-|linkerd-|envoy|consul-|dapr|cloud-?sql|sql-proxy|pgbouncer$|vault-agent|aws-|ecs-|xray|datadog|dd-agent|newrelic|otel|opentelemetry|jaeger|fluent|filebeat|promtail|vector$|config-reloader|git-sync|oauth2?-proxy|kube-rbac-proxy)|-(exporter|proxy|agent|sidecar)$/i;

/** All of them, the one that is most likely the app first: it has these variables, or Kubernetes was told it is the main one. */
export function containersOf({ spec, main }: Found, variables: readonly string[] = []): Container[] {
  const worth = (c: Container) => {
    const own = new Set((c.env ?? []).map((e) => e.name));
    const has = variables.every((v) => own.has(v)) ? 2 : (c.envFrom ?? []).length > 0 ? 1 : 0;
    return (variables.length > 0 ? has * 4 : 0) + (c.name === main ? 2 : 0) + (BESIDE.test(c.name) ? 0 : 1);
  };
  return [...spec.containers].sort((a, b) => worth(b) - worth(a));
}

export function containerOf(found: Found, chosen: string | null, variables: readonly string[] = []): Container {
  const c = chosen === null ? containersOf(found, variables)[0] : found.spec.containers.find((x) => x.name === chosen);
  if (c === undefined) throw new KubeError("other", `The container "${chosen}" is not in this pod any more. Choose the container again in this connection.`);
  return c;
}

/** Where the helper can run. All containers of a pod have one network, so any of them will do; another pod only when it is made of something else. */
export function helperPlaces(found: Found, first: string | null): { pod: string; container: string }[] {
  const kinds = new Map<string, Pod>();
  for (const pod of found.ready) {
    const made = JSON.stringify(pod.spec.containers.map((c) => [c.name, c.image ?? ""]));
    if (!kinds.has(made)) kinds.set(made, pod);
  }
  return [...kinds.values()].slice(0, 3).flatMap((pod) => {
    const names = containersOf({ ...found, spec: pod.spec }).map((c) => c.name);
    return [...names.filter((n) => n === first), ...names.filter((n) => n !== first)].slice(0, 4).map((container) => ({ pod: pod.metadata.name, container }));
  });
}

/** A name that is only known in the cluster: `postgres`, `postgres.data`, `postgres-0.postgres.data.svc.cluster.local`. */
export function inCluster(host: string, namespace: string): { pod: string | null; service: string; namespace: string } | null {
  const parts = host.toLowerCase().replace(/\.$/, "").split(".");
  const svc = parts.indexOf("svc");
  const own = svc === -1 ? parts : parts.slice(0, svc);
  if (isIP(host) !== 0 || own.length > 3 || own.length === 0 || (svc !== -1 && own.length < 2) || !own.every((p) => /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/.test(p))) return null;
  if (own.length === 1) return { pod: null, service: own[0]!, namespace };
  const [service, at] = own.slice(-2) as [string, string];
  return { pod: own.length === 3 ? own[0]! : null, service, namespace: at };
}

/** The service with this name: pods here, or only another name for a computer elsewhere. Null = none, or it may not be seen. */
export async function findService(kubectl: Kubectl, place: Place, name: string, signal?: AbortSignal): Promise<{ pods: boolean; elsewhere: string | null } | null> {
  try {
    const { spec } = await kubectl.get<Service>(["service", name], place, signal);
    return { pods: Object.keys(spec.selector ?? {}).length > 0, elsewhere: spec.type === "ExternalName" ? (spec.externalName ?? null) : null };
  } catch (err) {
    if (err instanceof KubeError && ["gone", "denied", "other"].includes(err.why)) return null;
    throw err;
  }
}

/** The port inside the pod. A service can have another number for it, or a name. */
export function podPort({ service, spec }: Found, port: number): number {
  const to = service?.spec.ports?.find((p) => p.port === port)?.targetPort ?? port;
  if (typeof to === "number") return to;
  return spec.containers.flatMap((c) => c.ports ?? []).find((p) => p.name === to)?.containerPort ?? port;
}

/** The port to go to when nobody named one. */
export function likelyPort(found: Found, usual: number): number {
  const ports = found.service ? (found.service.spec.ports ?? []).filter(tcp).map((p) => p.port) : portsOf(found.spec);
  return ports.includes(usual) || ports.length !== 1 ? usual : ports[0]!;
}
