import type { ClusterDo, ClusterKind } from "../../../../shared/servers.ts";
import type { MenuItem } from "../../ui/bits.tsx";

export const GROUPS: readonly { name: string; kinds: Partial<Record<ClusterKind | "overview" | "namespaces", string>> }[] = [
  { name: "", kinds: { overview: "Overview" } },
  { name: "Workloads", kinds: { pods: "Pods", deployments: "Deployments", statefulsets: "Stateful sets", daemonsets: "Daemon sets", jobs: "Jobs", cronjobs: "Cron jobs" } },
  { name: "Network", kinds: { services: "Services", ingresses: "Ingresses" } },
  { name: "Config", kinds: { configmaps: "Config maps", secrets: "Secrets" } },
  { name: "Storage", kinds: { volumes: "Volume claims" } },
  { name: "Cluster", kinds: { nodes: "Nodes", events: "Events", namespaces: "Namespaces" } },
];
const NAMES: Readonly<Record<string, string>> = Object.assign({}, ...GROUPS.map((g) => g.kinds));
/** Of its own kinds a cluster has long names: "certificates.cert-manager.io". */
export const kindName = (kind: string): string => NAMES[kind] ?? kind.split(".")[0]!.replace(/^./, (c) => c.toUpperCase());
const ONE: Record<string, string> = { pod: "Pod", deployment: "Deployment", statefulset: "Stateful set", daemonset: "Daemon set", replicaset: "Replica set", job: "Job", cronjob: "Cron job", service: "Service", ingress: "Ingress", configmap: "Config map", secret: "Secret", persistentvolumeclaim: "Volume claim", node: "Node", event: "Event" };
export const typeName = (type: string): string => ONE[type] ?? kindName(type);

export type Change = Exclude<ClusterDo, "edit" | "logs" | "shell">;
/** In the menu, on the button of the question, and what it does, in one sentence. */
export const CHANGES: Record<Change, { say: string; will: string; done: string; tone?: MenuItem["tone"] }> = {
  restart: { say: "Restart", will: "Its pods are replaced by new ones, one after the other.", done: "It restarts now." },
  scale: { say: "Change how many", will: "", done: "The number is changed." },
  pause: { say: "Pause the rollout", will: "A new version waits until you let it go on.", done: "The rollout is paused." },
  resume: { say: "Go on with the rollout", will: "What was changed meanwhile goes live now.", done: "The rollout goes on." },
  undo: { say: "Go back one version", will: "The version before this one goes live again.", done: "The version before comes back now." },
  run: { say: "Run it now", will: "It runs once now, beside its usual times.", done: "It was started. See it under Jobs." },
  cordon: { say: "Take no new pods", will: "What runs on it stays; new pods go to other nodes.", done: "It takes no new pods." },
  uncordon: { say: "Take new pods again", will: "New pods may be put on it again.", done: "It takes new pods again." },
  drain: { say: "Empty it", will: "Its pods are ended here and start on other nodes. If there is no room there, they wait.", done: "It is empty.", tone: "bad" },
  delete: { say: "Delete", will: "", done: "It is being deleted.", tone: "bad" },
};
export function deleteWill(type: string): string {
  if (type === "pod") return "It ends now. If something looks after it, like a deployment, a new one takes its place.";
  if (type === "persistentvolumeclaim") return "Often the data on it is deleted as well, and nothing brings it back.";
  if (["deployment", "statefulset", "daemonset", "job", "cronjob"].includes(type)) return "All its pods end, and nothing starts them again.";
  if (type === "service" || type === "ingress") return "Whoever reaches an app through it can’t any more.";
  return "What uses it may stop working. Nothing brings it back.";
}
