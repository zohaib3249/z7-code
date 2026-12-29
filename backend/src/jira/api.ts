export interface JiraSignIn {
  /** `https://acme.atlassian.net` */
  site: string;
  email: string;
  token: string;
}

export type JiraProblem = "signed-out" | "unreachable" | "not-found" | "denied" | "busy" | "other";
/** `message` is for the user. It never holds what was sent. */
export class JiraError extends Error {
  readonly problem: JiraProblem;
  /** The request may have been carried out all the same. */
  readonly unsure: boolean;
  constructor(problem: JiraProblem, message: string, unsure = false) {
    super(message);
    this.problem = problem;
    this.unsure = unsure;
  }
}

const TIMEOUT_MS = 20_000;
/** A big file on a slow line. */
const FILE_TIMEOUT_MS = 120_000;
const MAX_WAIT_MS = 10_000;

const formOf = ({ name, bytes }: { name: string; bytes: Buffer }) => {
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(bytes)]), name);
  return form;
};

/** One request to Jira Cloud's own web service (version 3). */
export async function jiraRequest(at: JiraSignIn, path: string, { method = "GET", body, file, query = {}, boards = false }: { method?: string; body?: unknown; /** Put on a ticket. */ file?: { name: string; bytes: Buffer }; query?: Record<string, string>; /** The part of Jira that knows the boards. */ boards?: boolean } = {}): Promise<unknown> {
  const url = new URL(`${boards ? "/rest/agile/1.0" : "/rest/api/3"}/${path}`, at.site);
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  const ask = () =>
    fetch(url, {
      method,
      // A site that sends us elsewhere would get the token too.
      redirect: "manual",
      signal: AbortSignal.timeout(file ? FILE_TIMEOUT_MS : TIMEOUT_MS),
      headers: { authorization: `Basic ${Buffer.from(`${at.email}:${at.token}`).toString("base64")}`, accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }), ...(file ? { "x-atlassian-token": "no-check" } : {}) },
      ...(file ? { body: formOf(file) } : body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  let res: Response;
  try {
    res = await ask();
    if (res.status === 429) {
      const wait = Number(res.headers.get("retry-after") ?? "1") * 1000;
      if (!(wait <= MAX_WAIT_MS)) throw new JiraError("busy", "Jira asks us to slow down. Try again in a few minutes.");
      await new Promise((r) => setTimeout(r, wait));
      res = await ask();
    }
  } catch (err) {
    if (err instanceof JiraError) throw err;
    throw new JiraError("unreachable", `Jira can't be reached at ${url.host}. Check the address and your internet connection.`, method !== "GET");
  }
  const text = await res.text().catch(() => "");
  if (res.ok) {
    if (text === "") return null;
    try {
      return JSON.parse(text);
    } catch {
      throw new JiraError("not-found", `${url.host} answers, but it is not Jira. Check the address: it looks like yourteam.atlassian.net.`);
    }
  }
  const said = saidBy(text);
  if (res.status === 401) throw new JiraError("signed-out", "Jira does not take this email and token. Check both, or make a new token.");
  if (res.status === 403) throw new JiraError("denied", said ?? "Your Jira account is not allowed to do this.");
  if (res.status === 404 && path === "myself") throw new JiraError("not-found", `There is no Jira at ${url.host}. Check the address: it looks like yourteam.atlassian.net.`);
  if (res.status === 404) throw new JiraError("not-found", said ?? "This is not in Jira any more, or your account can't see it.");
  if (res.status === 429) throw new JiraError("busy", "Jira asks us to slow down. Try again in a few minutes.");
  if (res.status >= 300 && res.status < 400) throw new JiraError("not-found", `${url.host} sends us to another address. Use the address you see in the browser when Jira is open.`);
  if (res.status >= 500) throw new JiraError("unreachable", "Jira has a problem right now. Try again in a few minutes.", method !== "GET");
  throw new JiraError("other", said ?? "Jira refused this. Open it in Jira to see why.");
}

/** Where Jira keeps its files. They get no sign-in: the address itself opens the file. */
const FILE_HOSTS = /\.atlassian\.(com|net)$/;

/** The bytes of a file on a ticket. Asked for by its number on the connected site, never at an address from a ticket. */
export async function jiraFile(at: JiraSignIn, id: string, most: number, signal: AbortSignal): Promise<Buffer> {
  if (!/^\d{1,20}$/.test(id)) throw new JiraError("other", "Jira gave no proper number for it");
  const { origin } = new URL(at.site);
  let url = new URL(`/rest/api/3/attachment/content/${id}?redirect=false`, origin);
  for (let hop = 0; hop < 4; hop++) {
    let res: Response;
    try {
      res = await fetch(url, { redirect: "manual", signal, headers: url.origin === origin ? { authorization: `Basic ${Buffer.from(`${at.email}:${at.token}`).toString("base64")}` } : {} });
      if (res.ok) return await upTo(res, most);
      await res.body?.cancel();
    } catch (err) {
      if (err instanceof JiraError) throw err;
      // "busy" says nothing about Jira itself.
      throw signal.aborted ? new JiraError("busy", "it took too long") : new JiraError(url.origin === origin ? "unreachable" : "busy", "Jira could not be reached");
    }
    const to = res.status >= 300 && res.status < 400 ? URL.parse(res.headers.get("location") ?? "", url) : null;
    if (to) {
      if (to.origin !== origin && !(to.protocol === "https:" && FILE_HOSTS.test(to.hostname))) throw new JiraError("denied", "Jira sent us to another website for it");
      url = to;
      continue;
    }
    if (res.status === 401 && url.origin === origin) throw new JiraError("signed-out", "Jira no longer takes the sign-in");
    if (res.status === 403) throw new JiraError("denied", "your Jira account may not open it");
    if (res.status === 404) throw new JiraError("not-found", "it is not in Jira any more");
    throw new JiraError(res.status === 429 || res.status >= 500 ? "busy" : "other", "Jira did not hand it out");
  }
  throw new JiraError("other", "Jira did not hand it out");
}

/** Counted while it comes in: what Jira says about the size is not proof. */
async function upTo(res: Response, most: number): Promise<Buffer> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of res.body ?? []) {
    size += part.length;
    if (size > most) throw new JiraError("other", TOO_BIG);
    parts.push(part);
  }
  return Buffer.concat(parts);
}
export const TOO_BIG = "it is too big";

/** Jira writes its reasons for people. */
function saidBy(text: string): string | null {
  try {
    const { errorMessages, errors, message } = JSON.parse(text) as { errorMessages?: unknown[]; errors?: Record<string, unknown>; message?: unknown };
    const said = [...(errorMessages ?? []), ...Object.values(errors ?? {}), message].filter((m): m is string => typeof m === "string" && m !== "").join(" ");
    return said === "" ? null : `Jira says: ${said.slice(0, 300)}`;
  } catch {
    return null;
  }
}

/** `acme`, `acme.atlassian.net` or any page of it → where requests go. Null = not an address. */
export function siteFrom(given: string): string | null {
  const t = given.trim();
  const named = /^[a-z0-9-]+$/i.test(t) ? `${t}.atlassian.net` : t;
  const url = URL.parse(/^[a-z][a-z0-9+.-]*:\/\//i.test(named) ? named : `https://${named}`);
  if (!url || url.username !== "" || url.password !== "") return null;
  const here = url.hostname === "127.0.0.1" || url.hostname === "localhost";
  // The token goes with every request, so never in the open.
  if (url.protocol !== "https:" && !(here && url.protocol === "http:")) return null;
  return here || url.hostname.includes(".") ? url.origin : null;
}
