import type { ApiKind, ApiModel } from "../../../../shared/apiModels.ts";
import { AppError } from "../../lib/errors.ts";

const TIMEOUT_MS = 15_000;
/** OpenRouter's list has 500 models and is 2 MB long. */
const MAX_BYTES = 20_000_000;

const bad = (message: string) => new AppError("bad_request", message);
/** Of this computer or of the network at home: only there a key may travel in the open. */
export function isNear(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h === "::1") return true;
  if (h.includes(":")) return /^f[cd][0-9a-f]{2}:/.test(h);
  return /^(127|10)(\.\d{1,3}){3}$|^192\.168(\.\d{1,3}){2}$|^172\.(1[6-9]|2\d|3[01])(\.\d{1,3}){2}$/.test(h);
}

/** The address as it is kept: also when the whole one of a request was pasted. */
export function checkUrl(given: string): string {
  const at = URL.parse(given.trim());
  if (!at || !/^https?:$/.test(at.protocol)) throw bad("Type the full address of the service. It starts with https://, or with http:// when it runs on this computer.");
  if (at.username !== "" || at.password !== "") throw bad("The address has a password in it. Take it out and type it as the API key.");
  if (at.search !== "" || at.hash !== "") throw bad("Take out everything from the “?” or “#” in the address.");
  if (at.protocol === "http:" && !isNear(at.hostname)) throw bad("This address starts with http://, so your key and chats could be read on the way. Use https://. Only a computer in your own network can have http://.");
  const path = at.pathname.replace(/\/+$/, "").replace(/\/(chat\/completions|completions|models|messages|responses)$/, "");
  // Those that run at home all have it there, and it is easy to leave out.
  return `${at.origin}${path === "" && isNear(at.hostname) ? "/v1" : path}`;
}

export function checkKey(given: string): string {
  const key = given.trim();
  if (!/^[\x21-\x7e]+$/.test(key)) throw bad("That can't be an API key: it has a space or a letter in it that keys don't have. Copy it again.");
  if (key.length > 2_000) throw bad("That is too long for an API key. Copy it again.");
  return key;
}

