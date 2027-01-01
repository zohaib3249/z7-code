import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { SLACK_RIGHTS } from "../../../shared/slackRights.ts";
import type { SlackText } from "../context/contexts.ts";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import { KEPT_IN, type Secrets } from "../lib/keychain.ts";
import { linkParts, SLACK, SlackError, slackRequest, type Raw, type SlackMethod } from "./api.ts";
import type { SlackChannel, SlackFound, SlackView, SlackWhat } from "./types.ts";
import { isNews, messageText, namedIn, plainText, rawText, timeOf, whoOf, type Names } from "./words.ts";

const SECRET = "slack";
const STALE_MS = 10 * 60_000;
const NAMES_MS = 60 * 60_000;
const CHANNELS_MS = 10 * 60_000;
const MAX_MESSAGES = 1_000;
const MAX_THREADS = 50;
const PAGE = "200";

interface Row {
  team: string;
  /** `https://acme.slack.com/` */
  url: string;
  name: string;
  user_id: string;
  missing_json: string;
  state: "ok" | "signed-out" | "unreachable";
  checked_at: string;
}

/** The user's Slack account, to read what they pick. Nothing here can write. */
export class Slack {
  private readonly db: DatabaseSync;
  private readonly secrets: Secrets;
  private readonly changes: Changes;
  private readonly base: string;
  private checking: Promise<void> | null = null;
  private busy = false;
  private people = new Map<string, string>();
  private places = new Map<string, string>();
  private namesAt = 0;
  private everybodyAt = 0;
  private channelList: { at: number; channels: SlackChannel[] } | null = null;

  /** `base` = another address than Slack's, for trying things out. */
  constructor(db: DatabaseSync, secrets: Secrets, changes: Changes, base = SLACK) {
    this.db = db;
    this.secrets = secrets;
    this.changes = changes;
    this.base = base;
  }

  view(): SlackView {
    const row = this.row();
    if (!row) return { state: "none", team: null, name: null, missing: [], checkedAt: null };
    if (Date.now() - Date.parse(row.checked_at) > STALE_MS) void this.check();
    return { state: row.state, team: row.team, name: row.name, missing: JSON.parse(row.missing_json) as string[], checkedAt: row.checked_at };
  }

  /** Tried first; only what works is kept. */
  async connect(given: string): Promise<SlackView> {
    const token = given.trim();
    if (/^xoxb-/.test(token)) throw new AppError("bad_request", "This is the token of the bot. Copy the other one, “User OAuth Token”. It begins with xoxp-.");
    if (/^xoxe[.-]/.test(token)) throw new AppError("bad_request", "This token stops working after a few hours. Make the app new without “Token Rotation”, and copy its “User OAuth Token”.");
    if (!/^xoxp-[\w-]{10,}$/.test(token)) throw new AppError("bad_request", "Paste the whole “User OAuth Token”. It begins with xoxp- and has no spaces.");
    if (this.busy) throw new AppError("busy", "Slack is being connected right now. Wait a moment.");
    this.busy = true;
    try {
      const { body: me, scopes } = await slackRequest({ base: this.base, token }, "auth.test").catch(toAppError);
      await this.secrets.set(SECRET, token);
      this.db.prepare("INSERT OR REPLACE INTO slack (id, team, url, name, user_id, missing_json, state, checked_at) VALUES (1, ?, ?, ?, ?, ?, 'ok', ?)").run(String(me.team ?? "Slack"), String(me.url ?? ""), String(me.user ?? "you"), String(me.user_id ?? ""), JSON.stringify(missing(scopes)), new Date().toISOString());
      this.forget();
    } finally {
      this.busy = false;
    }
    this.changes.tell("slack");
    return this.view();
  }

  async disconnect(): Promise<SlackView> {
    await this.secrets.remove(SECRET);
    this.db.prepare("DELETE FROM slack").run();
    this.forget();
    this.changes.tell("slack");
    return this.view();
  }

  /** Does the token still work, and with which rights? */
  check(): Promise<void> {
    this.checking ??= this.ask("auth.test")
      .then(
        () => {},
        () => {}, // `ask` keeps the state
      )
      .finally(() => (this.checking = null));
    return this.checking;
  }

  /** The user asked for it: also shows when it was tried. */
  async checkNow(): Promise<SlackView> {
    await this.check();
    this.changes.tell("slack");
    return this.view();
  }

