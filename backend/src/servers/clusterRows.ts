import type { ClusterContainer, ClusterDo, ClusterKind, ClusterRow, Tone } from "../../../shared/servers.ts";

interface Meta {
  name: string;
  namespace?: string;
  creationTimestamp?: string;
  labels?: Record<string, string>;
  annotations?: Record<string, string>;
  deletionTimestamp?: string;
  ownerReferences?: { kind: string; name: string }[];
  [more: string]: unknown;
}
export interface Thing {
  kind: string;
  metadata: Meta;
  // As Kubernetes has it: each kind another one.
  spec?: any;
  status?: any;
  [more: string]: any;
}
interface ContainerState {
  name: string;
  ready?: boolean;
  restartCount?: number;
  state?: { waiting?: { reason?: string }; terminated?: { reason?: string; exitCode?: number }; running?: unknown };
  lastState?: { terminated?: unknown };
}

export const HEADS: Record<ClusterKind, string[]> = {
  pods: ["Ready", "Restarts", "Node"],
  deployments: ["Ready", "New version", "Image"],
  statefulsets: ["Ready", "Image"],
  daemonsets: ["Ready", "Image"],
  jobs: ["Done", "Image"],
  cronjobs: ["When", "Last run"],
  services: ["Kind", "Address", "Ports"],
  ingresses: ["Hosts", "Address"],
  configmaps: [],
  secrets: ["Kind"],
  volumes: ["Size", "Class", "Access"],
  nodes: ["Role", "Version", "Size"],
  events: ["About", "What happened"],
};
/** As kubectl calls them. */
export const ASKED: Record<ClusterKind, string> = { pods: "pods", deployments: "deployments", statefulsets: "statefulsets", daemonsets: "daemonsets", jobs: "jobs", cronjobs: "cronjobs", services: "services", ingresses: "ingresses", configmaps: "configmaps", secrets: "secrets", volumes: "persistentvolumeclaims", nodes: "nodes", events: "events" };

export const typeOf = (t: Thing): string => t.kind.toLowerCase();
const row = (t: Thing, state: string, tone: Tone, cells: string[], more: Partial<ClusterRow> = {}): ClusterRow => ({ type: typeOf(t), name: t.metadata.name, namespace: t.metadata.namespace ?? null, state, tone, cells, at: t.metadata.creationTimestamp ?? null, labels: t.metadata.labels ?? {}, node: null, cpu: null, memory: null, ...more });
const images = (spec: any): string => (spec?.containers ?? []).map((c: { image?: string }) => (c.image ?? "").split("/").at(-1)).join(", ");
const enough = (have: number, want: number): [string, Tone] => (want === 0 ? ["Off", "quiet"] : have >= want ? ["Ready", "good"] : have === 0 ? ["Down", "bad"] : ["Partly ready", "ask"]);

