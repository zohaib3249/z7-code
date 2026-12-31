import type { DatabaseMethods, DbEdit, DbFilter, DbGiven, DbTask } from "../../../shared/database.ts";
import { fields, reload, textOf } from "../skills/methods.ts";
import type { MethodRegistry } from "../ws/methods.ts";
import type { Databases } from "./databases.ts";

const MAX_SQL = 2_000_000;
const orNull = (value: unknown, max?: number): string | null => (value === null || value === undefined ? null : textOf(value, max));
const numberOf = (value: unknown): number => {
  if (typeof value !== "number" || !Number.isFinite(value)) throw reload();
  return value;
};
const listOf = (value: unknown, max: number): unknown[] => {
  if (!Array.isArray(value) || value.length > max) throw reload();
  return value;
};
const objectOf = (value: unknown): Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw reload();
  return value as Record<string, unknown>;
};
/** Column → value. */
const valuesOf = (value: unknown): Record<string, string | null> => Object.fromEntries(Object.entries(objectOf(value)).map(([name, v]) => [textOf(name), orNull(v, 20_000_000)]));
const oneOf = <T extends string>(value: unknown, ...all: T[]): T => {
  if (!all.includes(value as T)) throw reload();
  return value as T;
};
const at = (params: unknown) => ({ id: textOf(fields(params).id), database: orNull(fields(params).database) });
const formOf = (value: unknown): DbGiven => {
  const form = objectOf(value);
  objectOf(form.way);
  return form as unknown as DbGiven;
};
const typedOf = (params: unknown) => (typeof fields(params).typed === "string" ? { typed: textOf(fields(params).typed) } : {});
function editOf(value: unknown): DbEdit {
  const { do: what, key, set, was: before } = objectOf(value);
  const was = before === undefined || before === null ? {} : { was: valuesOf(before) };
  if (what === "insert") return { do: what, set: valuesOf(set) };
  if (what === "delete") return { do: what, key: valuesOf(key), ...was };
  return { do: oneOf(what, "update"), key: valuesOf(key), set: valuesOf(set), ...was };
}
/** Texts, yes or no, and lists of them: more is in no task. */
function taskOf(value: unknown): DbTask {
  const isFine = (v: unknown, deep = 0): boolean => v === null || v === undefined || typeof v === "boolean" || (typeof v === "string" && v.length <= 5_000) || (deep < 3 && typeof v === "object" && Object.values(v).length <= 1_000 && Object.values(v).every((x) => isFine(x, deep + 1)));
  const task = objectOf(value);
  if (!isFine(task) || typeof task.do !== "string") throw reload();
  const wants: Record<string, "text" | "list"> = { name: "text", table: "text", to: "text", login: "text", columns: "list", memberOf: "list", may: "list" };
  for (const [name, kind] of Object.entries(wants)) if (task[name] !== undefined && (kind === "text" ? typeof task[name] !== "string" : !Array.isArray(task[name]))) throw reload();
  return task as unknown as DbTask;
}

