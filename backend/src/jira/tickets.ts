import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { APP_DO } from "../doing/names.ts";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import { KeyedLock } from "../lib/keyedLock.ts";
import { JiraError, type JiraProblem } from "./api.ts";
import { isTicketKey, type Jira, toAppError } from "./jira.ts";
import { OTHERS, TicketFolder } from "./ticketFolder.ts";
import { quoted } from "./tools.ts";
import type { BoardPlace, BoardView, JiraBoard, JiraTicket, JiraTicketFull, TicketChat, TicketLink } from "./types.ts";

/** Asked again when somebody looks and what we have is older. */
const STALE_MS = 2 * 60_000;
/** The same before a message goes to Claude: one short question to Jira. */
const READY_MS = 30_000;
const BOARD_MS = 30_000;
/** Which tickets are on which board; asks once for each board. */
const PLACES_MS = 10 * 60_000;
const AT_ONCE = 4;
const AWAY: ReadonlySet<JiraProblem> = new Set(["unreachable", "signed-out", "busy"]);
/** A message must not wait longer for Jira. */
const WAIT_MS = 6_000;
/** Nor for its files; what is not there by then comes with a later message. */
const FILES_WAIT_MS = 25_000;
/** "APP-133" anywhere in a message, also at the end of a link to it. Not "sha256-1" or "x-APP-1". */
const IN_WORDS = /(?<![\w-])[A-Z][A-Z0-9_]{1,14}-\d{1,7}(?![\w-])/g;

interface Row {
  thread_id: string;
  ticket: string;
  title: string;
  data_json: string | null;
  read_at: string | null;
  at: string;
}

/** Which ticket a chat is about, and which board a ticket is on. */
export class Tickets {
  private readonly db: DatabaseSync;
  private readonly jira: Jira;
  private readonly changes: Changes;
  private readonly dataDir: string;
  /** One look at a time for each chat. */
  private readonly lock = new KeyedLock();
  /** When the comments and files of a chat's ticket were looked at last. */
  private readonly looked = new Map<string, { key: string; at: number }>();
  /** Everything on a board, by its number. */
  private readonly kept = new Map<number, { at: number; view: BoardView }>();
  private boards: JiraBoard[] = [];
  /** Why there are no boards, for the user. */
  private none: string | null = null;
  private readonly mineOn = new Map<number, string[]>();
  private placed = { at: 0, keys: new Set<string>() };
  private placing: Promise<void> | null = null;
  /** Whose Jira all that is from. */
  private who: string;
  private readonly reading = new Set<string>();
  /** A chat was joined with a ticket. */
  onLinked: (threadId: string, key: string) => void = () => {};
  /** The user moved a ticket or wrote in it, from here. */
  onWrote: (key: string) => Promise<void> = async () => {};

  constructor(db: DatabaseSync, jira: Jira, changes: Changes, dataDir: string) {
    this.db = db;
    this.dataDir = dataDir;
    this.jira = jira;
    this.changes = changes;
    this.who = this.whose();
    changes.listen((what) => {
      // Also told when it is only away for a while: then what was read stays.
      if (what !== "jira" || this.who === this.whose()) return;
      this.who = this.whose();
      this.boards = [];
      this.none = null;
      this.mineOn.clear();
      this.placed.at = 0;
      this.kept.clear();
    });
  }

  // ---------- a chat and its ticket ----------

  /** Its own, else the one of the chat that gave it this part of the work. */
  of(threadId: string): TicketLink | null {
    const own = this.row(threadId);
    const row = own ?? this.ofParent(threadId);
    if (!row) return null;
    const t = row.data_json === null ? null : (JSON.parse(row.data_json) as JiraTicketFull);
    if (Date.now() - Date.parse(row.read_at ?? "1970-01-01") > STALE_MS) void this.readAgain(row.ticket);
    const kept = this.folder(threadId).read(row.ticket);
    return { comments: kept?.total ?? null, files: kept?.files.length ?? null, key: row.ticket, title: t?.title ?? row.title, status: t?.status ?? "", phase: t?.phase ?? "todo", url: t?.url ?? "", from: own ? "chat" : "parent", at: row.at };
  }

  /** By number, as the user writes it. Asks Jira first, so a wrong number is noticed. */
  async link(threadId: string, key: string): Promise<TicketLink> {
    const ticket = await this.read(key);
    this.keep(threadId, ticket);
    void this.ready(threadId);
    return this.of(threadId)!;
  }

  unlink(threadId: string): void {
    this.db.prepare("DELETE FROM ticket_chats WHERE thread_id = ?").run(threadId);
    void this.removeOf(threadId);
    this.changes.tell("tickets");
  }