export function rowOf(t: Thing): ClusterRow {
  const s = t.status ?? {};
  switch (t.kind) {
    case "Pod": {
      const all: ContainerState[] = s.containerStatuses ?? [];
      const want = (t.spec?.containers ?? []).length;
      const ready = all.filter((c) => c.ready).length;
      const why = [...((s.initContainerStatuses ?? []) as ContainerState[]), ...all].map((c) => c.state?.waiting?.reason ?? (c.state?.terminated && c.state.terminated.exitCode !== 0 ? (c.state.terminated.reason ?? "Error") : undefined)).find((r) => r !== undefined && r !== "PodInitializing");
      const phase: string = s.phase ?? "Unknown";
      const state = t.metadata.deletionTimestamp ? "Ending" : phase === "Succeeded" ? "Done" : (why ?? s.reason ?? (phase === "Running" && ready < want ? "Not ready" : phase));
      const tone: Tone = state === "Running" ? "good" : /^(Done|Ending)$/.test(state) ? "quiet" : /^(Pending|ContainerCreating|Not ready)$/.test(state) ? "ask" : "bad";
      return row(t, state, tone, [`${ready}/${want}`, String(all.reduce((n, c) => n + (c.restartCount ?? 0), 0)), t.spec?.nodeName ?? ""], { node: t.spec?.nodeName ?? null });
    }
    case "Deployment": {
      const want: number = t.spec?.replicas ?? 1;
      const [state, tone] = t.spec?.paused ? (["Paused", "ask"] as const) : enough(s.readyReplicas ?? 0, want);
      return row(t, state, tone, [`${s.readyReplicas ?? 0}/${want}`, `${s.updatedReplicas ?? 0}/${want}`, images(t.spec?.template?.spec)]);
    }
    case "StatefulSet":
    case "ReplicaSet": {
      const want: number = t.spec?.replicas ?? 1;
      return row(t, ...enough(s.readyReplicas ?? 0, want), [`${s.readyReplicas ?? 0}/${want}`, images(t.spec?.template?.spec)]);
    }
    case "DaemonSet":
      return row(t, ...enough(s.numberReady ?? 0, s.desiredNumberScheduled ?? 0), [`${s.numberReady ?? 0}/${s.desiredNumberScheduled ?? 0}`, images(t.spec?.template?.spec)]);
    case "Job": {
      const [state, tone]: [string, Tone] = (s.conditions ?? []).some((c: any) => c.type === "Failed" && c.status === "True") ? ["Failed", "bad"] : s.succeeded ? ["Done", "quiet"] : t.spec?.suspend ? ["Paused", "quiet"] : s.failed ? ["Trying again", "ask"] : ["Running", "good"];
      return row(t, state, tone, [`${s.succeeded ?? 0}/${t.spec?.completions ?? 1}`, images(t.spec?.template?.spec)]);
    }
    case "CronJob":
      return row(t, t.spec?.suspend ? "Paused" : "On", t.spec?.suspend ? "quiet" : "good", [t.spec?.schedule ?? "", s.lastScheduleTime ?? "never"]);
    case "Service": {
      const lead = (s.loadBalancer?.ingress ?? []).map((i: any) => i.hostname ?? i.ip).join(", ");
      const outside = t.spec?.type === "LoadBalancer";
      const ports = (t.spec?.ports ?? []).map((p: any) => `${p.port}${p.nodePort ? `:${p.nodePort}` : ""}${p.protocol && p.protocol !== "TCP" ? `/${p.protocol}` : ""}`).join(", ");
      return row(t, outside ? (lead ? "Open" : "No address yet") : "Inside", outside ? (lead ? "good" : "ask") : "quiet", [t.spec?.type ?? "ClusterIP", lead || (t.spec?.externalName ?? t.spec?.clusterIP ?? ""), ports]);
    }
    case "Ingress": {
      const lead = (s.loadBalancer?.ingress ?? []).map((i: any) => i.hostname ?? i.ip).join(", ");
      return row(t, lead ? "Open" : "No address yet", lead ? "good" : "ask", [(t.spec?.rules ?? []).map((r: any) => r.host ?? "*").join(", "), lead]);
    }
    case "PersistentVolumeClaim":
      return row(t, s.phase === "Bound" ? "In use" : (s.phase ?? "Unknown"), s.phase === "Bound" ? "good" : s.phase === "Pending" ? "ask" : "bad", [s.capacity?.storage ?? t.spec?.resources?.requests?.storage ?? "", t.spec?.storageClassName ?? "", (t.spec?.accessModes ?? []).join(", ")]);
    case "Node": {
      const conditions: { type: string; status: string }[] = s.conditions ?? [];
      const ready = conditions.some((c) => c.type === "Ready" && c.status === "True");
      const full = conditions.find((c) => /Pressure$/.test(c.type) && c.status === "True")?.type;
      const roles = Object.keys(t.metadata.labels ?? {}).filter((l) => l.startsWith("node-role.kubernetes.io/")).map((l) => l.split("/")[1]);
      const type = t.metadata.labels?.["node.kubernetes.io/instance-type"];
      const [state, tone]: [string, Tone] = !ready ? ["Not ready", "bad"] : full ? [{ MemoryPressure: "Little memory", DiskPressure: "Little disk", PIDPressure: "Too many processes" }[full] ?? full, "bad"] : t.spec?.unschedulable ? ["Takes nothing new", "ask"] : ["Ready", "good"];
      return row(t, state, tone, [roles.join(", ") || "worker", s.nodeInfo?.kubeletVersion ?? "", [type, `${s.capacity?.cpu ?? "?"} CPU, ${sizeOf(bytesOf(s.capacity?.memory ?? ""))}`].filter(Boolean).join(", ")]);
    }
    case "Event": {
      const about = t.involvedObject ?? {};
      const times = t.count ?? t.series?.count ?? 1;
      return row(t, t.reason ?? "", t.type === "Warning" ? "bad" : "quiet", [`${about.kind ?? ""} ${about.name ?? ""}`.trim(), `${String(t.message ?? "").trim()}${times > 1 ? ` (${times} times)` : ""}`], { at: t.lastTimestamp ?? t.series?.lastObservedTime ?? t.eventTime ?? t.metadata.creationTimestamp ?? null });
    }
    default:
      return row(t, "", "quiet", []);
  }
}

