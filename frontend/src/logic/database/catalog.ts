import type { DbNames, DbTable } from "../../../../shared/database.ts";
import { plainError } from "../errors.ts";
import type { WsClient } from "../../rpc/socket.ts";
import type { Databases, Loaded, Objects } from "./tree.ts";

const NOT_YET: Loaded<never> = { data: null, error: null, busy: false };

/** What is in the databases, as far as it was looked at. Shared by the tree, the editor and the tables. */
export class Catalog {
  private readonly client: Pick<WsClient, "request">;
  private readonly kept = new Map<string, Loaded<unknown>>();
  private readonly coming = new Map<string, Promise<unknown>>();
  private readonly listeners = new Set<() => void>();
  private count = 0;
  constructor(client: Pick<WsClient, "request">) {
    this.client = client;
  }
  onChange = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  version = (): number => this.count;

  private put(key: string, now: Loaded<unknown>) {
    this.kept.set(key, now);
    this.count++;
    for (const l of this.listeners) l();
  }
  private see<T>(key: string): Loaded<T> {
    return (this.kept.get(key) as Loaded<T> | undefined) ?? NOT_YET;
  }
  /** Null = it did not come; why stands in `see`. The old one stays until the new one is there. */
  private load<T>(key: string, ask: () => Promise<T>, again: boolean): Promise<T | null> {
    const there = this.coming.get(key) as Promise<T | null> | undefined;
    if (there) return there;
    const now = this.see<T>(key);
    if (now.data !== null && !again) return Promise.resolve(now.data);
    const work: Promise<T | null> = ask().then(
      (data) => (this.coming.get(key) === work && (this.coming.delete(key), this.put(key, { data, error: null, busy: false })), data),
      (err: unknown) => (this.coming.get(key) === work && (this.coming.delete(key), this.put(key, { data: now.data, error: plainError(err), busy: false })), null),
    );
    this.coming.set(key, work);
    this.put(key, { ...now, error: null, busy: true });
    return work;
  }

  databasesOf = (id: string): Loaded<Databases> => this.see(`${id}|databases`);
  loadDatabases = (id: string, again = false) => this.load<Databases>(`${id}|databases`, () => this.client.request("db.tree", { id }), again);
  objectsOf = (id: string, database: string | null): Loaded<Objects> => this.see(`${id}|${database ?? ""}|objects`);
  loadObjects = (id: string, database: string | null, again = false) => this.load<Objects>(`${id}|${database ?? ""}|objects`, () => this.client.request("db.objects", { id, database }), again);
  namesOf = (id: string, database: string | null): Loaded<DbNames> => this.see(`${id}|${database ?? ""}|names`);
  loadNames = (id: string, database: string | null, again = false) => this.load<DbNames>(`${id}|${database ?? ""}|names`, () => this.client.request("db.names", { id, database }), again);
  tableOf = (id: string, database: string | null, schema: string | null, name: string): Loaded<DbTable> => this.see(`${id}|${database ?? ""}|t|${schema ?? ""}|${name}`);
  loadTable = (id: string, database: string | null, schema: string | null, name: string, again = false) => this.load<DbTable>(`${id}|${database ?? ""}|t|${schema ?? ""}|${name}`, () => this.client.request("db.table", { id, database, schema, name }), again);

  /** It was changed: what is on the screen is asked for again, the rest is forgotten. */
  changed(id: string, database?: string | null) {
    for (const [key, { data }] of [...this.kept]) {
      const [of, db, what, schema, name] = key.split("|");
      if (of !== id) continue;
      if (db === "databases") {
        if (data !== null) void this.loadDatabases(id, true);
      } else if (database !== undefined && db !== (database ?? "")) continue;
      else if (what === "objects" && data !== null) void this.loadObjects(id, db || null, true);
      else if (what === "names" && data !== null) void this.loadNames(id, db || null, true);
      else if (what === "t" && data !== null) void this.loadTable(id, db || null, schema || null, name!, true);
      else this.kept.delete(key);
    }
  }
  forget(id: string) {
    for (const key of [...this.kept.keys(), ...this.coming.keys()]) if (key.startsWith(`${id}|`)) (this.kept.delete(key), this.coming.delete(key));
    this.count++;
    for (const l of this.listeners) l();
  }
}
