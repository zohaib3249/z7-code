import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { API_KINDS, type ApiConnection, type ApiFields, type ApiKind, type ApiModel, serviceOf, SERVICES } from "../../../../shared/apiModels.ts";
import { modelId, type ModelOption } from "../../../../shared/providers.ts";
import { AppError } from "../../lib/errors.ts";
import { KEPT_IN, type Secrets } from "../../lib/keychain.ts";
import { reload } from "../../skills/methods.ts";
import { askModels, checkKey, checkUrl, isModelName } from "./service.ts";

const MAX_NAME = 40;
const MAX_MODELS = 1_000;
/** When the service doesn't say it. Asked for more than it can give, a model refuses, so not too much. */
const USUAL_CONTEXT = 200_000;
const USUAL_OUTPUT = 16_000;
const MOST_OUTPUT = 32_000;

/** What a chat's program is told so that it can use one model. The key only goes into its environment. */
export interface ApiAccess {
  provider: Record<string, unknown>;
  vars: NodeJS.ProcessEnv;
}
export const KEY_VAR = "Z7_MODEL_KEY";
/** OpenCode has all four inside, so nothing is fetched. */
const PACKAGES: Record<ApiKind, string> = { compatible: "@ai-sdk/openai-compatible", openai: "@ai-sdk/openai", anthropic: "@ai-sdk/anthropic", google: "@ai-sdk/google" };

interface Row {
  id: string;
  name: string;
  service: string;
  kind: ApiKind;
  url: string;
  has_key: number;
  is_on: number;
  models_json: string;
  tested_json: string | null;
  updated_at: string;
}

const bad = (message: string) => new AppError("bad_request", message);
const gone = () => new AppError("not_found", "This service is not there any more. It may have been removed in another tab.");
const secretName = (id: string) => `api:${id}`;

/** Services for models that the user reaches with an API key or at an address of their own. */
export class ApiConnections {
  private readonly db: DatabaseSync;
  private readonly secrets: Secrets;
  /** One at a time, so a key and its address never come from two saves. */
  private last: Promise<unknown> = Promise.resolve();
  /** Which models there are may be different now. */
  changed: () => void = () => {};

  constructor(db: DatabaseSync, secrets: Secrets) {
    this.db = db;
    this.secrets = secrets;
  }

  list(): ApiConnection[] {
    return (this.db.prepare("SELECT * FROM api_connections ORDER BY name COLLATE NOCASE, id").all() as unknown as Row[]).map(viewOf);
  }

  /** What chats can pick. */
  models(): ModelOption[] {
    return this.list().flatMap((c) => (c.on ? c.models.map((m): ModelOption => ({ id: modelId("api", `${c.id}/${m.id}`), label: `${m.id} · ${c.name}`, provider: "api", efforts: [], ...(m.context && { context: m.context }) })) : []));
  }

  async look(id: string | null, given: unknown): Promise<{ models: ApiModel[]; says: string | null }> {
    const fields = checkFields(given, false);
    const before = id === null ? null : this.row(id);
    return askModels({ ...fields, key: fields.key ?? (await this.savedKey(before, fields.url)) });
  }

  save(id: string | null, given: unknown, givenModels: unknown): Promise<ApiConnection> {
    return this.inTurn(async () => {
      const { name, service, kind, url, key } = checkFields(given, true);
      const models = checkModels(givenModels);
      const before = id === null ? null : this.row(id);
      const has = key !== null || (await this.savedKey(before, url)) !== null;
      if (!has && serviceOf(service).key === "yes") throw bad(`Type the API key of ${name}.`);
      if (this.list().some((c) => c.id !== id && c.name.toLowerCase() === name.toLowerCase())) throw new AppError("conflict", `There is already one called ${name}. Give this one another name.`);
      // Chats keep it, so it says something to a person; the end makes it no name OpenCode has itself.
      const at = id ?? `${service}-${randomBytes(3).toString("hex")}`;
      if (key !== null) await this.secrets.set(secretName(at), key);
      this.db
        .prepare("INSERT INTO api_connections (id, name, service, kind, url, has_key, models_json, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET name = excluded.name, service = excluded.service, kind = excluded.kind, url = excluded.url, has_key = excluded.has_key, models_json = excluded.models_json, tested_json = NULL, updated_at = excluded.updated_at")
        .run(at, name, service, kind, url, has ? 1 : 0, JSON.stringify(models), stamp());
      this.changed();
      return viewOf(this.row(at));
    });
  }

  /** Asks for its models with what is saved. */
  async test(id: string): Promise<ApiConnection> {
    const row = this.row(id);
    const { models, name } = viewOf(row);
    let tested: { ok: boolean; message: string };
    try {
      const found = await askModels({ kind: row.kind, url: row.url, key: await this.savedKey(row, row.url) });
      const lost = found.models.length === 0 ? [] : models.filter((m) => !found.models.some((f) => sameModel(f.id, m.id))).map((m) => m.id);
      tested = { ok: true, message: found.says !== null ? `${name} answers, but gives no list of its models. Whether the names are right shows in a chat.` : lost.length > 0 ? `It works, but ${name} does not name ${lost.slice(0, 3).join(", ")}${lost.length > 3 ? ` and ${lost.length - 3} more` : ""}. Look at the names again.` : "It works." };
    } catch (err) {
      if (!(err instanceof AppError)) console.error("a service for models could not be tried", err instanceof Error ? err.name : "");
      tested = { ok: false, message: err instanceof AppError ? err.message : "It could not be tried. Try again." };
    }
    // Changed while it was tried: the answer is about the old one.
    this.db.prepare("UPDATE api_connections SET tested_json = ? WHERE id = ? AND updated_at = ?").run(JSON.stringify({ ...tested, at: new Date().toISOString() }), id, row.updated_at);
    this.changed();
    return viewOf(this.row(id));
  }

