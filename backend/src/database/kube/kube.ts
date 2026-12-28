import type { Socket } from "node:net";
import type { DatabaseMethods, DbFields, DbKind, DbStep, DbValue } from "../../../../shared/database.ts";
import { AppError } from "../../lib/errors.ts";
import { hostAndPort, portOf, readAddress, type Address } from "./address.ts";
import { Door, HERE } from "./door.ts";
import { Kubectl, type Place } from "./kubectl.ts";
import { checkContext, checkHost, checkName, checkNamespace } from "./names.ts";
import { containerOf, containersOf, findPod, findService, inCluster, likelyPort, listTargets, notReady, podPort, helperPlaces, type Container, type Found, type KubeWay } from "./pods.ts";
import { KubeError, stopped, type Why } from "./problems.ts";
import { likeOf, listVariables, Reader } from "./variables.ts";
import { Forward, Helped, type Way } from "./ways.ts";

type Params<M extends keyof DatabaseMethods> = DatabaseMethods[M]["params"];
type Result<M extends keyof DatabaseMethods> = Promise<DatabaseMethods[M]["result"]>;

export type Wanted = Pick<DbFields, "kind" | "host" | "port" | "user" | "password" | "database"> & { way: KubeWay; /** False = the user has to be asked before our helper runs in a pod. */ mayHelp?: boolean; /** Told what it is at. */ onStep?: (step: DbStep["id"]) => void };

export interface Tunnel {
  host: typeof HERE;
  port: number;
  /** What to sign in with; null = not given. Holds the password: keep it only as long as the connection. */
  values: Address;
  /** The real name of the database host, for its certificate. Null = not known. */
  serverName: string | null;
  /** Not connected yet. Only sockets made here are let through the port. */
  socket(): Socket;
  connect(): Promise<Socket>;
  /** For a port that is open to others: passes this connection on. */
  lead(theirs: Socket): Promise<void>;
  /** Where it goes in or was looked up last. A new pod after a release is another one. */
  readonly place: { pod: string; container: string | null } | null;
  /** What the last connection through it failed with, when the way was the reason. */
  problem: KubeError | null;
  /** That failed for a reason another way may not have: takes that one. False = there is none. */
  another(signal?: AbortSignal): Promise<boolean>;
  /** It can't come back and is closed. The text is for the user. */
  onLost(tell: (message: string) => void): void;
  close(): Promise<void>;
}

const USUAL: Record<DbKind, number> = { postgres: 5432, mysql: 3306, sqlserver: 1433, sqlite: 0 };

/** What the databases need of Kubernetes. It only reads, forwards a port, and runs our helper in a pod while connected; nothing in a cluster is changed. */
export class Kube {
  /** Also for the page Servers (servers/clusters.ts). */
  readonly kubectl: Kubectl;
  private readonly tunnels = new Set<Tunnel>();

  constructor(options: { program?: string | undefined; env?: NodeJS.ProcessEnv; more?: string } = {}) {
    this.kubectl = new Kubectl(options);
  }

  async contexts(signal?: AbortSignal): Result<"kube.contexts"> {
    // This table has no keys or tokens in it, the settings themselves do.
    const r = await this.kubectl.run(["config", "get-contexts"], null, { signal });
    if (r.code !== 0) throw new KubeError("other", "Your Kubernetes settings can't be read. Check in a terminal that kubectl works, then try again.");
    return readContexts(r.stdout);
  }