/** Nothing that the settings of the program that runs it would read as more than a name. */
export const isModelName = (id: string): boolean => id.length > 0 && id.length <= 180 && /^[^\s{}"\\\p{C}]+$/u.test(id);

interface Entry {
  id?: unknown;
  name?: unknown;
  type?: unknown;
  context_length?: unknown;
  context_window?: unknown;
  max_context_length?: unknown;
  max_model_len?: unknown;
  max_input_tokens?: unknown;
  max_tokens?: unknown;
  max_completion_tokens?: unknown;
  inputTokenLimit?: unknown;
  outputTokenLimit?: unknown;
  supportedGenerationMethods?: unknown;
  capabilities?: { completion_chat?: unknown } | null;
  top_provider?: { max_completion_tokens?: unknown } | null;
}

/** They don't chat: for pictures, sound, search and the like. */
const NO_CHAT = /embed|whisper|\btts\b|transcri|dall-e|moderation|rerank|realtime|\bsora\b|\bveo\b|\bimagen\b|gpt-image|\bocr\b|speech/i;
const NO_CHAT_TYPES = /^(image|embeddings?|moderation|rerank|audio|video|transcription)$/;
const size = (...all: unknown[]): number | undefined => all.find((n): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0);

export function readModels(kind: ApiKind, said: unknown): ApiModel[] {
  const { data, models } = (said ?? {}) as { data?: unknown; models?: unknown };
  const list = [said, data, models].find((l) => Array.isArray(l)) as Entry[] | undefined;
  if (!list) return [];
  const out = new Map<string, ApiModel>();
  for (const m of list) {
    const id = String(m?.id ?? m?.name ?? "").replace(kind === "google" ? /^models\// : /^$/, "");
    if (!isModelName(id) || NO_CHAT.test(id) || NO_CHAT_TYPES.test(String(m.type)) || m.capabilities?.completion_chat === false) continue;
    if (Array.isArray(m.supportedGenerationMethods) && !m.supportedGenerationMethods.includes("generateContent")) continue;
    const context = size(m.context_length, m.context_window, m.max_context_length, m.max_model_len, m.max_input_tokens, m.inputTokenLimit);
    const output = size(m.top_provider?.max_completion_tokens, m.max_completion_tokens, m.outputTokenLimit, kind === "anthropic" ? m.max_tokens : undefined);
    out.set(id, { id, ...(context && { context }), ...(output && { output }) });
  }
  return [...out.values()];
}

const NO_LIST = "This service gives no list of its models. Type their names yourself, as its instructions write them.";

/** Which models the service has. `says` = why there is no list, when that is no mistake. Nothing is sent to a model. */
export async function askModels({ kind, url, key }: { kind: ApiKind; url: string; key: string | null }): Promise<{ models: ApiModel[]; says: string | null }> {
  const headers: Record<string, string> = key === null ? {} : kind === "anthropic" ? { "x-api-key": key } : kind === "google" ? { "x-goog-api-key": key } : { authorization: `Bearer ${key}` };
  if (kind === "anthropic") headers["anthropic-version"] = "2023-06-01";
  // Its list is open to all, so it says nothing about the key.
  if (new URL(url).hostname === "openrouter.ai") await ask(`${url}/key`, headers);
  let said = await ask(`${url}/models${kind === "anthropic" ? "?limit=1000" : kind === "google" ? "?pageSize=1000" : ""}`, headers);
  // An Ollama that doesn't know the usual way yet.
  if (said === null && kind === "compatible" && isNear(new URL(url).hostname)) said = await ask(`${url.replace(/\/v1$/, "")}/api/tags`, headers);
  const models = readModels(kind, said);
  return { models, says: models.length > 0 ? null : said === null ? NO_LIST : "The service answered, but named no models for chats. If it runs on this computer, get a model there first. Or type a name yourself." };
}

/** Null = there is nothing at this address. What a service writes is never passed on: it can hold a part of the key. */
async function ask(url: string, headers: Record<string, string>): Promise<unknown> {
  const { hostname, origin } = new URL(url);
  const near = isNear(hostname);
  try {
    // Never on to another address: the key would go with it.
    const res = await fetch(url, { headers: { accept: "application/json", ...headers }, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
    const { status } = res;
    if (status >= 300 && status < 400) throw new AppError("conflict", "This address only points to another one, and your key is not sent there. Look up the exact address in the instructions of the service.");
    const text = await read(res);
    if (status === 401 || status === 403 || (status === 400 && /api.?key/i.test(text))) throw new AppError("conflict", headers["authorization"] || headers["x-api-key"] || headers["x-goog-api-key"] ? "The service did not take this API key. Copy it again from your account there, and look if it is still valid." : "This service wants an API key. Type yours.");
    if (status === 404 || status === 405) return null;
    if (status === 402 || status === 429) throw new AppError("conflict", "The service says that a limit is reached or no credit is left. Look at your account there, or try again later.");
    if (!res.ok) throw new AppError("conflict", "The service has a problem right now. Try again in a few minutes.");
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new AppError("conflict", "Something answers at this address, but it is not a service for models. Look at the address again: many end with /v1.");
    }
  } catch (err) {
    if (err instanceof AppError) throw err;
    if (err instanceof Error && err.name === "TimeoutError") throw new AppError("conflict", `${origin} did not answer in time. Look at the address${near ? " and if the program there is running" : " and your internet connection"}, then try again.`);
    throw new AppError("conflict", near ? `Nothing answers at ${origin}. Start the program there, then try again.` : `${origin} can't be reached. Look at the address and your internet connection, then try again.`);
  }
}

async function read(res: Response): Promise<string> {
  const parts: Uint8Array[] = [];
  let bytes = 0;
  for await (const part of res.body ?? []) {
    bytes += part.length;
    if (bytes > MAX_BYTES) throw new AppError("conflict", "The answer of this service is far too long for a list of models. Look at the address again.");
    parts.push(part);
  }
  return Buffer.concat(parts).toString("utf8");
}
