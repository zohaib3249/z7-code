/** What fakeKubectl.mjs answers from for the page Servers: made-up clusters of two accounts. Also for `pnpm try`. */
export const LIVE = "arn:aws:eks:eu-central-1:111122223333:cluster/shop-live";
export const TOOLS = "arn:aws:eks:us-east-1:444455556666:cluster/data-tools";
export const ENDED = "arn:aws:eks:us-east-1:444455556666:cluster/old-reports";

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString().replace(/\.\d+/, "");
type Any = Record<string, unknown>;

function pod(name: string, namespace: string, app: string, { node = "ip-10-0-1-11", image = `registry.example.com/${app}:2.4.1`, minutes = 3_000, restarts = 0, waiting = "", phase = "Running", owner = "", port = 8080 } = {}): Any {
  const ready = waiting === "" && phase === "Running";
  return {
    metadata: { name, namespace, creationTimestamp: ago(minutes), labels: { app }, resourceVersion: "1", ...(owner && { ownerReferences: [{ kind: owner.split("/")[0], name: owner.split("/")[1] }] }) },
    spec: { nodeName: phase === "Pending" ? undefined : node, serviceAccountName: app, containers: [{ name: app, image, ports: [{ containerPort: port }], env: [{ name: "LOG_LEVEL", value: "info" }], resources: { requests: { cpu: "100m", memory: "128Mi" }, limits: { memory: "512Mi" } } }] },
    status: { phase, podIP: "10.0.1.42", conditions: [{ type: "Ready", status: ready ? "True" : "False" }], ...(phase === "Pending" ? {} : { containerStatuses: [{ name: app, ready, restartCount: restarts, state: waiting ? { waiting: { reason: waiting, message: `back-off 5m0s restarting failed container=${app}` } } : phase === "Succeeded" ? { terminated: { reason: "Completed", exitCode: 0 } } : { running: {} }, ...(restarts > 0 && { lastState: { terminated: { exitCode: 1 } } }) }] }) },
  };
}
const template = (app: string, image = `registry.example.com/${app}:2.4.1`) => ({ metadata: { labels: { app } }, spec: { containers: [{ name: app, image, ports: [{ containerPort: 8080 }], resources: { requests: { cpu: "100m", memory: "128Mi" } } }] } });
const sets = (name: string, namespace: string, want: number, ready: number, more: Any = {}): Any => ({ apiVersion: "apps/v1", metadata: { name, namespace, creationTimestamp: ago(60 * 24 * 90), labels: { app: name }, resourceVersion: "7", annotations: { "deployment.kubernetes.io/revision": "12" } }, spec: { replicas: want, selector: { matchLabels: { app: name } }, strategy: { type: "RollingUpdate" }, template: template(name), ...more }, status: { readyReplicas: ready, updatedReplicas: want } });
const service = (name: string, namespace: string, more: Any = {}): Any => ({ metadata: { name, namespace, creationTimestamp: ago(60 * 24 * 90) }, spec: { type: "ClusterIP", clusterIP: "172.20.14.7", selector: { app: name }, ports: [{ name: "http", port: 80, targetPort: 8080, protocol: "TCP" }], ...more }, status: {} });
const node = (name: string, zone: string, ready = true, more: Any = {}): Any => ({ metadata: { name, creationTimestamp: ago(60 * 24 * 21), labels: { "node.kubernetes.io/instance-type": "m6i.large", "topology.kubernetes.io/zone": zone, "eks.amazonaws.com/nodegroup": "general" } }, spec: more, status: { conditions: [{ type: "Ready", status: ready ? "True" : "Unknown" }], nodeInfo: { kubeletVersion: "v1.33.2-eks-1", osImage: "Amazon Linux 2023" }, capacity: { cpu: "2", memory: "8003740Ki" }, allocatable: { pods: "29" }, addresses: [{ type: "InternalIP", address: "10.0.1.11" }] } });
const event = (namespace: string, kind: string, name: string, type: string, reason: string, message: string, minutes: number, count = 1): Any => ({ metadata: { name: `${name}.${reason}`, namespace, creationTimestamp: ago(minutes + 30) }, type, reason, message, count, lastTimestamp: ago(minutes), involvedObject: { kind, name, namespace } });

