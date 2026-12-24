import type { DbCheck, DbPart, DbRun } from "../../../../shared/database.ts";
import { plainError } from "../errors.ts";
import { RequestError, type WsClient } from "../../rpc/socket.ts";

export interface Asked { id: string; database: string | null; schema?: string | null; tab: string; sql: string; limit: number; /** Where it stands in the text of the tab. */ at: number }
export interface RunState {
  phase: "running" | "asks" | "refused" | "ended" | "failed";
  asked: Asked;
  startedAt: number;
  runId: string | null;
  stopping: boolean;
  checks: DbCheck[];
  token: string | null;
  parts: DbPart[];
  stopped: boolean;
  /** Why nothing ran. */
  message: string | null;
}

/** The runs of the open tabs, one each. They go on while another tab or page is looked at. */
export class Runs {
  private readonly client: Pick<WsClient, "request">;
  private readonly all = new Map<string, RunState>();
  private readonly openOnes = new Set<string>();
  private readonly listeners = new Set<() => void>();
  /** Told when statements ran, with what they were. */
  onEnd: (run: RunState) => void = () => {};
  constructor(client: Pick<WsClient, "request">) {
    this.client = client;
  }
  onChange = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  of = (tab: string): RunState | undefined => this.all.get(tab);
  /** A transaction the user began in this tab is not over. */
  isOpen = (tab: string): boolean => this.openOnes.has(tab);
  private put(tab: string, run: RunState | null) {
    run ? this.all.set(tab, run) : this.all.delete(tab);
    for (const l of this.listeners) l();
  }

  async run(asked: Asked, yes: string | null = null, typed?: string): Promise<void> {
    const { tab } = asked;
    const before = this.all.get(tab);
    if (before?.phase === "running") return;
    const start: RunState = { phase: "running", asked, startedAt: Date.now(), runId: null, stopping: false, checks: [], token: null, parts: [], stopped: false, message: null };
    let now = start;
    /** Another one began meanwhile, or the tab is gone. */
    const mine = () => this.all.get(tab)?.startedAt === start.startedAt && this.all.get(tab)?.asked === asked;
    this.put(tab, now);
    try {
      const { runId, ...first } = await this.client.request("db.run", { id: asked.id, database: asked.database, ...(asked.schema && { schema: asked.schema }), tab, sql: asked.sql, yes, ...(typed !== undefined && { typed }), limit: asked.limit });
      if (!mine()) return;
      this.put(tab, (now = { ...this.all.get(tab)!, runId }));
      if (now.stopping) void this.client.request("db.stop", { runId }).catch(() => {});
      let answer: DbRun = first;
      while (answer.state === "running") {
        try {
          answer = await this.client.request("db.wait", { runId });
        } catch (err) {
          // It goes on over there: asked again as soon as the line is back.
          if (!(err instanceof RequestError && err.code === "disconnected")) throw err;
          await new Promise((r) => setTimeout(r, 500));
        }
        if (!mine()) return;
      }
      if (answer.state === "asks") now = { ...now, phase: "asks", checks: answer.checks, token: answer.token };
      else if (answer.state === "refused") now = { ...now, phase: "refused", checks: answer.checks, message: answer.message };
      else {
        now = { ...now, phase: "ended", parts: answer.parts, stopped: answer.stopped };
        answer.open ? this.openOnes.add(tab) : this.openOnes.delete(tab);
      }
    } catch (err) {
      if (!mine()) return;
      now = { ...now, phase: "failed", message: plainError(err) };
    }
    this.put(tab, { ...now, stopping: false });
    if (now.phase === "ended") this.onEnd(now);
  }
  /** `typed` = the name of the connection as the user wrote it, on prod. */
  yes(tab: string, typed?: string): void {
    const now = this.all.get(tab);
    if (now?.phase === "asks" && now.token !== null) void this.run({ ...now.asked }, now.token, typed);
  }
  /** The user said no: as if it was never asked. */
  no(tab: string): void {
    if (this.all.get(tab)?.phase === "asks") this.put(tab, null);
  }
  stop(tab: string): void {
    const now = this.all.get(tab);
    if (now?.phase !== "running" || now.stopping) return;
    this.put(tab, { ...now, stopping: true });
    if (now.runId !== null) void this.client.request("db.stop", { runId: now.runId }).catch(() => this.all.get(tab)?.phase === "running" && this.put(tab, { ...this.all.get(tab)!, stopping: false }));
  }
  close(tab: string): void {
    this.stop(tab);
    this.openOnes.delete(tab);
    this.put(tab, null);
    this.client.request("db.closeTab", { tab }).catch(() => {});
  }
}

/** Statements after which the lists of tables may be others. */
export const changesLists = (sql: string): boolean => /\b(create|alter|drop|rename|truncate)\b/i.test(sql);
