import { readdirSync, readFileSync } from "node:fs";
import type { DbKind } from "../../../../shared/database.ts";
import { exec } from "../../lib/exec.ts";
import { type Held, heldOnWindows, hostPort } from "../../lib/netstat.ts";
import { isWindows } from "../../lib/onWindows.ts";
import { helloOf } from "./hello.ts";

/** Something that waits for connections on this computer. */
export interface Listening {
  host: string;
  port: number;
  /** Null = it belongs to another user of the computer. */
  program: string | null;
}
export interface Container {
  id: string;
  name: string;
  image: string;
  /** Its name and folder in a `docker compose` file. */
  service: string | null;
  folder: string | null;
  /** Those that can be reached from here. */
  ports: { outside: number; inside: number }[];
}
/** `off` = Docker is here but does not run. `slow` = no answer in time. */
export type Containers = Container[] | "missing" | "off" | "slow";

/** What runs on this computer. Another one in tests. */
export interface Around {
  /** Only the user's own programs: macOS says nothing about those of others. Null = it can't be told. */
  listening(signal: AbortSignal): Promise<Listening[] | null>;
  containers(signal: AbortSignal): Promise<Containers>;
  /** Ports that are asked also when nobody is seen there. */
  usual: readonly number[];
  /** Which kind of database answers there. */
  hello(host: string, port: number, signal: AbortSignal): Promise<DbKind | null>;
  /** Postgres that can be reached through a folder: `/tmp`. */
  sockets(): { folder: string; port: number }[];
  /** What a container was started with. Holds passwords: only when the user asked for this one. */
  startedWith(container: string): Promise<string[] | null>;
}

const run = (program: string, args: string[], timeoutMs: number, signal?: AbortSignal) => exec(program, args, { timeoutMs, maxBytes: 4 * 1024 * 1024, ...(signal ? { signal } : {}) });
const LS_MS = 1_300;
const FORMAT = ["{{.ID}}", "{{.Names}}", "{{.Image}}", '{{.Label "com.docker.compose.service"}}', '{{.Label "com.docker.compose.project.working_dir"}}', "{{.Ports}}"].join("\t");

export const realAround: Around = {
  usual: [5432, 5433, 5434, 5435, 5439, 6432, 3306, 3307, 3308, 1433, 1434],
  hello: helloOf,
  async listening(signal) {
    if (isWindows()) {
      const ran = { failed: false };
      const found = await heldOnWindows(async (program, args) => {
        const r = await run(program, args, 3 * LS_MS, signal);
        if (r.missing || r.timedOut || r.code !== 0) ran.failed = true;
        return r;
      });
      return ran.failed ? null : onePerPort(listeningOnWindows(found));
    }
    const r = await run("/usr/sbin/lsof", ["-nP", "+c", "0", "-iTCP", "-sTCP:LISTEN", "-Fcn"], LS_MS, signal);
    // It also fails when there is nothing to tell.
    return r.missing || r.timedOut || r.code === null ? null : onePerPort(ofLsof(r.stdout));
  },
  async containers(signal) {
    const r = await run("docker", ["ps", "--no-trunc", "--format", FORMAT], LS_MS, signal);
    if (r.missing) return "missing";
    if (r.timedOut || r.code === null) return "slow";
    return r.code === 0 ? ofDocker(r.stdout) : "off";
  },
  sockets() {
    return ["/tmp", "/var/run/postgresql"].flatMap((folder) => {
      try {
        return readdirSync(folder).flatMap((name) => {
          const port = Number(/^\.s\.PGSQL\.(\d+)$/.exec(name)?.[1]);
          return port > 0 ? [{ folder, port }] : [];
        });
      } catch {
        return [];
      }
    });
  },
  async startedWith(container) {
    const r = await run("docker", ["inspect", "--type=container", "--format={{json .Config.Env}}", "--", container], 5_000);
    try {
      const env = JSON.parse(r.stdout) as unknown;
      return r.code === 0 && Array.isArray(env) ? env.filter((v): v is string => typeof v === "string") : null;
    } catch {
      // The error would say what it read.
      return null;
    }
  },
};

/** Windows: what netstat and tasklist tell, as `ofLsof` gives it. Program names without ".exe", as on a Mac. */
export function listeningOnWindows({ held, names }: { held: readonly Held[]; names: ReadonlyMap<number, string> }): Listening[] {
  return held.flatMap((h) => {
    if (h.listens === null) return [];
    return [{ host: hostPort(h.name).host, port: h.listens, program: names.get(h.pid)?.replace(/\.exe$/i, "") ?? null }];
  });
}

export function ofLsof(text: string): Listening[] {
  const found: Listening[] = [];
  let program: string | null = null;
  for (const line of text.split("\n")) {
    if (line.startsWith("c")) program = line.slice(1).replaceAll("\\x20", " ");
    const at = line.startsWith("n") ? /^n(.+):(\d+)$/.exec(line) : null;
    if (at) found.push({ host: at[1]!.replace(/^\[|\]$/g, ""), port: Number(at[2]), program });
  }
  return found;
}
/** One for each port. One that hears on all addresses, or on 127.0.0.1, is the one to take. */
export function onePerPort(all: readonly Listening[]): Listening[] {
  const found = new Map<number, Listening>();
  const rank = (host: string) => (host === "*" || host === "0.0.0.0" || host === "127.0.0.1" ? 0 : host === "::1" || host === "::" ? 1 : 2);
  for (const one of all) {
    const known = found.get(one.port);
    const best = known && rank(known.host) <= rank(one.host) ? known : one;
    found.set(one.port, { ...best, program: known?.program ?? one.program });
  }
  return [...found.values()].map((l) => ({ ...l, host: rank(l.host) === 0 ? "127.0.0.1" : rank(l.host) === 1 ? "::1" : l.host })).sort((a, b) => a.port - b.port);
}
export function ofDocker(text: string): Container[] {
  return text.split("\n").filter((l) => l.trim() !== "").map((line) => {
    const [id = "", name = "", image = "", service = "", folder = "", ports = ""] = line.split("\t");
    const found = new Map<number, number>();
    for (const m of ports.matchAll(/(?:^|[\s,])(?:\S*:)?(\d+)(?:-(\d+))?->(\d+)(?:-\d+)?\/tcp/g)) {
      const [from, to, inside] = [Number(m[1]), Number(m[2] ?? m[1]), Number(m[3])];
      for (let n = 0; n <= Math.min(to - from, 50); n += 1) found.set(from + n, inside + n);
    }
    return { id, name: name.split(",")[0]!, image, service: service || null, folder: folder || null, ports: [...found].map(([outside, inside]) => ({ outside, inside })) };
  });
}

/** For trying things out: everything is read from a file, each time anew. This computer itself is not looked at. */
export function aroundFrom(file: string): Around {
  const said = (): { listening?: Listening[] | null; containers?: Containers; sockets?: { folder: string; port: number }[]; startedWith?: Record<string, string[]> } => {
    try {
      return JSON.parse(readFileSync(file, "utf8")) as ReturnType<typeof said>;
    } catch {
      return {};
    }
  };
  const hello: Around["hello"] = async (host, port, signal) => (said().listening?.some((l) => l.port === port) ? helloOf(host, port, signal) : null);
  return { usual: [], hello, listening: async () => said().listening ?? [], containers: async () => said().containers ?? "missing", sockets: () => said().sockets ?? [], startedWith: async (id) => said().startedWith?.[id] ?? null };
}