  /** Channels and people to pick from, the best fits first. */
  async channels(typed: string): Promise<SlackChannel[]> {
    if (!this.channelList || Date.now() - this.channelList.at > CHANNELS_MS) {
      await this.everybody();
      const raw: Raw[] = [];
      for (let cursor = "", n = 0; n < 20; n++) {
        const body = await this.ask("conversations.list", { types: "public_channel,private_channel,im,mpim", exclude_archived: "true", limit: PAGE, ...(cursor ? { cursor } : {}) });
        raw.push(...((body.channels ?? []) as Raw[]));
        cursor = nextOf(body);
        if (cursor === "") break;
      }
      const channels = raw.filter((c) => !(c.is_im && c.is_user_deleted)).map((c): SlackChannel => ({ id: String(c.id), name: this.placeOf(c), kind: c.is_im ? "person" : c.is_mpim ? "group" : c.is_private ? "private" : "channel" }));
      this.channelList = { at: Date.now(), channels };
    }
    const asked = typed.trim().toLowerCase().replace(/^[#@]/, "");
    const bare = (c: SlackChannel) => c.name.toLowerCase().replace(/^#/, "");
    const rank = (c: SlackChannel) => (bare(c) === asked ? 0 : bare(c).startsWith(asked) ? 1 : 2);
    return this.channelList.channels.filter((c) => bare(c).includes(asked)).sort((a, b) => rank(a) - rank(b) || bare(a).localeCompare(bare(b))).slice(0, 50);
  }

  /** Messages with these words, newest first. */
  async search(words: string): Promise<SlackFound[]> {
    if (words.trim() === "") return [];
    const body = await this.ask("search.messages", { query: words.trim().slice(0, 300), sort: "timestamp", count: "20" });
    const found = (body.messages?.matches ?? []) as Raw[];
    const names = await this.names(found);
    return found
      .filter((m) => linkParts(String(m.permalink ?? "")) !== null)
      .map((m) => ({ link: String(m.permalink), channel: this.foundIn(m.channel ?? {}), who: typeof m.user === "string" && m.user !== "" ? names.person(m.user) : String(m.username ?? "An app"), at: timeOf(String(m.ts)).toISOString(), text: plainText(rawText(m), names).slice(0, 400) }));
  }

  async read(what: SlackWhat): Promise<SlackText> {
    return "link" in what ? this.thread(what.link) : this.stretch(what);
  }

  private async thread(link: string): Promise<SlackText> {
    const at = linkParts(link);
    if (!at) throw new AppError("bad_request", "This is not a link to a Slack message. In Slack, open the menu of a message and press “Copy link”.");
    const row = this.row();
    const mine = row && URL.parse(row.url)?.hostname;
    if (row && mine && at.host !== mine && at.host !== "app.slack.com" && !at.host.endsWith(".enterprise.slack.com")) throw new AppError("bad_request", `This link is from another workspace (${at.host}). You connected ${row.team}.`);
    const replies = async (ts: string) => this.pages("conversations.replies", { channel: at.channel, ts }, MAX_MESSAGES);
    let { messages, more } = await replies(at.thread ?? at.ts);
    // An answer in a thread, linked without saying so.
    const root = messages.length === 1 && at.thread === null ? String(messages[0]!.thread_ts ?? at.ts) : null;
    if (root !== null && root !== at.ts) ({ messages, more } = await replies(root));
    messages = messages.filter((m) => !isNews(m));
    if (messages.length === 0) throw new AppError("not_found", "This message is not in Slack any more, or your account can't see it.");
    const names = await this.names(messages);
    const place = await this.placeNamed(at.channel);
    const [first] = messages;
    const start = plainText(rawText(first!), names).replace(/\s+/g, " ").trim();
    return {
      key: `slack:${at.channel}:${first!.ts}`,
      title: `${place}: ${start.length > 70 ? `${start.slice(0, 70).trimEnd()}…` : start || "a message"}`,
      place: `${place} in ${row?.team ?? "Slack"}`,
      at: timeOf(String(first!.ts)).toISOString(),
      people: peopleOf(messages, names),
      link,
      text: messages.map((m, i) => messageText(m, names, i > 0)).join("\n"),
      note: more ? `This thread is very long. Only its first ${messages.length} messages are here.` : null,
    };
  }

  private async stretch({ channel, since, until }: { channel: string; since: string; until: string | null }): Promise<SlackText> {
    const [from, to] = [Date.parse(since), until === null ? Date.now() : Date.parse(until)];
    if (!/^[A-Z0-9]{5,}$/.test(channel) || Number.isNaN(from) || Number.isNaN(to)) throw new AppError("bad_request", "Pick a channel and since when.");
    if (from >= to) throw new AppError("bad_request", "Pick a day that is over or has begun.");
    // Slack gives the newest first.
    const got = await this.pages("conversations.history", { channel, oldest: (from / 1000).toFixed(6), latest: (to / 1000).toFixed(6), inclusive: "true" }, MAX_MESSAGES);
    const main = got.messages.filter((m) => !isNews(m)).reverse();
    const place = await this.placeNamed(channel);
    if (main.length === 0) throw new AppError("not_found", `Nobody wrote in ${place} in this time. Pick a longer stretch.`);
    const threads = main.filter((m) => Number(m.reply_count ?? 0) > 0);
    // When there are too many, the newest count.
    const wanted = threads.slice(-MAX_THREADS);
    const answers = new Map<string, Raw[]>();
    for (const m of wanted) answers.set(String(m.ts), (await this.pages("conversations.replies", { channel, ts: String(m.ts) }, MAX_MESSAGES)).messages.filter((r) => r.ts !== m.ts && !isNews(r)));
    // An answer that was also sent to the channel stands in its thread already.
    const shown = main.filter((m) => !(m.subtype === "thread_broadcast" && answers.has(String(m.thread_ts))));
    const all = shown.flatMap((m) => [m, ...(answers.get(String(m.ts)) ?? [])]);
    const names = await this.names(all);
    const day = (ms: number) => new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "long" });
    const notes = [got.more && `Too much was written in this time. Only the newest ${main.length} messages are here.`, threads.length > wanted.length && `The answers of ${threads.length - wanted.length} older threads are left out.`].filter(Boolean);
    return {
      key: `slack:${channel}:${randomUUID()}`,
      title: `${place}, ${day(from) === day(to) ? day(from) : `${day(from)} to ${day(to)}`}`,
      place: `${place} in ${this.row()?.team ?? "Slack"}`,
      at: timeOf(String(main[0]!.ts)).toISOString(),
      people: peopleOf(all, names),
      link: null,
      text: shown.map((m) => [messageText(m, names, false), ...(answers.get(String(m.ts)) ?? []).map((r) => messageText(r, names, true)), ...(threads.includes(m) && !answers.has(String(m.ts)) ? [`    (${m.reply_count} answers, not read)`] : [])].join("\n")).join("\n"),
      note: notes.length > 0 ? notes.join(" ") : null,
    };
  }

  /** As many pages as it takes. */
  private async pages(method: "conversations.history" | "conversations.replies", query: Record<string, string>, most: number): Promise<{ messages: Raw[]; more: boolean }> {
    const messages: Raw[] = [];
    let cursor = "";
    do {
      const body = await this.ask(method, { ...query, limit: PAGE, ...(cursor ? { cursor } : {}) });
      messages.push(...((body.messages ?? []) as Raw[]));
      cursor = nextOf(body);
    } while (cursor !== "" && messages.length < most);
    // Slack may repeat the first message of a thread on each page.
    const seen = new Set<unknown>();
    return { messages: messages.filter((m) => !seen.has(m.ts) && seen.add(m.ts)), more: cursor !== "" };
  }

  // ---------- names ----------

  /** Looks up everybody these messages are from or name. Who can't be found stays a number. */
  private async names(messages: readonly Raw[]): Promise<Names> {
    this.old();
    const named = messages.map((m) => namedIn(rawText(m)));
    const ids = [...new Set([...messages.flatMap((m) => (typeof m.user === "string" && m.user !== "" ? [m.user] : [])), ...named.flatMap((n) => n.people), ...messages.flatMap((m) => (/^[UW][A-Z0-9]{4,}$/.test(String(m.channel?.name ?? "")) ? [String(m.channel.name)] : []))])].filter((id) => !this.people.has(id));
    // Asking for each is quicker, until there are many.
    if (ids.length > 40) await this.everybody();
    for (const id of ids) if (!this.people.has(id)) await this.ask("users.info", { user: id }).then((b) => this.people.set(id, nameOf(b.user ?? {})), missingIsFine);
    for (const id of new Set(named.flatMap((n) => n.channels))) if (!this.places.has(id)) await this.placeNamed(id).catch(missingIsFine);
    return { person: (id) => this.people.get(id) ?? id, channel: (id) => this.places.get(id)?.replace(/^#/, "") ?? id };
  }

  private async everybody(): Promise<void> {
    this.old();
    if (this.everybodyAt > 0) return;
    for (let cursor = "", n = 0; n < 30; n++) {
      const body = await this.ask("users.list", { limit: PAGE, ...(cursor ? { cursor } : {}) });
      for (const u of (body.members ?? []) as Raw[]) this.people.set(String(u.id), nameOf(u));
      cursor = nextOf(body);
      if (cursor === "") break;
    }
    this.everybodyAt = Date.now();
  }

  private async placeNamed(id: string): Promise<string> {
    const known = this.places.get(id) ?? this.channelList?.channels.find((c) => c.id === id)?.name;
    if (known !== undefined) return known;
    const { channel } = await this.ask("conversations.info", { channel: id });
    if (channel?.is_im) await this.names([{ user: channel.user }]);
    const name = this.placeOf(channel ?? {});
    this.places.set(id, name);
    return name;
  }

  /** Search names the place of a direct message by the number of the other person. */
  private foundIn(c: Raw): string {
    const name = String(c.name ?? "");
    const person = /^[UW][A-Z0-9]{4,}$/.test(name);
    return this.placeOf({ ...c, is_im: c.is_im || person || name === "", user: person ? name : c.user, is_mpim: c.is_mpim || name.startsWith("mpdm-") });
  }

  private placeOf(c: Raw): string {
    if (c.is_im) return this.people.get(String(c.user)) ?? "Direct messages";
    // Named by Slack like "mpdm-ann--omar--me-1".
    if (c.is_mpim) return String(c.name ?? "").replace(/^mpdm-|-\d+$/g, "").split("--").filter(Boolean).join(", ") || "A group";
    return `#${c.name ?? c.id ?? "channel"}`;
  }

  private old(): void {
    if (Date.now() - this.namesAt < NAMES_MS) return;
    this.people.clear();
    this.places.clear();
    this.everybodyAt = 0;
    this.namesAt = Date.now();
  }
  private forget(): void {
    this.namesAt = 0;
    this.channelList = null;
  }

  // ---------- asking ----------

  /** With the stored token. Remembers when it stops working or Slack is away. */
  private async ask(method: SlackMethod, query?: Record<string, string>): Promise<Raw> {
    const row = this.row();
    if (!row) throw new AppError("conflict", "Slack is not connected. Connect it in Settings.");
    const token = await this.secrets.get(SECRET);
    if (token === null) {
      this.became(row, "signed-out");
      throw new AppError("conflict", `The token for Slack is not in ${KEPT_IN} any more. Connect Slack again in Settings.`);
    }
    try {
      const { body, scopes } = await slackRequest({ base: this.base, token }, method, query);
      this.became(row, "ok", method === "auth.test" ? missing(scopes) : undefined);
      return body;
    } catch (err) {
      if (err instanceof SlackError && err.problem === "signed-out") {
        this.became(row, "signed-out");
        throw new AppError("conflict", "Slack no longer takes your token. Connect Slack again in Settings.");
      }
      if (err instanceof SlackError && err.problem === "unreachable") this.became(row, "unreachable");
      return toAppError(err);
    }
  }

  private became(before: Row, state: Row["state"], lacks?: string[]): void {
    const now = lacks === undefined ? before.missing_json : JSON.stringify(lacks);
    // Only for the connection that was asked: the user may have connected another one meanwhile.
    this.db.prepare("UPDATE slack SET state = ?, missing_json = ?, checked_at = ? WHERE url = ? AND user_id = ?").run(state, now, new Date().toISOString(), before.url, before.user_id);
    if (before.state !== state || before.missing_json !== now) this.changes.tell("slack");
  }

  private row(): Row | undefined {
    return this.db.prepare("SELECT * FROM slack WHERE id = 1").get() as unknown as Row | undefined;
  }
}

/** Slack did not say = nothing is known to be missing. */
const missing = (scopes: string[] | null): string[] => (scopes === null ? [] : Object.keys(SLACK_RIGHTS).filter((r) => !scopes.includes(r)));
const nextOf = (body: Raw): string => (typeof body.response_metadata?.next_cursor === "string" ? body.response_metadata.next_cursor : "");
const nameOf = (u: Raw): string => String(u.profile?.display_name || u.profile?.real_name || u.real_name || u.name || u.id || "Someone");
const peopleOf = (messages: readonly Raw[], names: Names): string[] => [...new Set(messages.map((m) => whoOf(m, names)))].slice(0, 100);
/** One name less is no reason to show nothing. A lost connection is. */
const missingIsFine = (err: unknown): void => {
  if (!(err instanceof AppError) || (err.code !== "not_found" && err.code !== "bad_request")) throw err;
};

function toAppError(err: unknown): never {
  if (err instanceof SlackError) throw new AppError(err.problem === "not-found" ? "not_found" : err.problem === "busy" || err.problem === "unreachable" ? "busy" : "bad_request", err.message);
  throw err;
}
