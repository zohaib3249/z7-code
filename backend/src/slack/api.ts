export type SlackProblem = "signed-out" | "unreachable" | "not-found" | "denied" | "busy" | "other";
/** `message` is for the user. It never holds what was sent. */
export class SlackError extends Error {
  readonly problem: SlackProblem;
  /** The rights that are missing. */
  readonly needed: string[];
  constructor(problem: SlackProblem, message: string, needed: string[] = []) {
    super(message);
    this.problem = problem;
    this.needed = needed;
  }
}

/** All the app can call. Each of them only reads, so nothing can ever write in Slack. */
export type SlackMethod = "auth.test" | "conversations.list" | "conversations.info" | "conversations.history" | "conversations.replies" | "users.info" | "users.list" | "search.messages";
export type Raw = Record<string, any>;

export const SLACK = "https://slack.com/api/";
const TIMEOUT_MS = 20_000;
/** Longer than that the user is told to come back. */
const MAX_WAIT_MS = 35_000;
const TRIES = 4;
const SIGNED_OUT = new Set(["invalid_auth", "not_authed", "token_revoked", "token_expired", "account_inactive", "no_permission", "org_login_required"]);
const NOT_THERE = new Set(["channel_not_found", "thread_not_found", "message_not_found", "not_in_channel", "is_archived", "user_not_found"]);

export async function slackRequest({ base, token }: { base: string; token: string }, method: SlackMethod, query: Record<string, string> = {}, signal?: AbortSignal): Promise<{ body: Raw; scopes: string[] | null }> {
  const url = new URL(method, base);
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  for (let n = 1; ; n++) {
    let res: Response;
    let text: string;
    try {
      res = await fetch(url, { redirect: "manual", signal: AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), ...(signal ? [signal] : [])]), headers: { authorization: `Bearer ${token}`, accept: "application/json" } });
      text = await res.text();
    } catch {
      throw new SlackError("unreachable", "Slack can't be reached. Check your internet connection and try again.");
    }
    if (res.status === 429) {
      const wait = Number(res.headers.get("retry-after") ?? "1");
      if (n >= TRIES || !(wait * 1000 <= MAX_WAIT_MS)) throw new SlackError("busy", `Slack asks us to slow down. Try again in ${wait > 90 ? `${Math.ceil(wait / 60)} minutes` : "a minute"}, or pick a shorter stretch.`);
      await new Promise((r) => setTimeout(r, wait * 1000));
      continue;
    }
    if (res.status >= 500) throw new SlackError("unreachable", "Slack has a problem right now. Try again in a few minutes.");
    let body: Raw | null = null;
    try {
      body = JSON.parse(text) as Raw;
    } catch {
      // said below
    }
    if (typeof body?.ok !== "boolean") throw new SlackError("unreachable", "Slack did not answer as it should. Your network may block it. Try again later.");
    const scopes = res.headers.get("x-oauth-scopes")?.split(",").map((s) => s.trim()).filter(Boolean) ?? null;
    if (body.ok) return { body, scopes };
    const error = String(body.error);
    if (SIGNED_OUT.has(error)) throw new SlackError("signed-out", "Slack does not take this token. Copy it again from the page of your Slack app, or install the app again.");
    if (error === "missing_scope") {
      const needed = String(body.needed ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      throw new SlackError("denied", `Your Slack app is missing a right${needed.length > 0 ? `: ${needed.join(", ")}` : ""}. Add it on the page of your Slack app under “OAuth & Permissions”, install the app again, and connect with the new token.`, needed);
    }
    if (NOT_THERE.has(error)) throw new SlackError("not-found", "This is not in Slack any more, or your account can't see it.");
    if (error === "ratelimited") throw new SlackError("busy", "Slack asks us to slow down. Try again in a minute.");
    if (error === "access_denied" || error === "team_access_not_granted" || error === "restricted_action") throw new SlackError("denied", "Your workspace does not allow this. Ask the person who runs your Slack.");
    throw new SlackError("other", "Slack refused this. Open it in Slack to see if your account can read it.");
  }
}

/** A link to a message, as "Copy link" in Slack makes it. Null = something else. */
export function linkParts(link: string): { host: string; channel: string; ts: string; thread: string | null } | null {
  const url = URL.parse(link.trim());
  if (!url || url.protocol !== "https:" || !(url.hostname === "slack.com" || url.hostname.endsWith(".slack.com"))) return null;
  const app = /^\/client\/[A-Z0-9]+\/([A-Z0-9]+)\/thread\/[A-Z0-9]+-(\d{9,11}\.\d{6})\/?$/.exec(url.pathname);
  if (app) return { host: url.hostname, channel: app[1]!, ts: app[2]!, thread: app[2]! };
  const m = /^\/archives\/([A-Z0-9]+)\/p(\d{9,11})(\d{6})\/?$/.exec(url.pathname);
  if (!m) return null;
  const thread = url.searchParams.get("thread_ts");
  return { host: url.hostname, channel: m[1]!, ts: `${m[2]}.${m[3]}`, thread: thread !== null && /^\d{9,11}\.\d{6}$/.test(thread) ? thread : null };
}
