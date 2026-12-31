import type { Hono } from "hono";
import { DOCKER_HERE } from "../../../shared/servers.ts";
import type { AgentsMay, ClusterTask, DockerClean, DockerDo, DockerKind, FileTask, InCluster, ServerDo, ServerFields, ServerMethods, ServerThing } from "../../../shared/servers.ts";
import { AppError } from "../lib/errors.ts";
import { Together } from "../lib/together.ts";
import { fields, reload, textOf } from "../skills/methods.ts";
import type { MethodRegistry } from "../ws/methods.ts";
import { pageCheck } from "../ws/route.ts";
import type { Servers } from "./servers.ts";
import { closeKey } from "./ssh.ts";

const PAGE = { pageOnly: true } as const;
const text = (v: unknown, max = 500) => textOf(v, max);
const maybe = (v: unknown, max = 500) => (v === null || v === undefined ? null : textOf(v, max));
const whole = (v: unknown, least: number, most: number): number => {
  if (typeof v !== "number" || !Number.isInteger(v) || v < least || v > most) throw reload();
  return v;
};
const texts = (v: unknown, most: number, max = 4_000): string[] => {
  if (!Array.isArray(v) || v.length > most) throw reload();
  return v.map((x) => textOf(x, max));
};
const size = (p: Record<string, unknown>) => ({ cols: whole(p.cols, 2, 1_000), rows: whole(p.rows, 1, 1_000) });
const inside = (p: Record<string, unknown>): InCluster => ({ context: text(p.context), namespace: maybe(p.namespace, 100) });
const thing = (p: Record<string, unknown>) => ({ ...inside(p), type: text(p.type), name: text(p.name) });