  /** The chat is gone, or no longer about it: its comments and files go too. */
  removeOf(threadId: string): Promise<void> {
    this.looked.delete(threadId);
    return this.lock.run(threadId, () => this.folder(threadId).remove());
  }

  /**
   * Before a message goes to Claude: is the ticket still as we know it? Its comments and files are only read again when
   * it changed, so the text for Claude stays the same and what it has read already is not paid twice. Returns what the
   * user has to know. When Jira is away the chat goes on with what was read before.
   */
  ready(threadId: string, signal?: AbortSignal): Promise<string[]> {
    return this.lock.run(threadId, async () => {
      const row = this.row(threadId) ?? this.ofParent(threadId);
      const last = this.looked.get(threadId);
      if (!row || !this.jira.connected() || (last?.key === row.ticket && Date.now() - last.at < READY_MS)) return [];
      this.looked.set(threadId, { key: row.ticket, at: Date.now() });
      try {
        const ticket = await this.jira.ticket(row.ticket);
        this.db.prepare("UPDATE ticket_chats SET read_at = ?, data_json = ? WHERE ticket = ?").run(new Date().toISOString(), JSON.stringify(ticket), row.ticket);
        const late = AbortSignal.timeout(FILES_WAIT_MS);
        const said = await this.folder(threadId).fill(this.jira, ticket, signal ? AbortSignal.any([signal, late]) : late);
        this.changes.tell("tickets");
        return said;
      } catch (err) {
        // A chat never stops for its ticket.
        if (!(err instanceof JiraError)) console.error(`the ticket ${row.ticket} could not be read`, err);
        return [];
      }
    });
  }

  /** Any ticket, for an agent of a chat: with its comments, and its files as ones it can open. */
  look(threadId: string, given: string): Promise<string> {
    return this.lock.run(threadId, async () => {
      const ticket = await this.jira.ticket(keyOf(given));
      const own = (this.row(threadId) ?? this.ofParent(threadId))?.ticket === ticket.key;
      const folder = own ? this.folder(threadId) : new TicketFolder(join(ticketFolderOf(this.dataDir, threadId), OTHERS, ticket.key));
      const said = await folder.fill(this.jira, ticket, AbortSignal.timeout(FILES_WAIT_MS)).catch((err: unknown) => {
        if (!(err instanceof JiraError)) console.error(`the files of ${ticket.key} could not be kept`, err);
        return ["Its comments and files could not be read now. Try again in a minute."];
      });
      return [`Reported by ${quotedName(ticket.reporter)}, assigned to ${quotedName(ticket.assignee)}.`, folder.text(ticket), ...said].join("\n\n");
    });
  }

  private folder(threadId: string): TicketFolder {
    return new TicketFolder(ticketFolderOf(this.dataDir, threadId));
  }

  /** Before a chat begins: is it there? */
  async read(key: string): Promise<JiraTicketFull> {
    return this.jira.ticket(keyOf(key)).catch(toAppError);
  }

  keep(threadId: string, ticket: JiraTicketFull): void {
    const now = new Date().toISOString();
    this.db.prepare("INSERT OR REPLACE INTO ticket_chats (thread_id, ticket, title, data_json, read_at, at) VALUES (?, ?, ?, ?, ?, ?)").run(threadId, ticket.key, ticket.title, JSON.stringify(ticket), now, now);
    this.onLinked(threadId, ticket.key);
    this.changes.tell("tickets");
  }

  /** The first ticket a message names. Null = none, or Jira does not know it or is too slow: nothing waits for it. */
  async named(text: string): Promise<JiraTicketFull | null> {
    if (!this.jira.connected()) return null;
    const keys = [...new Set(text.match(IN_WORDS) ?? [])].slice(0, 3);
    if (keys.length === 0) return null;
    const found = Promise.all(keys.map((k) => this.jira.ticket(k).catch(() => null))).then((all) => all.find((t) => t !== null) ?? null);
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<null>((r) => (timer = setTimeout(() => r(null), WAIT_MS)));
    return Promise.race([found, late]).finally(() => clearTimeout(timer));
  }

  /** A message named one, and the chat has none yet. */
  async fromMessage(threadId: string, text: string): Promise<void> {
    if (this.of(threadId) !== null) return;
    const ticket = await this.named(text);
    if (ticket && this.of(threadId) === null) this.keep(threadId, ticket);
  }

