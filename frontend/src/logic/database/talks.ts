import type { DbTold } from "../../../../shared/database.ts";
import { plainError } from "../errors.ts";
import { RequestError, type WsClient } from "../../rpc/socket.ts";

export interface Question { text: string; sql: string | null; error: string | null }
export interface Turn { asked: string; /** What went along, to ask it again. */ sql: string | null; told: Omit<DbTold, "askId" | "version"> }
/** `yes` = on prod: the user let Claude read for this conversation. */
export interface Talk { id: string; turns: Turn[]; yes: boolean; /** The user said "not now". */ later: boolean }

const NOTHING: Turn["told"] = { done: false, reads: false, looks: [], answer: null, sql: null, error: null, stopped: false };
export const failed = ({ told }: Turn): boolean => told.done && (told.error !== null || told.stopped);
const fresh = (): Talk => ({ id: crypto.randomUUID(), turns: [], yes: false, later: false });

/** What was asked Claude, one conversation for each connection, until the page is loaded again. */
export class Talks {
  private readonly client: Pick<WsClient, "request">;
  private readonly all = new Map<string, Talk>();
  private readonly asks = new Map<string, string | null>();
  private readonly listeners = new Set<() => void>();
  constructor(client: Pick<WsClient, "request">) {
    this.client = client;
  }
  onChange = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  of = (connection: string): Talk => {
    let talk = this.all.get(connection);
    if (!talk) this.all.set(connection, (talk = fresh()));
    return talk;
  };
  isBusy = (connection: string): boolean => this.of(connection).turns.at(-1)?.told.done === false;
  private put(connection: string, change: Partial<Talk>) {
    this.all.set(connection, { ...this.of(connection), ...change });
    for (const l of this.listeners) l();
  }
  private last(connection: string, talk: string, told: Partial<Turn["told"]>) {
    const now = this.of(connection);
    if (now.id !== talk) return;
    this.put(connection, { turns: now.turns.map((t, i) => (i === now.turns.length - 1 ? { ...t, told: { ...t.told, ...told } } : t)) });
  }

  async ask(connection: string, database: string | null, q: Question): Promise<void> {
    if (this.isBusy(connection) || q.text.trim() === "") return;
    const { id: talk, turns } = this.of(connection);
    this.asks.set(talk, null);
    this.put(connection, { turns: [...turns, { asked: q.text, sql: q.sql, told: NOTHING }] });
    try {
      let told = await this.client.request("db.ask", { id: connection, database, talk, ...q });
      const stopping = this.asks.get(talk) === "stop";
      this.asks.set(talk, told.askId);
      if (stopping) void this.stop(connection);
      while (!told.done) {
        this.last(connection, talk, told);
        try {
          told = await this.client.request("db.askWait", { askId: told.askId, version: told.version });
        } catch (err) {
          // It goes on over there: asked again as soon as the line is back.
          if (!(err instanceof RequestError && err.code === "disconnected")) throw err;
          await new Promise((r) => setTimeout(r, 500));
        }
        if (this.of(connection).id !== talk) return;
      }
      this.last(connection, talk, told);
      // The app was started anew, or the yes was taken back elsewhere: it is asked for again.
      if (!told.reads && this.of(connection).yes) this.put(connection, { yes: false });
    } catch (err) {
      this.last(connection, talk, { done: true, error: plainError(err) });
    }
  }
  /** The last question once more, in its place, when it got no answer. */
  async again(connection: string, database: string | null): Promise<void> {
    const { turns } = this.of(connection);
    const last = turns.at(-1);
    if (!last || !failed(last)) return;
    this.put(connection, { turns: turns.slice(0, -1) });
    await this.ask(connection, database, { text: last.asked, sql: last.sql, error: null });
  }
  async stop(connection: string): Promise<void> {
    const { id: talk } = this.of(connection);
    const askId = this.asks.get(talk);
    if (askId === "stop") return;
    if (!askId) return void this.asks.set(talk, "stop");
    await this.client.request("db.askStop", { askId }).catch(() => {});
  }
  /** Yes or no to reading rows. A no also takes away what was read. */
  async may(connection: string, may: boolean): Promise<void> {
    const { id: talk } = this.of(connection);
    await this.client.request("db.claudeMay", { id: connection, talk, may });
    if (may) this.put(connection, { yes: true, later: false });
    else this.anew(connection);
  }
  later(connection: string): void {
    this.put(connection, { later: true });
  }
  anew(connection: string): void {
    if (this.isBusy(connection)) void this.stop(connection);
    this.all.delete(connection);
    this.put(connection, {});
  }
}
