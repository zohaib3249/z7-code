import type { DbConnection, DbFields, DbGiven, DbKind, DbMay, DbStage, DbValue, KubeVariable } from "../../../../shared/database.ts";
import { choices } from "../pick.ts";

export const KINDS: Record<DbKind, string> = { postgres: "PostgreSQL", mysql: "MySQL or MariaDB", sqlite: "SQLite", sqlserver: "SQL Server" };
export const STAGES: Record<DbStage, string> = { local: "local", dev: "dev", qa: "qa", prod: "prod" };
export const MAYS: Record<DbMay, string> = { read: "Read only", ask: "Ask before each change", change: "Change without asking" };
export const ENCRYPTS: Record<DbFields["encrypt"], string> = { auto: "Automatic", yes: "Always", checked: "Always, and check who answers", no: "Never" };
export const PORTS: Record<DbKind, string> = { postgres: "5432", mysql: "3306", sqlserver: "1433", sqlite: "" };
export const kindChoices = choices(KINDS);

/** One value in the form, while it is written. */
export interface Written { from: "typed" | "pod"; value: string; name: string }
export type ValueName = "host" | "port" | "user" | "password" | "database";
export const VALUES: Record<ValueName, string> = { host: "Host", port: "Port", user: "User", password: "Password", database: "Database" };
export const VALUE_NAMES = Object.keys(VALUES) as ValueName[];

export interface Form {
  name: string;
  kind: DbKind;
  stage: DbStage;
  may: DbMay;
  /** Picked by hand: another stage does not change it any more. */
  mayPicked: boolean;
  /** Also by hand: the name of a cluster does not change it any more. */
  stagePicked: boolean;
  by: "direct" | "kube";
  context: string;
  namespace: string;
  target: { kind: "service" | "deployment" | "statefulset" | "pod"; name: string } | null;
  container: string | null;
  /** Found out by itself; only kept when somebody set it another way. */
  how: "auto" | "forward" | "through";
  file: string;
  values: Record<ValueName, Written>;
  /** There is one in the Keychain. */
  hasPassword: boolean;
  /** The password was found on this computer. It isn't here, only what the server knows it by. */
  found: string | null;
  encrypt: DbFields["encrypt"];
  openPort: boolean;
}

const typed = (value = ""): Written => ({ from: "typed", value, name: "" });
export const newForm = (): Form => ({ name: "", kind: "postgres", stage: "local", may: "ask", mayPicked: false, stagePicked: false, by: "direct", context: "", namespace: "", target: null, container: null, how: "auto", file: "", values: { host: typed(), port: typed(), user: typed(), password: typed(), database: typed() }, hasPassword: false, found: null, encrypt: "auto", openPort: false });

export function formOf({ fields: f, hasPassword }: DbConnection): Form {
  const value = (v: DbValue | { from: "typed"; value: null } | null): Written => (v?.from === "pod" ? { from: "pod", value: "", name: v.name } : typed(v?.value ?? ""));
  const { way } = f;
  const start = newForm();
  return {
    ...start, name: f.name, kind: f.kind, stage: f.stage, may: f.may, mayPicked: true, stagePicked: true, by: way.by, file: f.file ?? "", hasPassword, encrypt: f.encrypt, openPort: f.openPort === true,
    ...(way.by === "kube" && { context: way.context, namespace: way.namespace, target: way.target, container: way.container, how: way.how }),
    values: { host: value(f.host), port: value(f.port), user: value(f.user), password: value(f.password), database: value(f.database) },
  };
}

export const withStage = (form: Form, stage: DbStage): Form => ({ ...form, stage, may: form.mayPicked ? form.may : stage === "prod" ? "read" : "ask" });

/** What the name of a cluster says about it. A wrong "prod" only makes it safer. */
export function stageOf(context: string): DbStage | null {
  const has = (words: string) => new RegExp(`(^|[^a-z])(${words})([^a-z]|$)`, "i").test(context);
  return has("prod|production|prd|live") ? "prod" : has("qa|test|testing|uat|stage|staging|stg") ? "qa" : has("dev|develop|development") ? "dev" : null;
}
export const withContext = (form: Form, context: string): Form => ({ ...(form.stagePicked ? form : withStage(form, stageOf(context) ?? form.stage)), context });

/** `problem` = what is missing, in words. */
export function fieldsOf(form: Form): { fields: DbGiven } | { problem: string; at: string } {
  const no = (at: string, problem: string) => ({ problem, at });
  if (form.name.trim() === "") return no("name", "Give the connection a name.");
  const base = { name: form.name.trim(), kind: form.kind, stage: form.stage, may: form.may };
  if (form.kind === "sqlite") {
    if (form.file.trim() === "") return no("file", "Pick the file of the database.");
    return { fields: { ...base, way: { by: "direct" }, file: form.file.trim(), host: null, port: null, user: null, password: null, database: null, encrypt: "no" } };
  }
  const kube = form.by === "kube";
  if (kube && !form.context) return no("context", "Pick a cluster.");
  if (kube && !form.namespace) return no("namespace", "Pick a namespace.");
  if (kube && !form.target) return no("target", "Pick the database, or an app that uses it.");
  const value = (name: ValueName): DbValue | null => {
    const v = form.values[name];
    if (kube && v.from === "pod") return v.name ? { from: "pod", name: v.name } : null;
    return v.value.trim() === "" ? null : { from: "typed", value: name === "password" ? v.value : v.value.trim() };
  };
  // One of them can be an address with everything in it; then the rest may stay empty.
  const fromPod = kube && VALUE_NAMES.some((name) => value(name)?.from === "pod");
  // Through Kubernetes, no host means it runs in that pod itself.
  if (!kube && value("host") === null) return no("host", "Say where the database is: a name or a number like 127.0.0.1.");
  const port = form.values.port;
  if (port.from === "typed" && port.value.trim() !== "" && !(/^\d+$/.test(port.value.trim()) && Number(port.value) > 0 && Number(port.value) < 65536)) return no("port", "The port is a number between 1 and 65535.");
  if (value("user") === null && !fromPod) return no("user", "Say which user signs in.");
  return {
    fields: {
      ...base,
      way: kube ? { by: "kube", context: form.context, namespace: form.namespace, target: form.target!, container: form.container, how: form.how } : { by: "direct" },
      file: null,
      host: value("host"),
      port: value("port") ?? (fromPod ? null : { from: "typed", value: PORTS[form.kind] }),
      user: value("user"),
      password: value("password") ?? (form.found !== null && !kube ? { from: "found", id: form.found } : form.hasPassword ? { from: "typed", value: null } : null),
      database: value("database"),
      encrypt: form.encrypt,
      ...(kube && form.openPort && { openPort: true }),
    },
  };
}

