import type { KubeVariable } from "../../../../shared/database.ts";
import type { Kubectl, Place } from "./kubectl.ts";
import { checkName, checkVariable } from "./names.ts";
import type { Container, EnvEntry } from "./pods.ts";
import { KubeError, problemOf } from "./problems.ts";

const OF_A_DATABASE = /(^|_)(DB|DATABASE|PG|POSTGRES|POSTGRESQL|PSQL|MYSQL|MARIADB|MSSQL|SQLSERVER|SQL|RDS|AURORA|DATASOURCE|JDBC|TYPEORM|SEQUELIZE|SA)(_|$)|DB(_|$)|DATABASE|^PG[A-Z]/;
const OF_ANOTHER_KIND = /REDIS|MONGO|ELASTIC|DYNAMO|INFLUX|CASSANDRA|KAFKA|RABBIT|NEO4J|OPENSEARCH/;
const ROLES: [RegExp, KubeVariable["like"]][] = [
  [/(URL|URI|DSN|CONNECTION_?STRING|CONN_?STR(ING)?)$/, "url"],
  [/(PASSWORD|PASSWD|PASS|PWD|PW)$/, "password"],
  [/(HOST|HOSTNAME|SERVER|ENDPOINT|ADDR|ADDRESS)$/, "host"],
  [/PORT$/, "port"],
  [/(USER|USERNAME|USR|USER_?NAME|LOGIN|UID)$/, "user"],
  [/((DB|DATABASE|SQL)_?NAME|DATABASE|DBNAME|_DB|^DB)$/, "database"],
];

/** What a variable holds, guessed by its name only. */
export function likeOf(name: string): KubeVariable["like"] {
  const plain = name.toUpperCase().replace(/[.-]/g, "_").replace(/_(RO|RW|READ|WRITE|READER|WRITER|PRIMARY|MASTER|REPLICA)$/, "");
  if (!OF_A_DATABASE.test(plain) || OF_ANOTHER_KIND.test(plain)) return null;
  return ROLES.find(([sign]) => sign.test(plain))?.[1] ?? null;
}

/** Their names, never their values: those of a secret are dropped before they get here. */
export async function listVariables(kubectl: Kubectl, place: Place, container: Container, pod: string | null, signal?: AbortSignal): Promise<KubeVariable[]> {
  const found = new Map<string, Omit<KubeVariable, "name" | "like">>();
  let refused: KubeError | null = null;
  let hidden: Omit<KubeVariable, "name" | "like"> | null = null;
  for (const { prefix = "", secretRef, configMapRef } of container.envFrom ?? []) {
    const source = (secretRef ?? configMapRef)?.name;
    if (source === undefined) continue;
    const from = secretRef ? "secret" : "config";
    try {
      const names = await kubectl.ask(["get", "--request-timeout=20s", secretRef ? "secret" : "configmap", checkName(source), '--output=go-template={{range $k,$v := .data}}{{$k}}{{"\\n"}}{{end}}'], place, signal);
      for (const key of names.split("\n")) if (key !== "") found.set(prefix + key, { from, source });
    } catch (err) {
      // One that is not there may be fine for the pod too ("optional").
      if (!(err instanceof KubeError) || (err.why !== "denied" && err.why !== "gone")) throw err;
      if (err.why === "denied") [refused, hidden] = [err, hidden === null ? { from, source } : { from: "secret", source: null }];
    }
  }
  if (hidden !== null && pod !== null) {
    // The container knows its own names. `awk` prints them without the values.
    const r = await kubectl.run(["exec", pod, `--container=${container.name}`, "--", "awk", "BEGIN{for(k in ENVIRON)print k}"], place, { signal });
    const known = new Set((container.env ?? []).map((e) => e.name));
    if (r.code === 0) for (const name of r.stdout.split("\n")) if (name !== "" && !found.has(name) && !known.has(name) && !/^(PATH|HOME|HOSTNAME|PWD|SHLVL|TERM|_|KUBERNETES_\w+|AWK\w+)$/.test(name)) found.set(name, hidden);
  }
  for (const e of container.env ?? []) {
    const ref = e.valueFrom?.secretKeyRef ?? e.valueFrom?.configMapKeyRef;
    found.set(e.name, { from: e.valueFrom?.secretKeyRef ? "secret" : e.valueFrom?.configMapKeyRef ? "config" : "plain", source: ref?.name ?? null });
  }
  if (found.size === 0 && refused !== null) throw refused;
  return [...found].map(([name, v]) => ({ name, ...v, like: likeOf(name) })).sort((a, b) => Number(a.like === null) - Number(b.like === null) || a.name.localeCompare(b.name));
}

/** The values of these variables as the container has them. They only live in what is returned. */
export class Reader {
  private readonly kubectl: Kubectl;
  private readonly place: Place;
  private readonly container: Container;
  /** Null = none is ready. What stands in its setup can still be read. */
  private readonly pod: string | null;
  private readonly signal: AbortSignal | undefined;
  private readonly asked = new Map<string, { keys: Set<string>; values: Promise<Map<string, string>> }>();

