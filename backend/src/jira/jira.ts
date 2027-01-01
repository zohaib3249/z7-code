import type { DatabaseSync } from "node:sqlite";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import { KEPT_IN, type Secrets } from "../lib/keychain.ts";
import { mentionsIn, toAdf, toMarkdown } from "./adf.ts";
import { JiraError, jiraFile, jiraRequest, siteFrom, type JiraSignIn } from "./api.ts";
import type { JiraBoard, JiraComment, JiraStep, JiraTicket, JiraTicketFull, JiraView } from "./types.ts";

const SECRET = "jira";
const KEY = /^[A-Z][A-Z0-9_]{0,30}-\d{1,9}$/;
const FIELDS = ["summary", "status", "labels", "updated", "assignee", "reporter", "duedate", "issuetype"];
/** Asked again when somebody looks and the last answer is older. */
const STALE_MS = 10 * 60_000;
const MANY = 300;
/** What is finished stays on a board this long. */
const DONE_DAYS = 14;

interface Row {
  site: string;
  email: string;
  account_id: string;
  name: string;
  state: "ok" | "signed-out" | "unreachable";
  checked_at: string;
}
type Raw = Record<string, any>;

/** The user's Jira account: the connection, and what the app reads and writes there. */
export class Jira {
  private readonly db: DatabaseSync;
  private readonly secrets: Secrets;
  private readonly changes: Changes;
  private checking: Promise<void> | null = null;
  private busy = false;

  constructor(db: DatabaseSync, secrets: Secrets, changes: Changes) {
    this.db = db;
    this.secrets = secrets;
    this.changes = changes;
  }