const HINTS: Record<DbKind, RegExp> = { postgres: /pg|postgres|psql/i, mysql: /mysql|maria/i, sqlserver: /mssql|sqlserver|sql_server/i, sqlite: /^$/ };
const score = (v: KubeVariable, kind: DbKind) => (HINTS[kind].test(v.name) ? 4 : 0) + (/^(DB|DATABASE)_|_(DB|DATABASE)_/i.test(v.name) ? 2 : 0) - (/redis|rabbit|mongo|smtp|mail|kafka|elastic|admin|root|replica|read_?only|test/i.test(v.name) ? 5 : 0);
/** The variable that most likely holds it: by what it looks like, then one that names this kind of database. */
export function guess(variables: readonly KubeVariable[], name: ValueName, kind: DbKind): string | null {
  const [best] = variables.filter((v) => v.like === name).sort((a, b) => score(b, kind) - score(a, kind) || a.name.length - b.name.length);
  return best && score(best, kind) > -5 ? best.name : null;
}
/** Fills in what nobody wrote or picked yet. */
export function guessed(form: Form, variables: readonly KubeVariable[]): Form {
  const values = { ...form.values };
  for (const name of VALUE_NAMES) {
    const now = values[name];
    if (now.value !== "" || now.name !== "" || (name === "password" && form.hasPassword)) continue;
    const found = guess(variables, name, form.kind);
    if (found) values[name] = { from: "pod", value: "", name: found };
  }
  // "postgres://…" holds all of them: it stands for the host, and the rest is taken from it.
  const address = variables.filter((v) => v.like === "url").sort((a, b) => score(b, form.kind) - score(a, form.kind))[0];
  if (values.host.value === "" && values.host.name === "" && address && score(address, form.kind) > -5) values.host = { from: "pod", value: "", name: address.name };
  return { ...form, values };
}

const SAYS: [RegExp, ValueName][] = [[/PORT$/i, "port"], [/(PASSWORD|PASSWD|PWD)$/i, "password"], [/(HOST|HOSTNAME)$/i, "host"], [/(USER|USERNAME|USER_NAME)$/i, "user"], [/(DB|DATABASE)_?NAME$/i, "database"]];
const WHAT: Record<ValueName, string> = { host: "host", port: "port", user: "user name", password: "password", database: "name of the database" };
/** What to look at again before it is tried. It never keeps anybody from saving. `variables` null = not known (yet). */
export function doubt(values: Form["values"], name: ValueName, variables: readonly KubeVariable[] | null): string | null {
  const v = values[name];
  const like = (n: string) => variables?.find((k) => k.name === n)?.like ?? SAYS.find(([sign]) => sign.test(n))?.[1] ?? null;
  if (v.from === "pod" && v.name !== "") {
    const says = like(v.name);
    if (says === "url") return null;
    if (says !== null && says !== name) return `By its name, ${v.name} holds the ${WHAT[says]}. Choose the variable with the ${WHAT[name]}.`;
    const other = VALUE_NAMES.find((n) => n !== name && values[n].from === "pod" && values[n].name === v.name);
    return other && says !== name ? `${v.name} is also chosen for the ${WHAT[other]}. Check which of the two is right.` : null;
  }
  // An address holds the user too.
  const address = VALUE_NAMES.some((n) => values[n].from === "pod" && like(values[n].name) === "url");
  if (name !== "user" || v.value.trim() !== "" || v.name !== "" || variables === null || variables.length === 0 || address) return null;
  return guess(variables, "user", "postgres") === null ? "No variable of the pod looks like a user name. Choose the right one, or type the user." : "No user is given. Choose the variable with the user name, or type it.";
}
/** Another app or pod was picked: names it does not have are let go, as far as they are still the ones from before. */
export const withoutMissing = (form: Form, before: Form["values"], variables: readonly KubeVariable[]): Form => ({
  ...form,
  values: Object.fromEntries(VALUE_NAMES.map((n) => {
    const v = form.values[n];
    return [n, v.from === "pod" && v.name !== "" && v.name === before[n].name && !variables.some((k) => k.name === v.name) ? typed() : v];
  })) as Form["values"],
});

/** In one line, without a password: "127.0.0.1:5432", "~/shop.db", "orders-db in staging". */
export function whereText({ kind, way, host, port, file }: DbFields): string {
  if (kind === "sqlite") return file ?? "";
  if (way.by === "kube") return `${way.how === "through" ? "through " : ""}${way.target.name} in ${way.namespace}`;
  return `${host?.from === "typed" ? host.value : ""}${port?.from === "typed" ? `:${port.value}` : ""}`;
}
