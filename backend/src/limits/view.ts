import type { DatabaseSync } from "node:sqlite";
import { STATE } from "../../../shared/states.ts";
import type { HeldChat, LimitsView } from "../../../shared/limits.ts";
import type { Accounts } from "../accounts/accounts.ts";
import type { Limits } from "../guardrails/limits.ts";
import type { RunManager } from "../runs/RunManager.ts";
import type { OtherLimits } from "./others.ts";
import type { LimitSwitch } from "./switch.ts";
import type { Stops } from "./stops.ts";

const MOST = 8;

export interface LimitsDeps {
  db: DatabaseSync;
  limits: Limits;
  stops: Stops;
  runs: Pick<RunManager, "isStopping" | "working" | "goOnSwitched">;
  accounts?: Pick<Accounts, "has" | "titleOf" | "of"> | null;
  others?: OtherLimits | undefined;
  /** Going on with another program when Claude's limit is reached. */
  switcher?: LimitSwitch | undefined;
}

/** Everything the page Limits shows. */
export function limitsView({ db, limits, stops, runs, accounts }: LimitsDeps, /** The Claude account whose limits are shown. */ account = stops.accountOf(null)): LimitsView {
  const since = limits.midnight();
  const { beside } = db.prepare("SELECT COALESCE(SUM(dollars), 0) AS beside FROM helper_costs WHERE at >= ?").get(since) as { beside: number };
  const rows = db
    .prepare(
      `SELECT t.id, t.title, t.deleted_at AS gone, SUM(r.cost_usd) AS today FROM runs r JOIN threads p ON p.id = r.thread_id JOIN threads t ON t.id = COALESCE(p.part_of, p.id)
       WHERE r.completed_at >= ? AND r.cost_usd > 0 GROUP BY t.id ORDER BY today DESC LIMIT ?`,
    )
    .all(since, MOST) as { id: string; title: string; gone: string | null; today: number }[];
  return {
    account: accounts?.titleOf("claude", account) ?? null,
    ...stops.windows(account),
    last: stops.last(),
    today: { used: limits.today(), beside },
    chats: rows.map((r) => ({ threadId: r.gone === null ? r.id : null, title: r.gone === null ? r.title : "A deleted chat", today: r.today, all: limits.used(r.id).dollars })),
    stops: stops.all(),
    held: heldChats({ db, stops, runs }),
    working: runs.working(),
  };
}

function heldChats({ db, stops, runs }: Omit<LimitsDeps, "limits">): HeldChat[] {
  const chats = db
    .prepare("SELECT id, title, run_state AS state FROM threads WHERE deleted_at IS NULL AND archived_at IS NULL AND (run_state IN ('limited', 'queued', 'running', 'waiting') OR EXISTS (SELECT 1 FROM decisions WHERE thread_id = threads.id AND kind = 'limit' AND status = 'open')) ORDER BY updated_at DESC")
    .all() as { id: string; title: string; state: string }[];
  return chats.flatMap(({ id, title, state }): HeldChat[] => {
    const chat = (said: string, goesOnAt: string | null, canGo: boolean) => [{ threadId: id, title, state: said, goesOnAt, canGo }];
    if (db.prepare("SELECT 1 FROM decisions WHERE thread_id = ? AND kind = 'limit' AND status = 'open' LIMIT 1").get(id)) return chat(`${STATE.needs}: its own time is used up`, null, false);
    const hold = stops.hold(id);
    // As the chat itself says: a moment longer it counts as stopping although it has ended.
    if (state === "running" || state === "waiting") return runs.isStopping(id) ? chat(state === "waiting" ? "Stops after you answer its question" : "Stops after the step it is at", null, true) : [];
    const last = db.prepare("SELECT error_class AS error, usage_limit_reset_at AS reset, stop_requested_at AS stopped, goes_on AS goesOn FROM runs WHERE thread_id = ? AND status NOT IN ('queued', 'cancelled') ORDER BY ordinal DESC LIMIT 1").get(id) as { error: string | null; reset: string | null; stopped: string | null; goesOn: number } | undefined;
    const limited = last?.error === "usage_limit" && last.stopped === null;
    const goesOnAt = !stops.goesOn() && last?.goesOn !== 1 ? null : hold ? (hold.waits ? null : hold.until) : (last?.reset ?? null);
    if (limited) return chat(hold ? STATE.stopped : `${STATE.stopped} by Claude’s own limit`, goesOnAt, true);
    const { n } = db.prepare("SELECT COUNT(*) AS n FROM runs WHERE thread_id = ? AND status = 'queued' AND queue_held = 0").get(id) as { n: number };
    return hold && n > 0 ? chat(n === 1 ? "A message waits" : `${n} messages wait`, goesOnAt, true) : [];
  });
}
