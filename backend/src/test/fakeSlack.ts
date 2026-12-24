// A small Slack on this computer: the parts of its web service that the app reads.
// By hand: `node src/test/fakeSlack.ts 4778`, start the app with Z7_SLACK_BASE=http://127.0.0.1:4778/ and connect with xoxp-good-token.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { pathToFileURL } from "node:url";

export const GOOD_TOKEN = "xoxp-good-token";
const RIGHTS = "channels:history,groups:history,im:history,mpim:history,channels:read,groups:read,im:read,mpim:read,users:read,search:read";
type Raw = Record<string, any>;

export class FakeSlack {
  readonly asked: { method: string; query: Record<string, string> }[] = [];
  /** What the next requests get instead of an answer: a status, seconds to wait, or Slack's own word for what is wrong. */
  next: (number | { wait: number } | { error: string })[] = [];
  tokenWorks = true;
  rights = RIGHTS;
  /** Messages for each page. */
  page = 2;
  readonly users: Raw[] = [
    { id: "UME001", name: "abdullah", profile: { display_name: "Abdullah" } },
    { id: "UPRIYA", name: "priya", profile: { display_name: "", real_name: "Priya S" } },
    { id: "UOMAR1", name: "omar", profile: { display_name: "Omar" } },
  ];
  readonly channels: Raw[] = [
    { id: "CBACK1", name: "backend", is_channel: true },
    { id: "CGENER", name: "general", is_channel: true },
    { id: "GSECRE", name: "launch-plan", is_private: true },
    { id: "DPRIYA", is_im: true, user: "UPRIYA" },
    { id: "GGROUP", is_mpim: true, name: "mpdm-abdullah--omar--priya-1" },
  ];
  readonly messages: Record<string, Raw[]> = {};
  private readonly server = createServer((req, res) => {
    const url = new URL(req.url!, "http://x");
    const method = url.pathname.slice(1);
    const query = Object.fromEntries(url.searchParams);
    this.asked.push({ method, query });
    const send = (code: number, value: unknown, headers = {}) => res.writeHead(code, { "content-type": "application/json", "x-oauth-scopes": this.rights, ...headers }).end(JSON.stringify(value));
    const odd = this.next.shift();
    if (typeof odd === "number") return void send(odd, {});
    if (odd && "wait" in odd) return void send(429, { ok: false, error: "ratelimited" }, { "retry-after": String(odd.wait) });
    if (odd) return void send(200, { ok: false, ...odd });
    if (req.method !== "GET") return void send(200, { ok: false, error: "this stand-in only reads" });
    if (!this.tokenWorks || req.headers.authorization !== `Bearer ${GOOD_TOKEN}`) return void send(200, { ok: false, error: "invalid_auth" });
    send(200, this.answer(method, query));
  });