  async namespaces({ context }: Params<"kube.namespaces">, signal?: AbortSignal): Result<"kube.namespaces"> {
    const place = { context: checkContext(context) };
    try {
      const names = await this.kubectl.ask(["get", "--request-timeout=20s", "namespaces", "--output=name"], place, signal);
      return { namespaces: names.split("\n").filter((n) => n !== "").map((n) => n.replace(/^namespace\//, "")) };
    } catch (err) {
      if (!(err instanceof KubeError && err.why === "denied")) throw err;
      const own = (await this.contexts(signal)).contexts.find((c) => c.name === context)?.namespace;
      return { namespaces: own ? [own] : [] };
    }
  }

  async targets(p: Params<"kube.targets">, signal?: AbortSignal): Result<"kube.targets"> {
    return { targets: await listTargets(this.kubectl, placeOf(p), signal) };
  }

  async variables({ target, container, ...p }: Params<"kube.variables">, signal?: AbortSignal): Result<"kube.variables"> {
    const place = placeOf(p);
    const found = await findPod(this.kubectl, place, targetOf(target), signal);
    return { variables: await listVariables(this.kubectl, place, container === null ? likelyContainer(found) : containerOf(found, container), found.pod?.metadata.name ?? null, signal) };
  }

  async open(want: Wanted, signal?: AbortSignal): Promise<Tunnel> {
    try {
      return await this.make(want, signal);
    } catch (err) {
      // What it was in the middle of fails in its own way when it is stopped.
      throw signal?.aborted ? stopped() : err;
    }
  }

  async close(): Promise<void> {
    await Promise.all([...[...this.tunnels].map((t) => t.close()), this.kubectl.close()]);
  }

  private async make({ way, kind, mayHelp = true, onStep = () => {}, ...fields }: Wanted, signal?: AbortSignal): Promise<Tunnel> {
    const place = placeOf(way);
    const target = targetOf(way.target);
    onStep("cluster");
    const first = await findPod(this.kubectl, place, target, signal);
    onStep("pod");
    const asked = Object.values(fields).flatMap((v) => (v?.from === "pod" ? [v.name] : []));
    const container = containerOf(first, way.container, asked);
    if (asked.length > 0) onStep("values");
    const values = await readValues(fields, new Reader(this.kubectl, place, container, first.pod === null ? null : checkName(first.pod.metadata.name), signal));
    if (fields.host?.from === "pod" && values.host === null) throw new AppError("bad_request", `The variable "${fields.host.name}" of the pod holds no host. Choose another one for the host in this connection, or type it.`);
    const usual = USUAL[values.kind ?? kind];
    let at: Tunnel["place"] = first.pod === null ? null : { pod: first.pod.metadata.name, container: container.name };
    const { ways, port, serverName } = await this.waysTo({ way, place, target, first, container: container.name, host: values.host, port: values.port, usual, mayHelp, onStep, onPlace: (p) => (at = p) }, signal);

    let tell: ((message: string) => void) | null = null;
    let lostWhy: string | null = null;
    const onLost = (why: AppError) => {
      door.close(why);
      this.tunnels.delete(tunnel);
      void route.close();
      lostWhy = why.message;
      tell?.(why.message);
    };
    const onProblem = (why: KubeError) => void (tunnel.problem = why);
    let route = ways.shift()!(onLost, onProblem);
    const door: Door = new Door((theirs, mine) =>
      route.lead(theirs, mine).catch((err: unknown) => {
        if (err instanceof KubeError) onProblem(err);
        throw err;
      }),
    );
    /** Null = the next way is open. Otherwise what to tell: why the likely way failed says most, unless the next got further. */
    const next = async (why: unknown, signal?: AbortSignal): Promise<unknown> => {
      if (!(why instanceof KubeError) || !OTHER_WAY.has(why.why) || ways.length === 0) return why;
      await route.close();
      route = ways.shift()!(onLost, onProblem);
      try {
        await route.start(signal);
        return null;
      } catch (err) {
        if (signal?.aborted) throw err;
        return err instanceof KubeError && (err.why === "database" || err.why === "ask") ? err : why;
      }
    };
    const tunnel: Tunnel = {
      host: HERE,
      port: 0,
      values: { ...values, port },
      serverName,
      get place() {
        return at;
      },
      problem: null,
      socket: () => door.socket(),
      connect: () => door.connect(),
      lead: (theirs) => route.lead(theirs, theirs),
      another: async (signal) => {
        const why = await next(tunnel.problem, signal);
        tunnel.problem = why as KubeError | null;
        return why === null;
      },
      onLost: (t) => {
        tell = t;
        if (lostWhy !== null) t(lostWhy);
      },
      close: async () => {
        this.tunnels.delete(tunnel);
        door.close();
        await route.close();
      },
    };
    this.tunnels.add(tunnel);
    try {
      try {
        await route.start(signal);
      } catch (err) {
        const why = signal?.aborted ? err : await next(err, signal);
        if (why !== null) throw why;
      }
      await door.listen();
      if (signal?.aborted) throw stopped();
      tunnel.port = door.port;
      return tunnel;
    } catch (err) {
      await tunnel.close();
      throw err;
    }
  }

  /**
   * Where the database is, by what the pod itself uses, and the ways there, the likely one first. A port is forwarded
   * when it runs in the cluster, which needs nothing in the container; everything else goes through our helper in the pod.
   */
  private async waysTo({ way, place, target, first, container, host, port, usual, mayHelp, onStep, onPlace }: { way: KubeWay; place: InNamespace; target: KubeWay["target"]; first: Found; container: string; host: string | null; port: number | null; usual: number; mayHelp: boolean; onStep: (step: DbStep["id"]) => void; onPlace: (at: NonNullable<Tunnel["place"]>) => void }, signal?: AbortSignal): Promise<{ ways: MakeWay[]; port: number; serverName: string | null }> {
    // The pod just found is taken for the first connection, later ones look again.
    let fresh: Found | null = first;
    const look = async (s?: AbortSignal) => {
      const found = fresh ?? (await findPod(this.kubectl, place, target, s));
      fresh = null;
      if (found.pod === null) throw notReady(target.name);
      return found;
    };
    /** `there` = another service of the cluster. `asIs` = the port is the one in the pod. */
    const forward = (port: number, there: { place: InNamespace; target: KubeWay["target"] } | null = null, asIs = false): MakeWay => (onLost, onProblem) => {
      const pick = async (s?: AbortSignal) => {
        const found = there === null ? await look(s) : await findPod(this.kubectl, there.place, there.target, s);
        if (found.pod === null) throw notReady((there?.target ?? target).name);
        onStep("port");
        onPlace({ pod: found.pod.metadata.name, container: null });
        return { pod: checkName(found.pod.metadata.name), port: asIs ? port : podPort(found, port) };
      };
      return new Forward(this.kubectl, there?.place ?? place, pick, onLost, onProblem);
    };
    const through = (to: { host: string; port: number }): MakeWay => {
      checkHost(to.host);
      return (onLost, onProblem) => new Helped(this.kubectl, place, async (s) => {
        const found = await look(s);
        if (!mayHelp) throw new KubeError("ask", `This is production. To reach the database, a small helper of Z7 Code runs in a pod of "${target.name}" while you are connected. It only passes your connection on, keeps nothing there, and ends when you disconnect.`);
        onStep("helper");
        return helperPlaces(found, container).map((p) => ({ pod: checkName(p.pod), container: p.container }));
      }, to, onLost, onProblem, (at) => (onPlace(at), onStep("port")));
    };

    const own = target.kind === "service" ? `${target.name}.${place.namespace}.svc` : null;
    if (way.how === "through" && host === null) throw new AppError("bad_request", "The host of the database is missing. Type it in this connection, or choose the variable of the pod that holds it.");
    if (host === null || way.how === "forward") {
      const to = port ?? likelyPort(first, usual);
      return { ways: [forward(to)], port: to, serverName: host ?? own };
    }
    if (host.startsWith("/")) throw new AppError("bad_request", "This pod talks to the database through a file and not over the network, so its host can't be used here. Type the host of the database in this connection; for a helper beside the app that is 127.0.0.1.");
    const to = { host, port: port ?? usual };
    if (way.how === "through") return { ways: [through(to)], port: to.port, serverName: host };
    // In the pod itself, maybe in a container beside the app.
    if (/^(localhost|127\.[\d.]+|::1|0\.0\.0\.0)$/i.test(host)) return { ways: [forward(to.port, null, true)], port: to.port, serverName: host };
    const name = inCluster(checkHost(host), place.namespace);
    const service = name === null ? null : await findService(this.kubectl, { context: place.context, namespace: name.namespace }, name.service, signal);
    if (name === null || !service?.pods) return { ways: [through(to)], port: to.port, serverName: service?.elsewhere ?? host };
    const there: KubeWay["target"] = name.pod === null ? { kind: "service", name: name.service } : { kind: "pod", name: name.pod };
    return { ways: [forward(to.port, { place: { context: place.context, namespace: name.namespace }, target: there }), through(to)], port: to.port, serverName: host };
  }
}

type InNamespace = Place & { namespace: string };
type MakeWay = (onLost: (why: AppError) => void, onProblem: (why: KubeError) => void) => Way;
/** What is wrong with one way and not with another. */
const OTHER_WAY = new Set<Why>(["denied", "program", "port", "gone", "other"]);

/** Nobody chose one: the one that knows most about a database. */
function likelyContainer(found: Found): Container {
  const knows = (c: Container) => (c.env ?? []).filter((e) => likeOf(e.name) !== null).length;
  return containersOf(found).sort((a, b) => knows(b) - knows(a))[0]!;
}

const placeOf = ({ context, namespace }: { context: string; namespace: string }): InNamespace => ({ context: checkContext(context), namespace: checkNamespace(namespace) });

function targetOf({ kind, name }: KubeWay["target"]): KubeWay["target"] {
  if (!["service", "deployment", "statefulset", "pod"].includes(kind)) throw new AppError("bad_request", "Choose a pod, a service or a deployment for this connection.");
  return { kind, name: checkName(name) };
}

async function readValues(fields: Omit<Wanted, "way" | "kind" | "mayHelp" | "onStep">, reader: Reader): Promise<Address> {
  const read = new Map<string, string>();
  const names = new Set(Object.values(fields).flatMap((v) => (v?.from === "pod" ? [v.name] : [])));
  await Promise.all([...names].map(async (name) => read.set(name, await reader.read(name))));
  let whole: Address | null = null;
  const one = (part: "host" | "port" | "user" | "password" | "database"): string | null => {
    const v = fields[part] as DbValue | { from: "typed"; value: null } | null;
    if (v === null) return null;
    if (v.from === "typed") return v.value === null || v.value === "" ? null : v.value;
    const text = read.get(v.name)!;
    const address = readAddress(text);
    if (address === null) return part === "password" || text === "" ? text || null : text.trim();
    whole ??= address;
    if (address[part] === null) return null;
    return String(address[part]);
  };
  const [host, portText, user, password, database] = [one("host"), one("port"), one("user"), one("password"), one("database")];
  const rest = whole as Address | null;
  // "db.example.com:5432" in one variable.
  const place = host === null ? null : hostAndPort(host);
  if (portText !== null && portOf(portText) === null) throw new AppError("bad_request", "The port is not a number from 1 to 65535. Check it in this connection, or choose another variable.");
  const signsIn = user ?? rest?.user ?? null;
  const { user: named, port: portNamed } = fields;
  // The database would only say that nobody has this name.
  if (named?.from === "pod" && signsIn !== null && /^\d+$/.test(signsIn) && (/PORT$/i.test(named.name) || (portNamed?.from === "pod" && portNamed.name === named.name) || signsIn === portText?.trim())) throw new AppError("bad_request", `The user is set to ${named.name}, which holds the port. Choose the variable with the user name.`);
  return {
    kind: rest?.kind ?? null,
    host: place?.host ?? rest?.host ?? null,
    port: portOf(portText) ?? place?.port ?? rest?.port ?? null,
    user: signsIn,
    password: password ?? (fields.password === null ? (rest?.password ?? null) : null),
    database: database ?? rest?.database ?? null,
  };
}

/** The table of `kubectl config get-contexts`. Columns are told apart by where their titles stand: names can hold spaces. */
export function readContexts(table: string): Awaited<Result<"kube.contexts">> {
  const [head = "", ...lines] = table.split("\n");
  const at = ["CURRENT", "NAME", "CLUSTER", "AUTHINFO", "NAMESPACE"].map((t) => (t === "NAME" ? head.search(/\bNAME\b/) : head.indexOf(t)));
  if (at.some((n) => n < 0)) return { contexts: [], current: null };
  let current: string | null = null;
  const contexts = lines.filter((l) => l.trim() !== "").map((l) => {
    const [mark, name, cluster, , namespace] = at.map((from, i) => l.slice(from, at[i + 1]).trim());
    if (mark === "*") current = name!;
    return { name: name!, cluster: cluster!, namespace: namespace || null };
  });
  return { contexts, current };
}
