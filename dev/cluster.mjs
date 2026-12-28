// A made-up Kubernetes cluster for `pnpm try`: a file that backend/src/database/kube/test/fakeKubectl.mjs answers from.
import { existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fakeClusters } from "../backend/src/servers/test/fakeClusters.ts";

export function buildCluster(folder, postgres) {
  const bin = join(folder, "bin");
  mkdirSync(bin, { recursive: true });
  // What a container has: enough for the helper.
  for (const [name, path] of [["sh", "/bin/sh"], ["node", process.execPath]]) {
    rmSync(join(bin, name), { force: true });
    if (existsSync(path)) symlinkSync(path, join(bin, name));
  }
  const secret = (name, key) => ({ name, valueFrom: { secretKeyRef: { name: "shop-database", key } } });
  const api = [{ name: "api", ports: [{ containerPort: 8080 }], env: [{ name: "DB_HOST", value: "127.0.0.1" }, { name: "DB_PORT", value: String(postgres) }, { name: "DB_NAME", value: "shop" }, secret("DB_USER", "user"), secret("DB_PASSWORD", "password"), { name: "LOG_LEVEL", value: "info" }] }];
  const database = [{ name: "postgres", ports: [{ containerPort: 5432 }], env: [{ name: "POSTGRES_DB", value: "shop" }, secret("POSTGRES_USER", "user"), secret("POSTGRES_PASSWORD", "password")] }];
  const workload = (name, containers) => ({ metadata: { name }, spec: { selector: { matchLabels: { app: name } }, template: { spec: { containers } } } });
  const pod = (name, app, containers) => ({ metadata: { name, labels: { app }, creationTimestamp: "2026-12-01T00:00:00Z" }, spec: { containers }, status: { phase: "Running", conditions: [{ type: "Ready", status: "True" }] } });
  // Three more, of two accounts, for the page "Servers".
  const more = fakeClusters();
  for (const w of Object.values(more.worlds)) w.bin = bin;
  const world = {
    worlds: more.worlds,
    contexts: [...more.contexts, { name: "shop-dev", cluster: "shop-dev", namespace: "shop" }, { name: "shop-prod", cluster: "shop-prod" }],
    current: "shop-dev",
    namespaces: ["default", "shop"],
    deployments: [workload("api", api)],
    statefulsets: [workload("postgres", database)],
    services: [{ metadata: { name: "postgres" }, spec: { selector: { app: "postgres" }, ports: [{ port: 5432, targetPort: 5432 }] } }],
    pods: [pod("api-7d9f-x2x", "api", api), pod("postgres-0", "postgres", database)],
    secrets: { "shop-database": { user: "postgres", password: "shop-secret" } },
    configmaps: {},
    env: {},
    forward: { "postgres-0": { 5432: postgres } },
    bin,
  };
  writeFileSync(join(folder, "cluster.json"), JSON.stringify(world, null, 2));
}