/** "128Mi", "1Gi", "2G", "500k". */
export function bytesOf(text: string): number | null {
  const m = /^(\d+(?:\.\d+)?)(Ki|Mi|Gi|Ti|k|M|G|T|m)?$/.exec(text);
  return m ? Number(m[1]) * ({ Ki: 2 ** 10, Mi: 2 ** 20, Gi: 2 ** 30, Ti: 2 ** 40, k: 1e3, M: 1e6, G: 1e9, T: 1e12, m: 1e-3 }[m[2] ?? ""] ?? 1) : null;
}
const sizeOf = (n: number | null) => (n === null ? "? GB" : `${Math.round((n / 2 ** 30) * 10) / 10} GB`);
/** "250m", "2". */
export function milliOf(text: string): number | null {
  const m = /^(\d+(?:\.\d+)?)(m|n|u)?$/.exec(text);
  return m ? Number(m[1]) * ({ m: 1, u: 1e-3, n: 1e-6 }[m[2] ?? ""] ?? 1000) : null;
}
/** `kubectl top … --no-headers` → by "namespace/name", or by name for nodes. */
export function readTop(text: string, all: boolean, namespace: string | null): Map<string, { cpu: number | null; memory: number | null }> {
  return new Map(text.split("\n").flatMap((l) => {
    const w = l.trim().split(/\s+/);
    if (w.length < 3) return [];
    const [name, cpu = "", ...rest] = all ? [`${w[0]}/${w[1]}`, ...w.slice(2)] : [namespace === null ? w[0]! : `${namespace}/${w[0]}`, ...w.slice(1)];
    return [[name!, { cpu: milliOf(cpu), memory: bytesOf(rest.find((r) => /[KMGT]i?$/.test(r)) ?? "") }] as const];
  }));
}

export function containersOf(t: Thing): ClusterContainer[] {
  const spec = t.kind === "Pod" ? t.spec : t.kind === "CronJob" ? t.spec?.jobTemplate?.spec?.template?.spec : t.spec?.template?.spec;
  const states: ContainerState[] = [...(t.status?.initContainerStatuses ?? []), ...(t.status?.containerStatuses ?? [])];
  const read = (first: boolean) => (c: any): ClusterContainer => {
    const s = states.find((x) => x.name === c.name);
    const ended = s?.state?.terminated;
    const [state, tone]: [string, Tone] = t.kind !== "Pod" ? ["", "quiet"] : s?.state?.waiting ? [s.state.waiting.reason ?? "Waiting", /^(ContainerCreating|PodInitializing)$/.test(s.state.waiting.reason ?? "") ? "ask" : "bad"] : ended ? [ended.exitCode === 0 ? "Done" : `${ended.reason ?? "Error"} (${ended.exitCode})`, ended.exitCode === 0 ? "quiet" : "bad"] : s?.ready || first ? ["Running", "good"] : s ? ["Not ready", "ask"] : ["Waiting", "ask"];
    const { requests = {}, limits = {} } = c.resources ?? {};
    const of = (r: any) => [r.cpu && `${r.cpu} CPU`, r.memory].filter(Boolean).join(", ");
    return { name: c.name, image: c.image ?? "", state, tone, restarts: s?.restartCount ?? 0, ports: (c.ports ?? []).map((p: any) => p.containerPort), limits: [of(requests) && `asks for ${of(requests)}`, of(limits) && `at most ${of(limits)}`].filter(Boolean).join("; "), before: s?.lastState?.terminated !== undefined, first };
  };
  return [...(spec?.initContainers ?? []).map(read(true)), ...(spec?.containers ?? []).map(read(false))];
}