  constructor(kubectl: Kubectl, place: Place, container: Container, pod: string | null, signal?: AbortSignal) {
    this.kubectl = kubectl;
    this.place = place;
    this.container = container;
    this.pod = pod;
    this.signal = signal;
  }

  async read(name: string): Promise<string> {
    checkVariable(name);
    const value = (await this.fromSpec(name, this.container.env?.length ?? 0)) ?? (await this.fromContainer(name));
    if (value === null) throw new KubeError("other", `The variable "${name}" is not set in this pod. Choose another one in this connection, or type the value.`);
    return value;
  }

  /** Null = not in the setup of the pod, or not allowed to be read there. A later entry wins, and one can only use those before it. */
  private async fromSpec(name: string, before: number): Promise<string | null> {
    const env = this.container.env ?? [];
    for (let i = before - 1; i >= 0; i -= 1) if (env[i]!.name === name) return this.fromEntry(env[i]!, i);
    for (const { prefix = "", secretRef, configMapRef } of [...(this.container.envFrom ?? [])].reverse()) {
      const source = secretRef ?? configMapRef;
      if (source === undefined || !name.startsWith(prefix)) continue;
      const value = await this.key(secretRef ? "secret" : "configmap", source.name, name.slice(prefix.length));
      if (value !== null) return value;
    }
    return null;
  }

  private async fromEntry({ value, valueFrom }: EnvEntry, index: number): Promise<string | null> {
    if (valueFrom?.secretKeyRef) return this.key("secret", valueFrom.secretKeyRef.name, valueFrom.secretKeyRef.key);
    if (valueFrom?.configMapKeyRef) return this.key("configmap", valueFrom.configMapKeyRef.name, valueFrom.configMapKeyRef.key);
    if (valueFrom) return null;
    // `postgres://$(DB_USER)@…` is filled in by Kubernetes, and `$$` stands for one $.
    let text = "";
    let from = 0;
    for (const m of (value ?? "").matchAll(/\$\$|\$\(([-._A-Za-z0-9]+)\)/g)) {
      text += value!.slice(from, m.index);
      from = m.index + m[0].length;
      if (m[1] === undefined) text += "$";
      else {
        const part = await this.fromSpec(m[1], index);
        // It may be there and only not allowed to be read here: the container knows.
        if (part === null) return null;
        text += part;
      }
    }
    return text + (value ?? "").slice(from);
  }

  /** One value of one secret or config map. Those asked for at the same time come with one call; the others in it are dropped by kubectl. */
  private async key(kind: "secret" | "configmap", source: string, key: string): Promise<string | null> {
    if (!/^[-._A-Za-z0-9]{1,253}$/.test(key)) return null;
    const of = `${kind}/${checkName(source)}`;
    let asked = this.asked.get(of);
    if (!asked) {
      const keys = new Set<string>();
      const values = new Promise((next) => setImmediate(next)).then(() => (this.asked.delete(of), this.keys(kind, source, [...keys])));
      this.asked.set(of, (asked = { keys, values }));
    }
    asked.keys.add(key);
    return (await asked.values).get(key) ?? null;
  }

  private async keys(kind: "secret" | "configmap", source: string, keys: readonly string[]): Promise<Map<string, string>> {
    try {
      const wanted = keys.map((k) => `(eq $k "${k}")`).join(" ");
      const out = await this.kubectl.ask(["get", "--request-timeout=20s", kind, source, `--output=go-template={{range $k,$v := .data}}{{if or ${wanted}}}{{$k}}={{urlquery $v}}{{"\\n"}}{{end}}{{end}}`], this.place, this.signal);
      return new Map(out.split("\n").filter((l) => l.includes("=")).map((l) => {
        const at = l.indexOf("=");
        const value = decodeURIComponent(l.slice(at + 1).trim().replaceAll("+", " "));
        return [l.slice(0, at), kind === "secret" ? Buffer.from(value, "base64").toString("utf8") : value];
      }));
    } catch (err) {
      if (err instanceof KubeError && (err.why === "denied" || err.why === "gone")) return new Map();
      throw err;
    }
  }

  private async fromContainer(name: string): Promise<string | null> {
    if (this.pod === null) throw new KubeError("asleep", `The value of "${name}" is only known to a running pod, and none is ready right now. Wait until it has started, then try again.`);
    const r = await this.kubectl.run(["exec", this.pod, `--container=${this.container.name}`, "--", "printenv", name], this.place, { signal: this.signal });
    if (r.code === 0) return r.stdout.replace(/\r?\n$/, "");
    // `printenv` says nothing when there is no such variable.
    if (r.stderr.replace(/command terminated with (non-zero )?exit code.*|Defaulted container.*/gi, "").trim() === "") return null;
    const problem = problemOf(r.stderr, this.place);
    if (problem.why === "program" || problem.why === "denied") throw new KubeError(problem.why, `The value of "${name}" can't be read: your user may not read it from the cluster, and the container can't show it either. Ask the person who runs the cluster for the right to read it, or type the value in this connection.`);
    throw problem;
  }
}