export function fakeClusters(): { contexts: Any[]; worlds: Record<string, Any> } {
  const live = {
    namespaces: ["default", "kube-system", "payments", "shop"],
    nodes: [node("ip-10-0-1-11", "eu-central-1a"), node("ip-10-0-2-24", "eu-central-1b"), node("ip-10-0-3-37", "eu-central-1c", true, { unschedulable: true })],
    deployments: [sets("web", "shop", 3, 3), sets("worker", "shop", 2, 1), sets("mailer", "shop", 0, 0), sets("checkout", "payments", 2, 2)],
    replicasets: [sets("web-6f7c", "shop", 3, 3), sets("worker-58d9", "shop", 2, 1)].map((r, i) => ({ ...r, metadata: { ...(r.metadata as Any), ownerReferences: [{ kind: "Deployment", name: ["web", "worker"][i] }] } })),
    statefulsets: [sets("cache", "shop", 1, 1)],
    daemonsets: [{ metadata: { name: "log-agent", namespace: "kube-system", creationTimestamp: ago(60 * 24 * 90) }, spec: { selector: { matchLabels: { app: "log-agent" } }, template: template("log-agent") }, status: { desiredNumberScheduled: 3, numberReady: 3 } }],
    jobs: [
      { metadata: { name: "nightly-report-29412", namespace: "shop", creationTimestamp: ago(400), ownerReferences: [{ kind: "CronJob", name: "nightly-report" }] }, spec: { completions: 1, selector: { matchLabels: { job: "nightly-report-29412" } }, template: template("report") }, status: { succeeded: 1 } },
      { metadata: { name: "move-orders", namespace: "shop", creationTimestamp: ago(95) }, spec: { completions: 1, selector: { matchLabels: { job: "move-orders" } }, template: template("move-orders") }, status: { failed: 4, conditions: [{ type: "Failed", status: "True" }] } },
    ],
    cronjobs: [{ metadata: { name: "nightly-report", namespace: "shop", creationTimestamp: ago(60 * 24 * 60) }, spec: { schedule: "0 3 * * *", timeZone: "Europe/Berlin", jobTemplate: { spec: { template: template("report") } } }, status: { lastScheduleTime: ago(400), lastSuccessfulTime: ago(398) } }],
    services: [service("web", "shop"), service("worker", "shop"), service("checkout", "payments"), service("cache", "shop", { clusterIP: "None", ports: [{ port: 6379 }] }), { ...service("gateway", "shop", { type: "LoadBalancer", selector: { app: "web" }, ports: [{ port: 443, targetPort: 8080, nodePort: 31234 }] }), status: { loadBalancer: { ingress: [{ hostname: "gateway-1234.eu-central-1.elb.example.com" }] } } }],
    ingresses: [{ metadata: { name: "shop", namespace: "shop", creationTimestamp: ago(60 * 24 * 60) }, spec: { ingressClassName: "alb", rules: [{ host: "shop.example.com", http: { paths: [{ path: "/", backend: { service: { name: "web", port: { number: 80 } } } }] } }] }, status: { loadBalancer: { ingress: [{ hostname: "shop-1234.eu-central-1.elb.example.com" }] } } }],
    persistentvolumeclaims: [{ metadata: { name: "data-cache-0", namespace: "shop", creationTimestamp: ago(60 * 24 * 90) }, spec: { storageClassName: "gp3", accessModes: ["ReadWriteOnce"], volumeName: "pvc-1f0c" }, status: { phase: "Bound", capacity: { storage: "20Gi" } } }],
    configmaps: { "web-settings": { FEATURE_CART: "on", "nginx.conf": "worker_processes auto;\nevents {}\n" } },
    secrets: { "web-keys": { API_KEY: "made-up-value-1", DATABASE_URL: "postgres://shop:made-up-value-2@db.example.com/shop" } },
    pods: [
      pod("web-6f7c-4kq2m", "shop", "web", { owner: "ReplicaSet/web-6f7c" }),
      pod("web-6f7c-9xw7p", "shop", "web", { owner: "ReplicaSet/web-6f7c", node: "ip-10-0-2-24" }),
      pod("web-6f7c-t8hzd", "shop", "web", { owner: "ReplicaSet/web-6f7c", node: "ip-10-0-3-37", restarts: 1 }),
      pod("worker-58d9-hb5vn", "shop", "worker", { owner: "ReplicaSet/worker-58d9" }),
      pod("worker-58d9-zz1kc", "shop", "worker", { owner: "ReplicaSet/worker-58d9", node: "ip-10-0-2-24", waiting: "CrashLoopBackOff", restarts: 14, minutes: 70 }),
      { ...pod("cache-0", "shop", "cache", { owner: "StatefulSet/cache", port: 6379 }), spec: { nodeName: "ip-10-0-1-11", containers: [{ name: "cache", image: "registry.example.com/cache:7", ports: [{ containerPort: 6379 }] }], volumes: [{ name: "data", persistentVolumeClaim: { claimName: "data-cache-0" } }] } },
      pod("nightly-report-29412-x7", "shop", "report", { owner: "Job/nightly-report-29412", phase: "Succeeded", minutes: 400 }),
      pod("checkout-7c4b-aa1", "payments", "checkout"),
      pod("checkout-7c4b-bb2", "payments", "checkout", { node: "ip-10-0-2-24" }),
      ...["11", "24", "37"].map((n, i) => pod(`log-agent-${n}`, "kube-system", "log-agent", { node: ["ip-10-0-1-11", "ip-10-0-2-24", "ip-10-0-3-37"][i]!, owner: "DaemonSet/log-agent" })),
    ],
    events: [
      event("shop", "Pod", "worker-58d9-zz1kc", "Warning", "BackOff", "Back-off restarting failed container worker in pod worker-58d9-zz1kc", 2, 214),
      event("shop", "Job", "move-orders", "Warning", "BackoffLimitExceeded", "Job has reached the specified backoff limit", 88),
      event("shop", "Pod", "web-6f7c-t8hzd", "Normal", "Pulled", "Container image already present on machine", 41),
      event("shop", "Deployment", "web", "Normal", "ScalingReplicaSet", "Scaled up replica set web-6f7c to 3", 3_000),
    ],
    custom: { "certificates.cert-manager.io": { kind: "Certificate", namespaced: true, items: [{ metadata: { name: "shop-tls", namespace: "shop", creationTimestamp: ago(60 * 24 * 30) } }] }, "ec2nodeclasses.karpenter.k8s.aws": { kind: "EC2NodeClass", namespaced: false, items: [{ metadata: { name: "general", creationTimestamp: ago(60 * 24 * 30) } }] } },
    top: { pods: { "web-6f7c-4kq2m": "42m 210Mi", "web-6f7c-9xw7p": "38m 198Mi", "web-6f7c-t8hzd": "51m 224Mi", "worker-58d9-hb5vn": "310m 402Mi", "cache-0": "8m 96Mi", "checkout-7c4b-aa1": "12m 140Mi", "checkout-7c4b-bb2": "15m 144Mi" }, nodes: { "ip-10-0-1-11": "412m 20% 3120Mi 40%", "ip-10-0-2-24": "280m 14% 2710Mi 35%", "ip-10-0-3-37": "96m 4% 1190Mi 15%" } },
    logs: { "web-6f7c-4kq2m": "Listening on port 8080\nGET / 200 12ms\nGET /cart 200 31ms\nPOST /login 401 8ms password=made-up-value-3", "worker-58d9-zz1kc": "Starting worker 2.4.1\nError: queue “orders” can't be reached\n    at connect (/app/queue.js:41:11)\nGoodbye" },
    stays: ["ip-10-0-1-11"],
  };
  const tools = { ...live, namespaces: ["batch", "default"], nodes: [node("ip-10-9-0-5", "us-east-1a")], deployments: [sets("notebooks", "batch", 1, 1)], statefulsets: [], daemonsets: [], jobs: [], cronjobs: [], services: [service("notebooks", "batch")], ingresses: [], persistentvolumeclaims: [], events: [], custom: {}, secrets: {}, configmaps: {}, pods: [pod("notebooks-1", "batch", "notebooks", { node: "ip-10-9-0-5" }), ...Array.from({ length: 2_000 }, (_, i) => pod(`crunch-${String(i).padStart(4, "0")}`, "batch", "crunch", { node: "ip-10-9-0-5", minutes: 10 + i, ...(i % 97 === 0 && { waiting: "ImagePullBackOff" }) }))], top: undefined };
  return {
    contexts: [{ name: LIVE, cluster: "shop-live", namespace: "shop", profile: "shop-live" }, { name: TOOLS, cluster: "data-tools", namespace: "batch", profile: "data-tools" }, { name: ENDED, cluster: "old-reports", profile: "data-tools", ended: true }],
    worlds: { [LIVE]: live, [TOOLS]: tools },
  };
}