  turn(id: string, on: boolean): ApiConnection {
    this.row(id);
    this.db.prepare("UPDATE api_connections SET is_on = ? WHERE id = ?").run(on ? 1 : 0, id);
    this.changed();
    return viewOf(this.row(id));
  }

  remove(id: string): Promise<void> {
    return this.inTurn(async () => {
      await this.secrets.remove(secretName(id));
      this.db.prepare("DELETE FROM api_connections WHERE id = ?").run(id);
      this.changed();
    });
  }

  /** Another one when it was changed: a program that runs has the old address and key. */
  versionOf(model: string): string {
    const row = this.find(split(model).id);
    return row === undefined ? "" : `${row.updated_at} ${row.is_on}`;
  }

  /** `model` = "<connection>/<model>". Only this one's key is given: the commands of a chat run beside it. Never log or show it. */
  async access(model: string): Promise<ApiAccess> {
    const { id, name } = split(model);
    const row = this.find(id);
    const pick = "Pick another model for this chat.";
    if (!row) throw new AppError("conflict", `The service of ${name} was removed in Settings. ${pick}`);
    const found = viewOf(row).models.find((m) => m.id === name);
    if (row.is_on !== 1) throw new AppError("conflict", `${row.name} is switched off. Turn it on in Settings, under Providers, or pick another model for this chat.`);
    if (!found) throw new AppError("conflict", `${name} is no longer in the list of ${row.name} in Settings. ${pick}`);
    const key = await this.savedKey(row, row.url);
    const context = found.context ?? USUAL_CONTEXT;
    // A small one would have no room left for the question.
    const output = Math.min(found.output ?? USUAL_OUTPUT, MOST_OUTPUT, Math.max(1_024, Math.floor(context / 4)));
    return {
      provider: { [id]: { npm: PACKAGES[row.kind], name: id, options: { baseURL: row.url, ...(key !== null && { apiKey: `{env:${KEY_VAR}}` }) }, models: { [name]: { limit: { context, output } } } } },
      vars: key === null ? {} : { [KEY_VAR]: key },
    };
  }

  /** Only for the address it was given for: else a key could be sent to somebody else. */
  private async savedKey(row: Row | null, url: string): Promise<string | null> {
    if (row === null || row.has_key !== 1) return null;
    if (row.url !== url) throw bad("The address is another one now. Type the API key again, so it is only sent where you want it.");
    const key = await this.secrets.get(secretName(row.id));
    if (key === null) throw new AppError("conflict", `The API key of ${row.name} is not in ${KEPT_IN} any more. Open Settings, Providers, and type it again.`);
    return key;
  }

  private find(id: string): Row | undefined {
    return this.db.prepare("SELECT * FROM api_connections WHERE id = ?").get(id) as Row | undefined;
  }
  private row(id: string): Row {
    const row = this.find(id);
    if (!row) throw gone();
    return row;
  }
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const next = this.last.then(work, work);
    this.last = next.catch(() => {});
    return next;
  }
}

const split = (model: string) => ({ id: model.slice(0, Math.max(0, model.indexOf("/"))), name: model.slice(model.indexOf("/") + 1) });
/** Ollama: "qwen3" is "qwen3:latest". */
const sameModel = (a: string, b: string) => a === b || a === `${b}:latest`;
const viewOf = (r: Row): ApiConnection => ({ id: r.id, name: r.name, service: r.service, kind: r.kind, url: r.url, hasKey: r.has_key === 1, on: r.is_on === 1, models: JSON.parse(r.models_json) as ApiModel[], tested: r.tested_json === null ? null : (JSON.parse(r.tested_json) as ApiConnection["tested"]) });

let lastStamp = 0;
/** Never twice the same, also within a millisecond. */
function stamp(): string {
  lastStamp = Math.max(Date.now(), lastStamp + 1);
  return new Date(lastStamp).toISOString();
}

/** `named` = also with the name: it is about to be saved. */
function checkFields(given: unknown, named: boolean): ApiFields {
  const f = (typeof given === "object" && given !== null ? given : {}) as Record<string, unknown>;
  if (typeof f.name !== "string" || typeof f.url !== "string" || !(f.key === null || typeof f.key === "string") || !Object.hasOwn(API_KINDS, String(f.kind)) || !SERVICES.some((s) => s.id === f.service)) throw reload();
  const name = f.name.replace(/\s+/g, " ").trim();
  if (named && (name === "" || name.length > MAX_NAME)) throw bad(`Give it a short name, with at most ${MAX_NAME} letters.`);
  return { name, service: f.service as string, kind: f.kind as ApiKind, url: checkUrl(f.url), key: f.key === null || f.key.trim() === "" ? null : checkKey(f.key) };
}

function checkModels(given: unknown): ApiModel[] {
  if (!Array.isArray(given)) throw reload();
  if (given.length === 0) throw bad("Pick at least one model, or type the name of one.");
  if (given.length > MAX_MODELS) throw bad(`Pick at most ${MAX_MODELS} models.`);
  const size = (n: unknown) => (typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : undefined);
  const out = new Map<string, ApiModel>();
  for (const m of given as Record<string, unknown>[]) {
    const id = typeof m?.id === "string" ? m.id.trim() : "";
    if (!isModelName(id)) throw bad(`“${id.slice(0, 60)}” can't be the name of a model. Copy it from the service, without spaces.`);
    const [context, output] = [size(m.context), size(m.output)];
    out.set(id, { id, ...(context && { context }), ...(output && { output }) });
  }
  return [...out.values()];
}