/** Only for our own page: a program an agent started must not get to a server past the switch for agents. */
export function registerServerMethods(registry: MethodRegistry, servers: Servers): void {
  const add = <M extends keyof ServerMethods>(name: M, work: (p: Record<string, unknown>) => ServerMethods[M]["result"] | Promise<ServerMethods[M]["result"]>) => registry.register(name, ((p: unknown) => work(fields(p))) as never, PAGE);
  /** Each starts a program and is asked again and again: two windows, or a list opened twice, share one run of it. */
  const shared = <T>(work: (p: Record<string, unknown>) => Promise<T>) => {
    const looks = new Together<T>();
    return (p: Record<string, unknown>) => looks.run(JSON.stringify([p.at, p.context, p.namespace, p.kind]), () => work(p));
  };
  const id = (p: Record<string, unknown>) => text(p.id, 100);
  const server = (p: Record<string, unknown>) => ({ id: p.id === null ? null : id(p), fields: fields(p.fields) as unknown as ServerFields, secret: maybe(p.secret, 4_000), trust: maybe(p.trust) });

  add("servers.list", () => ({ servers: servers.list() }));
  add("servers.save", (p) => servers.save(server(p)));
  add("servers.remove", async (p) => (await servers.remove(id(p)), {}));
  add("servers.try", (p) => servers.try(server(p)));
  add("servers.connect", (p) => servers.connect(id(p)));
  add("servers.trust", (p) => servers.trust(id(p), text(p.fingerprint)));
  add("servers.disconnect", (p) => servers.disconnect(id(p)));
  add("servers.fixKey", (p) => (closeKey(text(p.path, 4_000)), {}));
  registry.register("servers.letAgents", async (given) => {
    const p = fields(given);
    if (p.for !== "open" && p.for !== "hour" && p.for !== "chat") throw reload();
    await servers.letAgents({ place: text(p.place, 600), may: text(p.may) as AgentsMay, namespaces: p.namespaces === null ? null : texts(p.namespaces, 100, 100), for: p.for, threadId: maybe(p.threadId, 100), typed: maybe(p.typed) });
    return {};
  }, { pageOnly: true, hereOnly: true });
  add("servers.stopAgents", (p) => ({ stopped: servers.access.stop(text(p.place, 600)) }));
  add("servers.scan", async () => ({ found: await servers.scan() }));
  add("servers.saved", () => servers.savedHere());
  add("servers.keyFiles", (p) => servers.keyFiles(maybe(p.path, 4_000)));
  add("servers.terminal", (p) => servers.terminal({ id: id(p), folder: maybe(p.folder, 4_000), ...size(p) }));

  add("servers.overview", async (p) => ({ overview: await servers.overview(id(p)) }));
  add("servers.about", async (p) => ({ text: await servers.about(id(p), fields(p.thing) as unknown as ServerThing) }));
  add("servers.act", (p) => servers.operate(id(p), fields(p.thing) as unknown as ServerThing, text(p.do) as ServerDo, maybe(p.password, 4_000)));
  add("servers.logs", (p) => servers.watchLog({ id: id(p), thing: fields(p.thing) as unknown as ServerThing }));
  add("servers.readLog", (p) => servers.logs.read(text(p.logId), whole(p.from, 0, Number.MAX_SAFE_INTEGER)));
  add("servers.endLog", (p) => (servers.logs.end(text(p.logId)), {}));
  add("servers.tunnels", () => ({ tunnels: servers.tunnels.list() }));
  add("servers.openPort", (p) => servers.openPort({ id: id(p), host: text(p.host), port: whole(p.port, 1, 65_535), name: maybe(p.name) }));
  add("servers.closePort", (p) => (servers.closePort(text(p.tunnelId)), {}));

  add("servers.folder", (p) => servers.folder({ id: id(p), path: maybe(p.path, 4_000) }));
  add("servers.readFile", (p) => servers.readFile({ id: id(p), path: text(p.path, 4_000) }));
  add("servers.writeFile", (p) => servers.writeFile({ id: id(p), path: text(p.path, 4_000), text: text(p.text, 8_000_000), sha: text(p.sha), over: p.over === true }));
  add("servers.files", async (p) => (await servers.doFiles(id(p), fileTask(fields(p.task))), {}));
  add("servers.transfers", () => ({ transfers: servers.transfers.list() }));
  add("servers.download", (p) => ({ transferId: servers.transfers.download(id(p), texts(p.paths, 5_000)) }));
  add("servers.beginUpload", (p) => ({ transferId: servers.transfers.beginUpload(id(p), { to: text(p.to, 4_000), name: text(p.name, 1_000), files: whole(p.files, 1, 100_000), bytes: whole(p.bytes, 0, Number.MAX_SAFE_INTEGER), replace: p.replace === true }) }));
  add("servers.endUpload", (p) => (servers.transfers.endUpload(text(p.transferId), maybe(p.problem, 2_000)), {}));
  add("servers.stopTransfer", (p) => (servers.transfers.stop(text(p.transferId)), {}));
  add("servers.clearTransfers", () => (servers.transfers.clear(), {}));

  add("servers.commands", () => ({ commands: servers.commands.saved() }));
  add("servers.keepCommand", (p) => servers.commands.keep({ id: maybe(p.id, 100), name: text(p.name, 200), command: text(p.command, 30_000), servers: p.servers === null ? null : texts(p.servers, 1_000, 600) }));
  add("servers.forgetCommand", (p) => (servers.commands.forget(id(p)), {}));
  add("servers.run", (p) => ({ runId: servers.run({ ids: texts(p.ids, 200, 100), command: text(p.command, 30_000) }) }));
  add("servers.watchRun", (p) => servers.commands.watch(text(p.runId)));
  add("servers.stopRun", (p) => (servers.commands.stop(text(p.runId)), {}));
  add("servers.past", (p) => servers.commands.past(maybe(p.where, 600), text(p.text), p.by === "you" || p.by === "agent" ? p.by : null, p.before === undefined ? null : whole(p.before, 1, Number.MAX_SAFE_INTEGER)));
  add("servers.pastOne", (p) => servers.commands.pastOne(whole(p.id, 1, Number.MAX_SAFE_INTEGER)));
  add("servers.clearPast", () => (servers.commands.clear(), {}));

  const { docker } = servers;
  const at = (p: Record<string, unknown>) => maybe(p.at, 100);
  add("docker.look", shared((p) => docker.look(at(p))));
  add("docker.agents", () => ({ agents: servers.access.of(DOCKER_HERE) }));
  add("docker.usage", shared((p) => docker.usage(at(p))));
  add("docker.space", shared((p) => docker.space(at(p))));
  add("docker.act", (p) => docker.act({ at: at(p), kind: text(p.kind) as DockerKind, ids: texts(p.ids, 200, 500), name: text(p.name), do: text(p.do) as DockerDo, password: maybe(p.password, 4_000) }));
  add("docker.clean", (p) => docker.clean({ at: at(p), what: text(p.what) as DockerClean, password: maybe(p.password, 4_000) }));
  add("docker.about", async (p) => ({ text: await docker.about(at(p), id(p)) }));
  add("docker.logs", (p) => docker.watchLog(at(p), id(p)));
  add("docker.shell", (p) => docker.shell({ at: at(p), id: id(p), ...size(p) }));
  add("docker.open", async () => (await docker.open(), {}));

  add("cluster.list", shared(async () => ({ clusters: await servers.listClusters() })));
  add("cluster.profiles", shared(async () => ({ profiles: await servers.clusters.profiles() })));
  add("cluster.add", async (p) => {
    const made = await servers.clusters.add({ profile: maybe(p.profile), region: text(p.region), name: text(p.name) });
    servers.tell();
    return made;
  });
  add("cluster.forget", async (p) => (await servers.forgetCluster(text(p.context)), {}));
  add("cluster.overview", shared((p) => servers.clusters.overview(inside(p))));
  add("cluster.rows", shared((p) => servers.clusters.rows({ ...inside(p), kind: text(p.kind) })));
  add("cluster.kinds", shared((p) => servers.clusters.kinds(text(p.context))));
  add("cluster.detail", (p) => servers.clusters.detail(thing(p)));
  add("cluster.text", (p) => servers.clusters.text({ ...thing(p), as: p.as === "yaml" ? "yaml" : "about" }));
  add("cluster.act", async (p) => (await servers.act({ ...thing(p), task: clusterTask(fields(p.task)) }), {}));
  add("cluster.apply", async (p) => (await servers.apply({ ...thing(p), yaml: text(p.yaml, 1_000_000) }), {}));
  add("cluster.logs", (p) => servers.clusterLogs({ ...thing(p), container: maybe(p.container), previous: p.previous === true }));
  add("cluster.shell", (p) => servers.clusterShell({ ...inside(p), pod: text(p.pod), container: maybe(p.container), ...size(p) }));
  add("cluster.openPort", (p) => servers.openClusterPort({ ...thing(p), port: whole(p.port, 1, 65_535) }));
}