/** All for the user's own page: an agent gets no way to a database through the app. */
export function registerDatabaseMethods(registry: MethodRegistry, dbs: Databases): void {
  const own: (keyof DatabaseMethods)[] = [];
  const add = <M extends keyof DatabaseMethods>(name: M, handler: (params: unknown) => DatabaseMethods[M]["result"] | Promise<DatabaseMethods[M]["result"]>) => {
    own.push(name);
    registry.register(name, handler as never);
  };
  const { connections, runs, kube } = dbs;
  const idOf = (params: unknown) => textOf(fields(params).id);

  add("db.list", () => ({ connections: connections.list() }));
  add("db.save", (params) => dbs.save({ id: orNull(fields(params).id), fields: formOf(fields(params).fields) }));
  add("db.remove", async (params) => (await dbs.remove({ id: idOf(params) }), {}));
  add("db.try", (params) => dbs.try({ id: orNull(fields(params).id), fields: formOf(fields(params).fields), yes: fields(params).yes === true }));
  const findId = (params: unknown) => textOf(fields(params).findId, 100);
  add("db.findHere", (params) => dbs.finder.here(findId(params)));
  add("db.findInFiles", (params) => dbs.finder.inFiles(findId(params), orNull(fields(params).folder, 4_000)));
  add("db.stopFind", (params) => (dbs.finder.stop(findId(params)), {}));
  add("db.findSignIn", (params) => dbs.finder.signIn(findId(params), idOf(params)));
  add("db.endFind", (params) => (dbs.finder.end(findId(params)), {}));
  add("db.connect", (params) => connections.connect(idOf(params), fields(params).yes === true));
  add("db.disconnect", (params) => (dbs.talks.stopAll(idOf(params)), connections.disconnect(idOf(params))));

  add("db.databases", (params) => dbs.databases({ id: idOf(params) }));
  add("db.about", (params) => connections.about(idOf(params)));
  add("db.tree", (params) => dbs.tree({ id: idOf(params) }));
  add("db.show", (params) => (dbs.show({ ...at(params), names: listOf(fields(params).names, 20_000).map((n) => textOf(n)) }), {}));
  add("db.objects", (params) => dbs.objects(at(params)));
  add("db.names", (params) => dbs.names(at(params)));
  add("db.table", (params) => dbs.table({ ...at(params), schema: orNull(fields(params).schema), name: textOf(fields(params).name) }));
  add("db.source", (params) => dbs.source({ ...at(params), schema: orNull(fields(params).schema), name: textOf(fields(params).name), kind: oneOf(fields(params).kind, "table", "view", "materialized", "function", "procedure", "sequence", "type", "trigger") }));

  add("db.run", (params) => {
    const { tab, sql, yes, typed, limit } = fields(params);
    return runs.start({ ...at(params), schema: orNull(fields(params).schema), tab: textOf(tab), sql: textOf(sql, MAX_SQL), yes: orNull(yes), typed: orNull(typed), limit: numberOf(limit) });
  });
  add("db.wait", (params) => runs.wait(textOf(fields(params).runId)));
  add("db.stop", async (params) => (await runs.stop(textOf(fields(params).runId)), {}));
  add("db.closeTab", async (params) => (await dbs.closeTab(textOf(fields(params).tab)), {}));
  add("db.explain", (params) => dbs.explain({ ...at(params), schema: orNull(fields(params).schema), tab: textOf(fields(params).tab), sql: textOf(fields(params).sql, MAX_SQL) }));

  add("db.rows", (params) => {
    const { schema, table, filters, sort, from, limit } = fields(params);
    return dbs.rows({
      ...at(params),
      schema: orNull(schema),
      table: textOf(table),
      filters: listOf(filters, 50).map((f) => ({ column: textOf(fields(f).column), is: textOf(fields(f).is) as DbFilter["is"], value: textOf(fields(f).value ?? "", 100_000) })),
      sort: listOf(sort, 20).map((s) => ({ column: textOf(fields(s).column), down: fields(s).down === true })),
      from: numberOf(from),
      limit: numberOf(limit),
    });
  });
  add("db.cell", (params) => dbs.cell({ ...at(params), schema: orNull(fields(params).schema), table: textOf(fields(params).table), key: valuesOf(fields(params).key), column: textOf(fields(params).column) }));
  add("db.edit", (params) => dbs.edit({ ...at(params), schema: orNull(fields(params).schema), table: textOf(fields(params).table), edits: listOf(fields(params).edits, 1_001).map(editOf), yes: orNull(fields(params).yes), ...typedOf(params) }));

  add("db.logins", (params) => dbs.logins({ id: idOf(params) }));
  add("db.sessions", (params) => dbs.sessions({ id: idOf(params) }));
  add("db.manage", (params) => dbs.manage({ ...at(params), task: taskOf(fields(params).task), yes: orNull(fields(params).yes), ...typedOf(params) }));

  add("db.export", (params) => dbs.export({ ...at(params), schema: orNull(fields(params).schema), sql: textOf(fields(params).sql, MAX_SQL), as: oneOf(fields(params).as, "csv", "json", "sql"), ...(fields(params).exportId === undefined ? {} : { exportId: textOf(fields(params).exportId) }) }));
  add("db.stopExport", async (params) => (await dbs.stopExport(textOf(fields(params).exportId)), {}));
  add("db.import", (params) => {
    const { schema, table, path, columns, yes } = fields(params);
    return dbs.import({ ...at(params), schema: orNull(schema), table: textOf(table), path: textOf(path, 4_000), columns: listOf(columns, 2_000).map((c) => orNull(c)), yes: orNull(yes), ...typedOf(params) });
  });
  add("db.files", (params) => dbs.files({ path: orNull(fields(params).path, 4_000), like: oneOf(fields(params).like, "sqlite", "csv") }));
  add("db.importLook", (params) => dbs.importLook({ path: textOf(fields(params).path, 4_000) }));

  add("db.saved", () => ({ saved: dbs.saved() }));
  add("db.keep", (params) => {
    const { id, name, about, sql, connectionId, database } = fields(params);
    return dbs.keep({ id: orNull(id), name: textOf(name), ...(about === undefined ? {} : { about: orNull(about, 10_000) ?? "" }), sql: textOf(sql, MAX_SQL), connectionId: orNull(connectionId), database: orNull(database) });
  });
  add("db.forget", (params) => (dbs.forget(idOf(params)), {}));
  add("db.past", (params) => dbs.past({ id: orNull(fields(params).id), text: textOf(fields(params).text), before: orNull(fields(params).before) }));
  add("db.pastSql", (params) => ({ sql: dbs.pastSql(idOf(params)) }));
  add("db.ask", (params) => dbs.talks.start({ ...at(params), talk: textOf(fields(params).talk, 100), text: textOf(fields(params).text, 10_000), sql: orNull(fields(params).sql, 200_000), error: orNull(fields(params).error, 20_000) }));
  add("db.askWait", (params) => dbs.talks.wait(textOf(fields(params).askId), numberOf(fields(params).version)));
  add("db.askStop", (params) => (dbs.talks.stop(textOf(fields(params).askId)), {}));
  add("db.claudeMay", (params) => (dbs.talks.may({ id: idOf(params), talk: textOf(fields(params).talk, 100), may: fields(params).may === true }), {}));

  add("kube.contexts", () => kube.contexts());
  add("kube.namespaces", (params) => kube.namespaces({ context: textOf(fields(params).context) }));
  add("kube.targets", (params) => kube.targets({ context: textOf(fields(params).context), namespace: textOf(fields(params).namespace) }));
  add("kube.variables", (params) => {
    const { context, namespace, target, container } = fields(params);
    return kube.variables({ context: textOf(context), namespace: textOf(namespace), target: { kind: oneOf(fields(target).kind, "service", "deployment", "statefulset", "pod"), name: textOf(fields(target).name) }, container: orNull(container) });
  });
  registry.onlyPage(...own);
}