  view(): JiraView {
    const row = this.row();
    if (!row) return { state: "none", site: null, email: null, name: null, checkedAt: null };
    if (Date.now() - Date.parse(row.checked_at) > STALE_MS) void this.check();
    return { state: row.state, site: row.site.replace(/^https:\/\//, ""), email: row.email, name: row.name, checkedAt: row.checked_at };
  }

  connected(): boolean {
    return this.row()?.state === "ok";
  }

  /** Tried first; only what works is kept. */
  async connect(given: { site: string; email: string; token: string }): Promise<JiraView> {
    const site = siteFrom(given.site);
    if (!site) throw new AppError("bad_request", "Write the address of your Jira, like yourteam.atlassian.net.");
    const email = given.email.trim();
    if (!/^[^\s@:]+@[^\s@]+$/.test(email)) throw new AppError("bad_request", "Write the email address you use for Jira.");
    const token = given.token.trim();
    if (token === "" || /\s/.test(token)) throw new AppError("bad_request", "Paste the whole token, without spaces or line breaks in it.");
    if (this.busy) throw new AppError("busy", "Jira is being connected right now. Wait a moment.");
    this.busy = true;
    try {
      const me = (await jiraRequest({ site, email, token }, "myself").catch(toAppError)) as Raw | null;
      if (typeof me?.accountId !== "string") throw new AppError("bad_request", "This address answers, but it is not Jira. Check it: it looks like yourteam.atlassian.net.");
      await this.secrets.set(SECRET, token);
      this.db.prepare("INSERT OR REPLACE INTO jira (id, site, email, account_id, name, state, checked_at) VALUES (1, ?, ?, ?, ?, 'ok', ?)").run(site, email, me.accountId, String(me.displayName ?? email), new Date().toISOString());
    } finally {
      this.busy = false;
    }
    this.changes.tell("jira");
    return this.view();
  }

  async disconnect(): Promise<JiraView> {
    await this.secrets.remove(SECRET);
    this.db.prepare("DELETE FROM jira").run();
    this.changes.tell("jira");
    return this.view();
  }

  /** Does the token still work? */
  check(): Promise<void> {
    this.checking ??= this.ask("myself")
      .then(
        () => {},
        () => {}, // `ask` keeps the state
      )
      .finally(() => (this.checking = null));
    return this.checking;
  }

  /** Open tickets of the user, last changed first. */
  async mine(): Promise<JiraTicket[]> {
    return this.search("assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC");
  }

  /** Tickets changed since then where the user is in it: assigned, reported, watching, or named in a comment or in its text. `named` = only where they are named. */
  async changedSince(at: Date, named = false): Promise<JiraTicket[]> {
    // Jira reads times in the user's own time zone; minutes ago means the same everywhere.
    const minutes = Math.max(1, Math.ceil((Date.now() - at.getTime()) / 60_000) + 1);
    const inIt = named ? "" : "assignee = currentUser() OR reporter = currentUser() OR watcher = currentUser() OR ";
    return this.search(`(${inIt}comment ~ currentUser() OR description ~ currentUser()) AND updated >= "-${minutes}m" ORDER BY updated DESC`, MANY, [...FIELDS, "description"]);
  }

  async ticket(key: string): Promise<JiraTicketFull> {
    const raw = (await this.ask(`issue/${checkKey(key)}`, { query: { fields: [...FIELDS, "description", "attachment"].join(",") } })) as Raw;
    return { ...this.ticketOf(raw), text: toMarkdown(raw.fields?.description), reporter: raw.fields?.reporter?.displayName ?? null, files: ((raw.fields?.attachment ?? []) as Raw[]).map((a) => ({ id: String(a.id), name: String(a.filename ?? "file"), type: String(a.mimeType ?? ""), size: Number(a.size) || 0, at: String(a.created ?? "") })) };
  }

  /** The newest 100, the oldest of them first. */
  async comments(key: string): Promise<JiraComment[]> {
    return (await this.allComments(key, 100)).comments;
  }
  /** The newest `most`, the oldest of them first, and how many there are. */
  async allComments(key: string, most: number): Promise<{ comments: JiraComment[]; total: number }> {
    const found: Raw[] = [];
    let total = 0;
    do {
      const raw = (await this.ask(`issue/${checkKey(key)}/comment`, { query: { orderBy: "-created", startAt: String(found.length), maxResults: "100" } })) as Raw;
      const page = (raw.comments ?? []) as Raw[];
      found.push(...page);
      total = Math.max(Number(raw.total) || 0, found.length);
      if (page.length === 0) break;
    } while (found.length < total && found.length < most);
    const me = this.row()?.account_id;
    const comments = found.slice(0, most).reverse().map((c): JiraComment => ({
      id: String(c.id),
      author: String(c.author?.displayName ?? "Someone"),
      mine: c.author?.accountId === me,
      bot: c.author?.accountType === "app",
      mentionsMe: me !== undefined && mentionsIn(c.body).includes(me),
      text: toMarkdown(c.body),
      at: String(c.created),
      editedAt: c.updated && c.updated !== c.created ? String(c.updated) : null,
    }));
    return { comments, total };
  }

  /** A file on a ticket, up to so many bytes. */
  file(id: string, most: number, signal: AbortSignal): Promise<Buffer> {
    return this.signedIn((at) => jiraFile(at, id, most, signal));
  }

  /**
   * Write a comment as the user. Only after their click. Answers with its id. When it is not clear whether Jira got
   * it, we look before we say it failed, so a second try never writes it twice.
   */
  async comment(key: string, text: string): Promise<string> {
    if (text.trim() === "") throw new AppError("bad_request", "Write something first.");
    const before = new Date(Date.now() - 60_000);
    try {
      return String(((await this.ask(`issue/${checkKey(key)}/comment`, { method: "POST", body: { body: toAdf(text) } })) as Raw).id);
    } catch (err) {
      if (!(err instanceof JiraError) || !err.unsure) throw err;
      const wanted = toMarkdown(toAdf(text));
      const there = (await this.comments(key).catch(() => null))?.findLast((c) => c.mine && c.text === wanted && new Date(c.at) >= before);
      if (there) return there.id;
      throw err;
    }
  }

  /** Puts a file on the ticket as the user. Only after their click. As with a comment, we look before we say it failed. */
  async attach(key: string, file: { name: string; bytes: Buffer }): Promise<void> {
    const before = new Date(Date.now() - 60_000);
    try {
      await this.ask(`issue/${checkKey(key)}/attachments`, { method: "POST", file });
    } catch (err) {
      if (!(err instanceof JiraError) || !err.unsure) throw err;
      const there = (await this.ticket(key).catch(() => null))?.files?.some((f) => f.name === file.name && f.size === file.bytes.length && new Date(f.at) >= before);
      if (!there) throw err;
    }
  }

  /** The states the ticket can go to next, by name. */
  async nextStates(key: string): Promise<JiraStep[]> {
    const raw = (await this.ask(`issue/${checkKey(key)}/transitions`)) as Raw;
    return ((raw.transitions ?? []) as Raw[]).map((t) => ({ id: String(t.id), name: String(t.to?.name ?? t.name) }));
  }
  async move(key: string, id: string): Promise<void> {
    await this.ask(`issue/${checkKey(key)}/transitions`, { method: "POST", body: { transition: { id } } });
  }

  /** Every board the account can see. */
  async boards(): Promise<JiraBoard[]> {
    const out: JiraBoard[] = [];
    for (let at = 0; at < 500; ) {
      const raw = (await this.ask("board", { boards: true, query: { startAt: String(at), maxResults: "50" } })) as Raw;
      const values = (raw.values ?? []) as Raw[];
      out.push(...values.map((b) => ({ id: Number(b.id), name: String(b.name), project: typeof b.location?.projectName === "string" ? b.location.projectName : null })));
      at += values.length;
      if (raw.isLast !== false || values.length === 0) break;
    }
    return out;
  }

  /** The tickets of a board. With sprints only the running ones; else what is open and what was finished lately. */
  async board(id: number): Promise<{ tickets: JiraTicket[]; more: boolean }> {
    const config = (await this.ask(`board/${id}/configuration`, { boards: true })) as Raw;
    const { issues, more } = await this.onBoard(id, config.type === "scrum" ? "sprint in openSprints()" : `(statusCategory != Done OR updated >= -${DONE_DAYS}d)`, FIELDS);
    return { tickets: issues.map((i) => this.ticketOf(i)), more };
  }

  /** Numbers of the open tickets on a board that are the user's, or one of `others`. Also those that wait for a sprint. */
  async mineOnBoard(id: number, others: readonly string[]): Promise<string[]> {
    const ask = async (whose: string) => (await this.onBoard(id, `statusCategory != Done AND ${whose}`, ["status"])).issues.map((i) => String(i.key));
    const mine = "assignee = currentUser()";
    if (others.length === 0) return ask(mine);
    return ask(`(${mine} OR key in (${others.map(checkKey).join(", ")}))`).catch((err: unknown) => {
      // Jira refuses the whole question when one of them was deleted.
      if (err instanceof JiraError && err.problem === "other") return ask(mine);
      throw err;
    });
  }

  private async onBoard(id: number, jql: string, fields: readonly string[]): Promise<{ issues: Raw[]; more: boolean }> {
    const out: Raw[] = [];
    let total = 0;
    do {
      const raw = (await this.ask(`board/${id}/issue`, { boards: true, query: { jql, startAt: String(out.length), maxResults: "100", fields: fields.join(",") } })) as Raw;
      const issues = (raw.issues ?? []) as Raw[];
      total = Number(raw.total ?? 0);
      out.push(...issues);
      if (issues.length === 0) break;
    } while (out.length < total && out.length < MANY);
    return { issues: out, more: total > out.length };
  }

  /** By words of its title. */
  async withWords(words: string): Promise<JiraTicket[]> {
    // Everything that means something in Jira's own language of questions goes out.
    const plain = words.replace(/[^\p{L}\p{N}\s]/gu, " ").trim().split(/\s+/).filter(Boolean).slice(0, 8);
    if (plain.length === 0) return [];
    return this.search(`${plain.map((w) => `summary ~ "${w}*"`).join(" AND ")} ORDER BY updated DESC`, 20);
  }

  private async search(jql: string, most = MANY, fields: readonly string[] = FIELDS): Promise<JiraTicket[]> {
    const out: JiraTicket[] = [];
    let next: string | undefined;
    do {
      const raw = (await this.ask("search/jql", { method: "POST", body: { jql, maxResults: Math.min(100, most), fields, ...(next ? { nextPageToken: next } : {}) } })) as Raw;
      out.push(...((raw.issues ?? []) as Raw[]).map((i) => this.ticketOf(i)));
      next = typeof raw.nextPageToken === "string" ? raw.nextPageToken : undefined;
    } while (next && out.length < most);
    return out;
  }

  private ticketOf(raw: Raw): JiraTicket {
    const f = (raw.fields ?? {}) as Raw;
    const kind = f.status?.statusCategory?.key;
    const row = this.row();
    return { key: String(raw.key), title: String(f.summary ?? ""), status: String(f.status?.name ?? ""), type: typeof f.issuetype?.name === "string" ? f.issuetype.name : null, assignee: typeof f.assignee?.displayName === "string" ? f.assignee.displayName : null, phase: kind === "done" ? "done" : kind === "indeterminate" ? "doing" : "todo", labels: (f.labels ?? []) as string[], url: `${row?.site ?? ""}/browse/${raw.key}`, updatedAt: String(f.updated ?? ""), assignedToMe: f.assignee?.accountId !== undefined && f.assignee.accountId === row?.account_id, due: typeof f.duedate === "string" ? f.duedate : null, ...(f.description && row && mentionsIn(f.description).includes(row.account_id) ? { namesMe: true } : {}) };
  }

  private ask(path: string, options?: Parameters<typeof jiraRequest>[2]): Promise<unknown> {
    return this.signedIn((at) => jiraRequest(at, path, options));
  }
  /** With the stored account. Remembers when the token stops working or the site is away. */
  private async signedIn<T>(work: (at: JiraSignIn) => Promise<T>): Promise<T> {
    const row = this.row();
    if (!row) throw new JiraError("signed-out", "Jira is not connected. Connect it in Settings.");
    const token = await this.secrets.get(SECRET);
    if (token === null) {
      this.became(row, "signed-out");
      throw new JiraError("signed-out", `The token for Jira is not in ${KEPT_IN} any more. Connect Jira again in Settings.`);
    }
    const at: JiraSignIn = { site: row.site, email: row.email, token };
    try {
      const answer = await work(at);
      this.became(row, "ok");
      return answer;
    } catch (err) {
      if (err instanceof JiraError) {
        if (err.problem === "signed-out") {
          this.became(row, "signed-out");
          throw new JiraError("signed-out", "Jira no longer takes your token. Make a new one and connect Jira again in Settings.");
        }
        if (err.problem === "unreachable") this.became(row, "unreachable");
      }
      throw err;
    }
  }

  private became(before: Row, state: Row["state"]): void {
    // Only for the connection that was asked: the user may have connected another one meanwhile.
    this.db.prepare("UPDATE jira SET state = ?, checked_at = ? WHERE site = ? AND email = ?").run(state, new Date().toISOString(), before.site, before.email);
    if (before.state !== state) this.changes.tell("jira");
  }

  private row(): Row | undefined {
    return this.db.prepare("SELECT * FROM jira WHERE id = 1").get() as Row | undefined;
  }
}

export const isTicketKey = (key: string): boolean => KEY.test(key);

function checkKey(key: string): string {
  if (!KEY.test(key)) throw new AppError("bad_request", "This is not the number of a ticket. It looks like APP-133.");
  return key;
}

/** For methods: Jira's problem in the shape the page knows. */
export function toAppError(err: unknown): never {
  if (err instanceof JiraError) throw new AppError(err.problem === "not-found" ? "not_found" : err.problem === "busy" || err.problem === "unreachable" ? "busy" : "bad_request", err.message);
  throw err;
}