  async start(port = 0): Promise<string> {
    await new Promise<void>((r) => this.server.listen(port, "127.0.0.1", r));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/`;
  }
  stop(): void {
    this.server.closeAllConnections();
    this.server.close();
  }

  /** `at` = seconds since 1970. Answers with its ts. */
  say(channel: string, user: string, text: string, at: number, more: Raw = {}): string {
    const ts = `${Math.floor(at)}.${String((this.messages[channel] ??= []).length + 1).padStart(6, "0")}`;
    this.messages[channel].push({ type: "message", user, text, ts, ...more });
    if (more.thread_ts) {
      const root = this.messages[channel].find((m) => m.ts === more.thread_ts)!;
      root.thread_ts = root.ts;
      root.reply_count = (root.reply_count ?? 0) + 1;
    }
    return ts;
  }

  private cut(all: Raw[], query: Raw, name: string): Raw {
    const at = Number(query.cursor ?? 0);
    const size = Math.min(this.page, Number(query.limit));
    return { ok: true, [name]: all.slice(at, at + size), has_more: at + size < all.length, response_metadata: { next_cursor: at + size < all.length ? String(at + size) : "" } };
  }

  private answer(method: string, q: Record<string, string>): Raw {
    const isReply = (m: Raw) => m.thread_ts && m.thread_ts !== m.ts;
    const all = this.messages[q.channel ?? ""] ?? [];
    const there = this.channels.find((c) => c.id === q.channel);
    switch (method) {
      case "auth.test":
        return { ok: true, url: "https://acme.slack.com/", team: "Acme", user: "abdullah", user_id: "UME001" };
      case "users.list":
        return this.cut(this.users, q, "members");
      case "users.info": {
        const user = this.users.find((u) => u.id === q.user);
        return user ? { ok: true, user } : { ok: false, error: "user_not_found" };
      }
      case "conversations.list":
        return this.cut(this.channels, q, "channels");
      case "conversations.info":
        return there ? { ok: true, channel: there } : { ok: false, error: "channel_not_found" };
      case "conversations.history": {
        if (!there) return { ok: false, error: "channel_not_found" };
        const inside = all.filter((m) => !isReply(m) && Number(m.ts) >= Number(q.oldest ?? 0) && Number(m.ts) <= Number(q.latest ?? Infinity));
        return this.cut(inside.reverse(), q, "messages");
      }
      case "conversations.replies": {
        const one = all.find((m) => m.ts === q.ts);
        if (!there || !one) return { ok: false, error: there ? "thread_not_found" : "channel_not_found" };
        return this.cut(isReply(one) ? [one] : all.filter((m) => m.ts === q.ts || m.thread_ts === q.ts), q, "messages");
      }
      case "search.messages": {
        const words = q.query!.toLowerCase().split(/\s+/);
        const matches = Object.entries(this.messages).flatMap(([channel, list]) => list.filter((m) => words.every((w) => m.text.toLowerCase().includes(w))).map((m) => ({ ...m, channel: { id: channel, name: this.channels.filter((c) => c.id === channel).map((c) => c.name ?? c.user)[0] ?? "" }, permalink: linkTo(channel, m.ts, isReply(m) ? m.thread_ts : undefined) })));
        return { ok: true, messages: { matches: matches.reverse() } };
      }
      default:
        return { ok: false, error: "unknown_method" };
    }
  }
}

export const linkTo = (channel: string, ts: string, thread?: string): string => `https://acme.slack.com/archives/${channel}/p${ts.replace(".", "")}${thread ? `?thread_ts=${thread}&cid=${channel}` : ""}`;

/** A question with answers, as a team writes it. */
export function fillSlack(slack: FakeSlack, now = Date.now() / 1000): string {
  slack.say("CBACK1", "UOMAR1", "Morning! Deploy of <https://github.com/acme/web-app/pull/324|#324> went out, all green :rocket:", now - 26 * 3600);
  const root = slack.say("CBACK1", "UPRIYA", "The export of the weekly report times out for big customers. <@UOMAR1> can you look? More than 50k rows &amp; it stops after 30 s", now - 5 * 3600);
  slack.say("CBACK1", "UOMAR1", "Looked at it: we build the whole CSV in memory. I would write it row by row and send it as a stream.", now - 4.8 * 3600, { thread_ts: root });
  slack.say("CBACK1", "UME001", "Agree. Keep the columns as they are, the finance team reads the file with a script.\nSee <#CGENER|general> for what they told us.", now - 4.5 * 3600, { thread_ts: root, files: [{ name: "finance-columns.xlsx" }] });
  slack.say("CBACK1", "UPRIYA", "Then: stream it, same columns, and a limit of 500k rows. Can it be out by Thursday?", now - 4.2 * 3600, { thread_ts: root });
  slack.say("CBACK1", "UOMAR1", "Thursday works.", now - 4.1 * 3600, { thread_ts: root });
  slack.say("CBACK1", "UPRIYA", "<!here> no deploys after 17:00 today, please", now - 2 * 3600);
  slack.say("DPRIYA", "UPRIYA", "Ping me when the export is done", now - 3600);
  return linkTo("CBACK1", root);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const slack = new FakeSlack();
  slack.page = 200;
  const link = fillSlack(slack);
  console.log(`Slack for trying things: ${await slack.start(Number(process.argv[2] ?? 4778))}  a thread: ${link}`);
}
