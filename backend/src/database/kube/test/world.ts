import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { tempHome } from "../../../test/tempHome.ts";
import { Kube } from "../kube.ts";
import type { Container } from "../pods.ts";

export const FAKE = fileURLToPath(new URL("fakeKubectl.mjs", import.meta.url));

type Data = Record<string, Record<string, string>>;
export interface World {
  contexts: { name: string; cluster: string; namespace?: string }[];
  current?: string;
  namespaces: string[];
  pods: object[];
  services: object[];
  deployments: object[];
  statefulsets: object[];
  secrets: Data;
  configmaps: Data;
  bin: string;
  /** Of containers with other programs than the rest. */
  bins: Record<string, string>;
  env: Data;
  forward: Record<string, Record<string, number>>;
  fail: Record<string, string>;
  slow: Record<string, number>;
}

export const DEV = { context: "arn:aws:eks:eu-west-1:1:cluster/dev", namespace: "shop" };

export function pod(name: string, labels: Record<string, string>, containers: Container[], { ready = true, at = "2026-12-01T00:00:00Z" } = {}) {
  return { metadata: { name, labels, creationTimestamp: at }, spec: { containers }, status: { phase: "Running", conditions: [{ type: "Ready", status: ready ? "True" : "False" }] } };
}
export const workload = (name: string, labels: Record<string, string>, containers: Container[]) => ({ metadata: { name }, spec: { selector: { matchLabels: labels }, template: { spec: { containers } } } });

/** Where a program is on this computer, or null. Those of KUBE_TEST_TOOLS come first: a `socat` or `nc` as in Linux containers. */
export function program(name: string): string | null {
  const dirs = [process.env.KUBE_TEST_TOOLS ?? "", ...(process.env.PATH ?? "").split(delimiter)];
  return dirs.filter((d) => d !== "").map((d) => join(d, name)).find((f) => existsSync(f)) ?? null;
}

/** A cluster that is a file, and the app's side of it. */
export function fakeCluster(change: Partial<World> = {}) {
  const home = tempHome();
  const file = join(home.dir, "cluster.json");
  const bin = join(home.dir, "bin");
  mkdirSync(bin);
  const world: World = { contexts: [{ name: DEV.context, cluster: "dev", namespace: "shop" }, { name: "prod", cluster: "prod" }], current: "prod", namespaces: ["default", "shop"], pods: [], services: [], deployments: [], statefulsets: [], secrets: {}, configmaps: {}, env: {}, forward: {}, fail: {}, slow: {}, bins: {}, ...change, bin };
  const save = () => {
    writeFileSync(`${file}.new`, JSON.stringify(world));
    renameSync(`${file}.new`, file);
  };
  save();
  writeFileSync(`${file}.log`, "");
  writeFileSync(`${file}.pids`, "");
  writeFileSync(`${file}.ports`, "");
  const env = { ...process.env, FAKE_KUBECTL: file };
  const kube = new Kube({ program: FAKE, env });
  return {
    kube,
    world,
    dir: home.dir,
    env,
    save,
    folder(name: string, names: string[]) {
      const at = join(home.dir, `bin-${name}`);
      mkdirSync(at);
      for (const n of names) symlinkSync(program(n)!, join(at, n));
      return at;
    },
    /** What the containers have. A name with a text is a script of its own. */
    programs(names: (string | { name: string; text: string })[]) {
      for (const n of names) {
        if (typeof n === "string") symlinkSync(program(n)!, join(bin, n));
        else {
          writeFileSync(join(bin, n.name), n.text);
          chmodSync(join(bin, n.name), 0o755);
        }
      }
    },
    /** Everything kubectl was told on its command line. */
    calls: () => readFileSync(`${file}.log`, "utf8"),
    podPids: () => readFileSync(`${file}.pids`, "utf8").split("\n").filter((l) => l !== "").map(Number),
    async end() {
      await kube.close();
      home.cleanup();
    },
  };
}

/** A made-up database server on this computer: `each` gets every connection. */
export async function localServer(each: (socket: Socket) => void): Promise<{ port: number; server: Server; open: Set<Socket>; close(): void }> {
  const open = new Set<Socket>();
  const server = createServer({ allowHalfOpen: false }, (s) => {
    open.add(s);
    s.on("error", () => {});
    s.on("close", () => open.delete(s));
    each(s);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    port: (server.address() as { port: number }).port,
    server,
    open,
    close() {
      server.close();
      for (const s of open) s.destroy();
    },
  };
}