function fileTask(t: Record<string, unknown>): FileTask {
  switch (t.do) {
    case "folder":
    case "file":
      return { do: t.do, path: text(t.path, 4_000) };
    case "rename":
      return { do: "rename", path: text(t.path, 4_000), to: text(t.to, 4_000) };
    case "copy":
    case "move":
      return { do: t.do, paths: texts(t.paths, 5_000), to: text(t.to, 4_000) };
    case "delete":
      return { do: "delete", paths: texts(t.paths, 5_000) };
    case "mode":
      return { do: "mode", paths: texts(t.paths, 5_000), mode: whole(t.mode, 0, 0o7777) };
    default:
      throw reload();
  }
}
function clusterTask(t: Record<string, unknown>): ClusterTask {
  if (t.do === "scale") return { do: "scale", replicas: whole(t.replicas, 0, 1_000) };
  if (typeof t.do !== "string" || !/^(restart|delete|pause|resume|undo|run|cordon|uncordon|drain)$/.test(t.do)) throw reload();
  return { do: t.do } as ClusterTask;
}

/** One file of an upload. It isn't kept on this computer in between. */
export function registerServerRoutes(app: Hono, servers: Servers): void {
  app.put("/api/servers/upload", async (c) => {
    if (!(await pageCheck(c)())) return c.json({ message: "Only the page of Z7 Code may do this." }, 403);
    const body = c.req.raw.body;
    try {
      await servers.transfers.take(c.req.query("transfer") ?? "", c.req.query("path") ?? "", (body ?? new Blob([]).stream()) as unknown as AsyncIterable<Uint8Array>, c.req.raw.signal);
      return c.json({ ok: true });
    } catch (err) {
      if (!(err instanceof AppError)) console.error("an upload to a server failed", err);
      return c.json({ message: err instanceof AppError ? err.message : "This file could not be uploaded. Try again." }, 409);
    }
  });
}