  /** What an agent in this chat should know. */
  textFor(threadId: string): string {
    const row = this.row(threadId) ?? this.ofParent(threadId);
    if (!row) return "";
    const t = row.data_json === null ? null : (JSON.parse(row.data_json) as JiraTicketFull);
    return `# The ticket of this chat
This chat works on the Jira ticket ${row.ticket}. Below is what it says, with its comments and files. Before you work on it, open the files that matter with Read, pictures too.
- Put ${row.ticket} in the name of a new branch, at the start of commit messages and in the title of a pull request, so Jira shows them on the ticket.
- To comment on it, put a file on it or move it, ask with ${APP_DO} (comment_ticket, attach_to_ticket, move_ticket) when the user wants it: they see what you would send and press yes. Never write in Jira in any other way.
- Another ticket it names: read it with mcp__jira__ticket, files and all.

${t === null ? quoted(`${row.ticket} ${row.title}`) : this.folder(threadId).text(t)}`;
  }

  /** Chats of these tickets that are still there, newest first. */
  chatsOf(keys: readonly string[]): Map<string, TicketChat[]> {
    const out = new Map<string, TicketChat[]>();
    const rows = this.db
      .prepare(
        `SELECT c.ticket, t.id, t.title, t.updated_at, p.title AS repo FROM threads t JOIN projects p ON p.id = t.project_id
           JOIN ticket_chats c ON c.thread_id = t.id
         WHERE t.deleted_at IS NULL AND t.part_of IS NULL AND c.ticket IN (SELECT value FROM json_each(?)) ORDER BY t.updated_at DESC`,
      )
      .all(JSON.stringify(keys)) as { ticket: string; id: string; title: string; updated_at: string; repo: string }[];
    for (const r of rows) out.set(r.ticket, [...(out.get(r.ticket) ?? []), { threadId: r.id, title: r.title, repo: r.repo, updatedAt: r.updated_at }]);
    return out;
  }

  /** The number of the ticket by chat. */
  chats(): Record<string, string> {
    const rows = this.db.prepare("SELECT t.id, COALESCE((SELECT ticket FROM ticket_chats WHERE thread_id = t.id), (SELECT ticket FROM ticket_chats WHERE thread_id = t.part_of)) AS ticket FROM threads t WHERE t.deleted_at IS NULL").all() as { id: string; ticket: string | null }[];
    return Object.fromEntries(rows.flatMap((r) => (r.ticket === null ? [] : [[r.id, r.ticket]])));
  }

  // ---------- boards ----------

  /**
   * The boards, and which of the user's tickets are on each. Answers at once with what is known; what is old is read
   * meanwhile, and the page is told. `watched` = the open tickets the user is part of.
   */
  places(watched: readonly { key: string; assignedToMe: boolean }[], fresh = false): { boards: BoardPlace[]; none: string | null; reading: boolean } {
    if (fresh) {
      this.placed.at = 0;
      for (const k of this.kept.values()) k.at = 0;
    }
    const old = Date.now() - this.placed.at > PLACES_MS || watched.some((w) => !this.placed.keys.has(w.key));
    if (old && this.placing === null && this.jira.connected()) {
      this.placed = { at: Date.now(), keys: new Set(watched.map((w) => w.key)) };
      this.placing = this.place(watched.filter((w) => !w.assignedToMe).map((w) => w.key))
        .catch((err: unknown) => {
          if (!(err instanceof JiraError)) console.error("the boards could not be read", err);
        })
        .finally(() => {
          this.placing = null;
          this.changes.tell("tickets");
        });
    }
    return { boards: this.boards.map((b) => ({ ...b, mine: this.mineOn.get(b.id) ?? null })), none: this.none, reading: this.placing !== null };
  }

  private async place(others: readonly string[]): Promise<void> {
    const { who } = this;
    const same = () => this.who === who;
    try {
      const boards = await this.jira.boards();
      if (!same()) return;
      this.boards = boards;
      this.none = boards.length === 0 ? "Your Jira has no boards, so only your own tickets are shown." : null;
    } catch (err) {
      if (same() && err instanceof JiraError) {
        const closed = err.problem === "not-found" || err.problem === "denied";
        if (closed) this.boards = [];
        if (closed) this.none = "Your Jira account can’t see any boards, so only your own tickets are shown.";
        else if (this.boards.length === 0) this.none = "Your boards could not be read, so only your own tickets are shown. Press “Look now” below to try again.";
      }
      throw err;
    }
    // Their names can stand there already.
    if (this.mineOn.size === 0 && this.boards.length > 0) this.changes.tell("tickets");
    const left = [...this.boards];
    await Promise.all(
      Array.from({ length: AT_ONCE }, async () => {
        for (let b = left.shift(); b && same(); b = left.shift()) {
          try {
            const mine = await this.jira.mineOnBoard(b.id, others);
            if (same()) this.mineOn.set(b.id, mine);
          } catch (err) {
            // Jira is away: what was known stays, and the other boards need not be tried. One closed board stops nothing.
            if (!(err instanceof JiraError) || AWAY.has(err.problem)) {
              left.length = 0;
              throw err;
            }
          }
        }
      }),
    );
  }