const PODS_OF = ["Deployment", "StatefulSet", "DaemonSet", "ReplicaSet", "Job", "Service"];
/** The labels its pods have. Null = it has none, or picks them in another way. */
export function podLabels(t: Thing): Record<string, string> | null {
  if (!PODS_OF.includes(t.kind)) return null;
  const labels = t.kind === "Service" ? t.spec?.selector : t.spec?.selector?.matchLabels;
  return labels && Object.keys(labels).length > 0 && !t.spec?.selector?.matchExpressions?.length ? labels : null;
}
export const has = (labels: Record<string, string> | undefined, wanted: Record<string, string> | null | undefined): boolean => wanted != null && Object.keys(wanted).length > 0 && Object.entries(wanted).every(([k, v]) => labels?.[k] === v);

export function canOf(t: Thing): ClusterDo[] {
  switch (t.kind) {
    case "Pod":
      return ["logs", "shell", "edit", "delete"];
    case "Deployment":
      return ["logs", "restart", "scale", t.spec?.paused ? "resume" : "pause", "undo", "edit", "delete"];
    case "StatefulSet":
      return ["logs", "restart", "scale", "undo", "edit", "delete"];
    case "DaemonSet":
      return ["logs", "restart", "undo", "edit", "delete"];
    case "Job":
      return ["logs", "edit", "delete"];
    case "CronJob":
      return ["run", "edit", "delete"];
    case "Node":
      return [t.spec?.unschedulable ? "uncordon" : "cordon", "drain", "edit"];
    // Its values can't be seen here, so they can't be changed here either.
    case "Secret":
      return ["delete"];
    case "Event":
      return [];
    default:
      return ["edit", "delete"];
  }
}

export function factsOf(t: Thing): [string, string][] {
  const s = t.status ?? {};
  const spec = t.spec ?? {};
  const owner = t.metadata.ownerReferences?.[0];
  const facts: [string, string | number | undefined | null][] = [["Namespace", t.metadata.namespace]];
  switch (t.kind) {
    case "Pod":
      facts.push(["Node", spec.nodeName], ["Address", s.podIP], ["Runs as", spec.serviceAccountName], ["Belongs to", owner && `${owner.kind} ${owner.name}`], ["Why", s.message ?? s.containerStatuses?.find((c: any) => c.state?.waiting?.message)?.state.waiting.message]);
      break;
    case "Deployment":
    case "StatefulSet":
    case "DaemonSet":
      facts.push(["New version comes", spec.strategy?.type === "Recreate" ? "all at once" : (spec.strategy ?? spec.updateStrategy) ? "a few at a time" : null], ["Version", t.metadata.annotations?.["deployment.kubernetes.io/revision"]], ["Why", s.conditions?.find((c: any) => c.status === "False" || (c.type === "ReplicaFailure" && c.status === "True"))?.message]);
      break;
    case "CronJob":
      facts.push(["When", spec.schedule], ["Time zone", spec.timeZone], ["Last run", s.lastScheduleTime], ["Last that worked", s.lastSuccessfulTime]);
      break;
    case "Service":
      facts.push(["Kind", spec.type], ["Address inside", spec.clusterIP], ["Name inside", `${t.metadata.name}.${t.metadata.namespace}.svc`]);
      break;
    case "Ingress":
      facts.push(["Class", spec.ingressClassName], ...(spec.rules ?? []).flatMap((r: any) => (r.http?.paths ?? []).map((p: any): [string, string] => [`${r.host ?? "*"}${p.path ?? "/"}`, p.backend?.service ? `Service ${p.backend.service.name}, port ${p.backend.service.port?.number ?? p.backend.service.port?.name}` : ""])));
      break;
    case "Node":
      facts.push(["Address", s.addresses?.find((a: any) => a.type === "InternalIP")?.address], ["System", s.nodeInfo?.osImage], ["Zone", t.metadata.labels?.["topology.kubernetes.io/zone"]], ["Room for pods", s.allocatable?.pods]);
      break;
    case "PersistentVolumeClaim":
      facts.push(["Volume", spec.volumeName]);
      break;
    case "Secret":
      facts.push(["Kind", t.type]);
      break;
    case "Event":
      facts.push(["About", `${t.involvedObject?.kind} ${t.involvedObject?.name}`], ["What happened", t.message]);
  }
  return facts.filter((f): f is [string, string] => f[1] !== undefined && f[1] !== null && f[1] !== "").map(([k, v]) => [k, String(v)]);
}