  /** Everything on a board. What was there before stays when Jira is away; the page says that it is. */
  async board(id: number): Promise<BoardView> {
    const known = this.kept.get(id);
    if (known && Date.now() - known.at < BOARD_MS) return known.view;
    try {
      const view: BoardView = { ...(await this.jira.board(id)), readAt: new Date().toISOString() };
      this.kept.set(id, { at: Date.now(), view });
      return view;
    } catch (err) {
      if (known && err instanceof JiraError && AWAY.has(err.problem)) return known.view;
      return toAppError(err);
    }
  }

  async find(text: string): Promise<JiraTicket[]> {
    const asked = text.trim();
    // A link to it works too.
    const key = asked.toUpperCase().match(/[A-Z][A-Z0-9_]*-\d+(?!.*[A-Z][A-Z0-9_]*-\d)/)?.[0];
    const mine = await this.jira.mine().catch(toAppError);
    if (asked === "") return mine.slice(0, 20);
    if (key) {
      const t = await this.jira.ticket(key).catch((err: unknown) => (err instanceof JiraError && err.problem === "not-found" ? null : toAppError(err)));
      return t ? [t] : [];
    }
    if (/^\d{1,7}$/.test(asked)) {
      const known = [...mine.map((t) => t.key), ...Object.values(this.chats()), ...[...this.kept.values()].flatMap((k) => k.view.tickets.map((t) => t.key))];
      const projects = [...new Set(known.map((k) => k.split("-")[0]!))].slice(0, 5);
      const found = await Promise.all(projects.map((p) => this.jira.ticket(`${p}-${asked}`).catch(() => null)));
      return found.filter((t) => t !== null);
    }
    const has = mine.filter((t) => asked.toLowerCase().split(/\s+/).every((w) => t.title.toLowerCase().includes(w)));
    const others = await this.jira.withWords(asked).catch(toAppError);
    return [...has, ...others.filter((o) => !has.some((t) => t.key === o.key))].slice(0, 20);
  }

  /** Something was written there by the user, from here. */
  async wrote(key: string): Promise<void> {
    for (const k of this.kept.values()) k.at = 0;
    for (const [chat, l] of this.looked) if (l.key === keyOf(key)) this.looked.delete(chat);
    await Promise.all([this.readAgain(keyOf(key)), this.onWrote(keyOf(key))]);
    this.changes.tell("tickets");
  }

  // ---------- small things ----------

  private whose(): string {
    const { site, email } = this.jira.view();
    return `${site} ${email}`;
  }
  private row(threadId: string): Row | null {
    return (this.db.prepare("SELECT * FROM ticket_chats WHERE thread_id = ?").get(threadId) as unknown as Row | undefined) ?? null;
  }
  private ofParent(threadId: string): Row | null {
    return (this.db.prepare("SELECT c.* FROM threads t JOIN ticket_chats c ON c.thread_id = t.part_of WHERE t.id = ?").get(threadId) as unknown as Row | undefined) ?? null;
  }

  private async readAgain(key: string): Promise<void> {
    if (this.reading.has(key) || !this.jira.connected()) return;
    this.reading.add(key);
    // Also when it fails: not again at every look.
    const read = (data: string | null) => this.db.prepare("UPDATE ticket_chats SET read_at = ?, data_json = COALESCE(?, data_json) WHERE ticket = ?").run(new Date().toISOString(), data, key);
    try {
      const before = this.db.prepare("SELECT data_json FROM ticket_chats WHERE ticket = ? LIMIT 1").get(key) as { data_json: string | null } | undefined;
      const now = JSON.stringify(await this.jira.ticket(key));
      read(now);
      if (before && before.data_json !== now) this.changes.tell("tickets");
    } catch (err) {
      if (!(err instanceof JiraError)) console.error(`the ticket ${key} could not be read`, err);
      read(null);
    } finally {
      this.reading.delete(key);
    }
  }
}

/** What belongs to the ticket of a chat, for its agents to read. */
const quotedName = (name: string | null) => (name === null ? "nobody" : JSON.stringify(name.slice(0, 100)));

export const ticketFolderOf = (dataDir: string, threadId: string): string => join(dataDir, "ticket-files", threadId.replace(/[^\w-]/g, "_"));

const keyOf = (text: string): string => {
  const key = text.trim().toUpperCase();
  if (!isTicketKey(key)) throw new AppError("bad_request", "This is not the number of a ticket. It looks like APP-133.");
  return key;
};
